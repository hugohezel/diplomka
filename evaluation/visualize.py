"""Local research viewer for the JSON files produced by evaluation/run.py."""

import argparse
import json
import random
import shutil
from collections import Counter
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit


HERE = Path(__file__).resolve().parent
VIEWER = HERE / "viewer"
CATALOGUE = HERE.parent / "src" / "searchability" / "catalogue.json"
METADATA_CHECKER = "metadata-checker"
FUJI = "fuji"
CHECKS = [
    {"id": check["id"], "title": check["title"], "question": check["display"]["question"],
     "passRule": check["passRule"], "fujiCounterparts": check["fujiCounterparts"]}
    for check in json.loads(CATALOGUE.read_text(encoding="utf-8"))["checks"]
]
CHECK_IDS = {check["id"] for check in CHECKS}
ASSETS = {
    "/": ("index.html", "text/html"),
    "/viewer.css": ("viewer.css", "text/css"),
    "/viewer.js": ("viewer.js", "text/javascript"),
    "/charts.js": ("charts.js", "text/javascript"),
    "/report.js": ("report.js", "text/javascript"),
}
EVIDENCE_PREVIEW = 5


def result_files(folder):
    return (path for path in folder.glob("*.json") if not path.is_symlink() and path.is_file())


def repositories(results_dir):
    """Also discover evaluation/<repo> when using the default location."""
    roots = [results_dir] if results_dir is not None else [HERE / "results", HERE]
    folders = {}
    for root in roots:
        if not root.is_dir():
            continue
        for folder in sorted(root.iterdir()):
            if folder.name.startswith(".") or folder.is_symlink() or not folder.is_dir():
                continue
            if root == HERE and next(result_files(folder), None) is None:
                continue
            key = folder.name if results_dir is not None else folder.relative_to(HERE).as_posix()
            folders[key] = folder
    return folders


def fuji_repositories(results_dir):
    if results_dir is not None:
        return repositories(results_dir)
    current = repositories(HERE / "results-fuji-inputs")
    if any(next(result_files(folder), None) is not None for folder in current.values()):
        return current
    return repositories(HERE / "results-fuji")


def display_path(folder):
    return str(folder.relative_to(HERE.parent)) if folder.is_relative_to(HERE.parent) else str(folder)


def repository_entries(folders):
    names = Counter(folder.name for folder in folders.values())
    return [
        {"id": key, "name": folder.name if names[folder.name] == 1 else key,
         "path": display_path(folder)}
        for key, folder in folders.items()
    ]


def read_record(path, tool=METADATA_CHECKER):
    with path.open(encoding="utf-8") as source:
        record = json.load(source)
    section, collection, id_field = (
        ("fuji", "results", "metric_identifier") if tool == FUJI
        else ("checks", "recordLevel", "testId")
    )
    section_data = record.get(section) if isinstance(record, dict) else None
    entries = section_data.get(collection) if isinstance(section_data, dict) else None
    if not isinstance(entries, list) or (tool == FUJI and not entries):
        raise ValueError(f"Chýba zoznam {section}.{collection}.")
    indexed = {}
    for check in entries:
        key = check.get(id_field) if isinstance(check, dict) else None
        if not isinstance(key, str) or not key:
            raise ValueError(f"Kontrole chýba {id_field}.")
        if key in indexed:
            raise ValueError(f"Kontrola {key} sa v zázname opakuje.")
        indexed[key] = check
    return record, indexed


def normalized_status(status):
    return status.strip().upper() if isinstance(status, str) and status.strip() else "UNKNOWN"


@lru_cache(maxsize=8192)
def record_summary(path, modified_ns, size, tool=METADATA_CHECKER):
    # The file signature invalidates the compact projection when a run replaces a result.
    record, checks = read_record(path, tool)
    repository = record.get("repository")
    summary = {
        "file": path.name,
        "identifier": str(record.get("identifier") or unquote(path.stem.removeprefix("id_"))),
        "repository": repository if isinstance(repository, str) and repository else path.parent.name,
        "sourceUrl": record.get("sourceUrl"),
    }
    if tool == FUJI:
        summary["metrics"] = {
            key: (check.get("metric_name"), normalized_status(check.get("test_status")))
            for key, check in checks.items()
        }
    else:
        summary["statuses"] = [
            normalized_status(checks[key].get("status")) if key in checks else "MISSING"
            for key in (check["id"] for check in CHECKS)
        ]
    return summary


def repository_summary(folder, tool=METADATA_CHECKER):
    records, skipped = [], []
    for path in sorted(result_files(folder)):
        try:
            stat = path.stat()
            records.append(record_summary(path, stat.st_mtime_ns, stat.st_size, tool))
        except (OSError, ValueError) as error:
            skipped.append({"file": path.name, "reason": str(error)})
    summary = {"records": records, "skipped": skipped}
    # Sample from this exact snapshot, before looking at any verdicts.
    if tool == METADATA_CHECKER:
        summary["audit"] = {
            check["id"]: random.Random(f"{folder.name}/{check['id']}").sample(
                range(len(records)), min(10, len(records))
            )
            for check in CHECKS
        }
    return summary


def overview_summary(folders, tool):
    reports = [
        {**repo, **repository_summary(folders[repo["id"]], tool)}
        for repo in repository_entries(folders)
    ]
    if tool == METADATA_CHECKER:
        return {"checks": CHECKS, "repositories": reports}

    titles = {}
    for repo in reports:
        for record in repo["records"]:
            for key, (title, _) in record["metrics"].items():
                titles.setdefault(key, key)
                if titles[key] == key and isinstance(title, str) and title.strip():
                    titles[key] = title
    checks = [{"id": key, "title": title} for key, title in titles.items()]
    for repo in reports:
        for index, cached in enumerate(repo["records"]):
            record = cached.copy()
            metrics = record.pop("metrics")
            record["statuses"] = [metrics[key][1] if key in metrics else "MISSING" for key in titles]
            repo["records"][index] = record
    return {"checks": checks, "repositories": reports}


def check_detail(path, check_id, tool=METADATA_CHECKER):
    record, checks = read_record(path, tool)
    check = checks.get(check_id, {})
    if tool == FUJI:
        return {
            "evaluatedAt": record.get("evaluatedAt"),
            "version": record["fuji"].get("metric_version"),
            "metric": {field: check[field] for field in ("score", "maturity", "metric_tests", "output") if field in check},
        }

    explanation = check.get("explanation")
    evidence = check.get("evidence") or []
    if not isinstance(evidence, list):
        evidence = [evidence]
    # Lead with the evidence for the displayed verdict, preserving order within each group.
    def matches_verdict(item):
        return isinstance(item, dict) and item.get("status") == check.get("status")

    preview = sorted(evidence, key=matches_verdict, reverse=True)[:EVIDENCE_PREVIEW]
    steps = check.get("steps") or []
    summary = explanation.get("summary") if isinstance(explanation, dict) else None
    return {
        "evaluatedAt": record.get("evaluatedAt"),
        "version": check.get("ruleVersion"),
        "summary": summary or check.get("message"),
        "passRule": check.get("passRule"),
        "evidence": preview,
        "evidenceCount": len(evidence),
        "steps": [f"{step.get('operation', '')} · {step.get('label') or step.get('message', '')}"
                  for step in steps if isinstance(step, dict)],
    }


class ViewerHandler(BaseHTTPRequestHandler):
    def send_bytes(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, value, status=200):
        self.send_bytes(json.dumps(value, ensure_ascii=False).encode(), "application/json", status)

    def do_GET(self):
        try:
            self.serve_request()
        except (BrokenPipeError, ConnectionResetError):
            pass  # The browser refreshed the overview or closed the inspector.
        except FileNotFoundError:
            self.send_json({"error": "Požadovaný výsledok sa nenašiel."}, 404)
        except (OSError, ValueError) as error:
            self.send_json({"error": str(error)}, 422)

    def serve_request(self):
        url = urlsplit(self.path)
        if url.path in ASSETS:
            filename, mime = ASSETS[url.path]
            self.send_bytes((VIEWER / filename).read_bytes(), mime)
            return

        params = dict(parse_qsl(url.query))
        tool = params.get("tool", METADATA_CHECKER)
        if tool == METADATA_CHECKER:
            folders = repositories(self.server.results_dir)
        elif tool == FUJI:
            folders = fuji_repositories(self.server.fuji_results_dir)
        else:
            raise FileNotFoundError
        if url.path == "/api/overview":
            self.send_json(overview_summary(folders, tool))
            return
        if url.path == "/api/repositories" and tool == METADATA_CHECKER:
            self.send_json({
                "checks": CHECKS,
                "repositories": repository_entries(folders),
            })
            return

        folder = folders.get(params.get("repository"))
        if folder is None:
            raise FileNotFoundError
        if url.path == "/api/results" and tool == METADATA_CHECKER:
            self.send_json(repository_summary(folder))
            return

        filename = params.get("file", "")
        path = folder / filename
        if filename != path.name or path.suffix != ".json" or path.is_symlink() or not path.is_file():
            raise FileNotFoundError
        if url.path == "/api/file":
            with path.open("rb") as source:
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.end_headers()
                shutil.copyfileobj(source, self.wfile)
            return
        check_id = params.get("check")
        if url.path == "/api/check" and check_id and (tool == FUJI or check_id in CHECK_IDS):
            self.send_json(check_detail(path, check_id, tool))
            return
        raise FileNotFoundError


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results-dir", type=Path, help="Metadata Checker results, with one folder per repository.")
    parser.add_argument("--fuji-results-dir", type=Path, help="F-UJI results, with one folder per repository.")
    parser.add_argument("--port", type=int, default=8765, help="Local port (default: 8765).")
    args = parser.parse_args()
    for directory in (args.results_dir, args.fuji_results_dir):
        if directory is not None and not directory.is_dir():
            parser.error(f"Directory does not exist: {directory}")
    with ThreadingHTTPServer(("127.0.0.1", args.port), ViewerHandler) as server:
        server.results_dir = args.results_dir.resolve() if args.results_dir is not None else None
        server.fuji_results_dir = args.fuji_results_dir.resolve() if args.fuji_results_dir is not None else None
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
