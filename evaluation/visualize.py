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
CHECKS = [
    {"id": check["id"], "title": check["title"], "question": check["display"]["question"],
     "passRule": check["passRule"]}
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
            if root == HERE and not any(folder.glob("*.json")):
                continue
            key = folder.name if results_dir is not None else folder.relative_to(HERE).as_posix()
            folders[key] = folder
    return folders


def display_path(folder):
    return str(folder.relative_to(HERE.parent)) if folder.is_relative_to(HERE.parent) else str(folder)


def read_record(path):
    with path.open(encoding="utf-8") as source:
        record = json.load(source)
    checks = record.get("checks") if isinstance(record, dict) else None
    if not isinstance(checks, dict) or not isinstance(checks.get("recordLevel"), list):
        raise ValueError("Chýba zoznam checks.recordLevel.")
    indexed = {}
    for check in checks["recordLevel"]:
        if not isinstance(check, dict) or not isinstance(check.get("testId"), str):
            raise ValueError("Kontrole chýba testId.")
        key = check["testId"]
        if key in indexed:
            raise ValueError(f"Kontrola {key} sa v zázname opakuje.")
        indexed[key] = check
    return record, indexed


@lru_cache(maxsize=4096)
def record_summary(path, modified_ns, size):
    # The file signature invalidates the compact projection when a run replaces a result.
    record, checks = read_record(path)
    statuses = []
    for definition in CHECKS:
        check = checks.get(definition["id"])
        if check is None:
            statuses.append("MISSING")
        else:
            status = check.get("status")
            statuses.append(status.strip().upper() if isinstance(status, str) and status.strip() else "UNKNOWN")
    return {
        "file": path.name,
        "identifier": str(record.get("identifier") or unquote(path.stem.removeprefix("id_"))),
        "sourceUrl": record.get("sourceUrl"),
        "statuses": statuses,
    }


def repository_summary(folder):
    records, skipped = [], []
    for path in sorted(folder.glob("*.json")):
        if path.is_symlink() or not path.is_file():
            continue
        try:
            stat = path.stat()
            records.append(record_summary(path, stat.st_mtime_ns, stat.st_size))
        except (OSError, ValueError) as error:
            skipped.append({"file": path.name, "reason": str(error)})
    # Sample from this exact snapshot, before looking at any verdicts.
    audit = {
        check["id"]: random.Random(f"{folder.name}/{check['id']}").sample(
            range(len(records)), min(10, len(records))
        )
        for check in CHECKS
    }
    return {"records": records, "skipped": skipped, "audit": audit}


def check_detail(path, check_id):
    record, checks = read_record(path)
    check = checks.get(check_id, {})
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
            pass  # The browser switched repositories or closed the inspector.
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

        folders = repositories(self.server.results_dir)
        if url.path == "/api/repositories":
            names = Counter(folder.name for folder in folders.values())
            self.send_json({
                "checks": CHECKS,
                "repositories": [
                    {"id": key, "name": folder.name if names[folder.name] == 1 else key,
                     "path": display_path(folder)}
                    for key, folder in folders.items()
                ],
            })
            return

        params = dict(parse_qsl(url.query))
        folder = folders.get(params.get("repository"))
        if folder is None:
            raise FileNotFoundError
        if url.path == "/api/results":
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
        if url.path == "/api/check" and params.get("check") in CHECK_IDS:
            self.send_json(check_detail(path, params["check"]))
            return
        raise FileNotFoundError


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results-dir", type=Path, help="Directory containing one folder per repository.")
    parser.add_argument("--port", type=int, default=8765, help="Local port (default: 8765).")
    args = parser.parse_args()
    if args.results_dir is not None and not args.results_dir.is_dir():
        parser.error(f"Directory does not exist: {args.results_dir}")
    with ThreadingHTTPServer(("127.0.0.1", args.port), ViewerHandler) as server:
        server.results_dir = args.results_dir.resolve() if args.results_dir is not None else None
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
