"""Evaluate the saved samples with the same backend as POST /evaluate."""

import argparse
import json
import os
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from socket import EAI_AGAIN, gaierror
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError, URLError
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(HERE.parent))

from src.clients.http_client import retry_after_seconds
from src.server import ADAPTERS, evaluate_reference


DEFAULT_DATA_DIR = HERE / "data"
MAX_FETCH_ATTEMPTS = 3


def read_sample(repository, limit, data_dir=DEFAULT_DATA_DIR):
    path = data_dir / f"{repository}.txt"
    identifiers = [line.strip() for line in path.read_text(encoding="utf-8").splitlines()]
    if not identifiers or len(identifiers) != len(set(identifiers)):
        raise ValueError(f"{path} must contain a nonempty sample of unique identifiers.")
    for identifier in identifiers:
        if not identifier or not ADAPTERS[repository].can_handle(f"{repository}:{identifier}"):
            raise ValueError(f"Invalid {repository} identifier in {path}: {identifier!r}")
    return [(repository, identifier) for identifier in identifiers[:limit]]


def save_result(path, result):
    # Only a fully written result becomes visible under the final filename.
    output = NamedTemporaryFile("w", dir=path.parent, suffix=".tmp", delete=False, encoding="utf-8")
    temporary = Path(output.name)
    try:
        with output:
            json.dump(result, output, ensure_ascii=False, separators=(",", ":"))
            output.write("\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def retry_delay(error, attempt):
    """Retry transient fetch failures, deferring to the service for up to 30 seconds."""
    delay = 2 ** attempt
    if isinstance(error, HTTPError):
        if error.code not in (408, 429, 500, 502, 503, 504):
            return None
        delay = max(delay, retry_after_seconds(error.headers.get("Retry-After") if error.headers else None))
    else:
        reason = error.reason if isinstance(error, URLError) else error
        temporary_dns_error = isinstance(reason, gaierror) and reason.errno == EAI_AGAIN
        if not isinstance(reason, (TimeoutError, ConnectionError)) and not temporary_dns_error:
            return None
    return delay if delay <= 30 else None


def evaluate_one(repository, identifier, results_dir):
    filename_id = quote(identifier, safe="" if os.name == "nt" else ":")
    path = results_dir / repository / f"id_{filename_id}.json"
    legacy_journal = path.with_suffix(".partial.jsonl")
    if path.is_file():
        legacy_journal.unlink(missing_ok=True)
        return "skipped", ""
    path.parent.mkdir(parents=True, exist_ok=True)
    record_loaded = False

    def mark_loaded(event):
        nonlocal record_loaded
        if event["event"] == "record_loaded":
            record_loaded = True

    for attempt in range(1, MAX_FETCH_ATTEMPTS + 1):
        try:
            result = evaluate_reference(f"{repository}:{identifier}", repository, on_event=mark_loaded)
            break
        except Exception as error:
            delay = retry_delay(error, attempt) if not record_loaded and attempt < MAX_FETCH_ATTEMPTS else None
            if isinstance(error, HTTPError):
                error.close()
            if delay is None:
                return "error", f"{type(error).__name__}: {error}"
            time.sleep(delay)

    del result["repositoryResponse"]
    result["identifier"] = identifier
    save_result(path, result)
    legacy_journal.unlink(missing_ok=True)
    return "saved", ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", choices=sorted(ADAPTERS), nargs="+",
                        help="Process repositories in this order (default: all, alphabetically).")
    parser.add_argument("--workers", type=int, default=4,
                        help="Concurrent records (default: 4). LLM_MAX_CONCURRENCY separately limits LLM calls (default: 2).")
    parser.add_argument("--limit", type=int, help="Use only the first N sampled IDs per repository.")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="Folder containing the sample lists.")
    parser.add_argument("--results-dir", type=Path, default=HERE / "results", help="Destination for this run.")
    args = parser.parse_args()
    if args.workers < 1 or (args.limit is not None and args.limit < 1):
        parser.error("--workers and --limit must be positive.")

    repositories = dict.fromkeys(args.repository or sorted(ADAPTERS))
    try:
        samples = [read_sample(repo, args.limit, args.data_dir) for repo in repositories]
    except (OSError, ValueError) as error:
        parser.error(str(error))
    total = sum(len(sample) for sample in samples)
    if not os.environ.get("LLM_URL", "").strip():
        print("LLM_URL is unset. Semantic model calls will return UNSURE.", file=sys.stderr, flush=True)

    counts = Counter()
    completed = 0
    pool = ThreadPoolExecutor(max_workers=args.workers)
    try:
        for sample in samples:
            futures = {pool.submit(evaluate_one, *job, args.results_dir): job for job in sample}
            for future in as_completed(futures):
                repository, identifier = futures[future]
                status, detail = future.result()
                counts[status] += 1
                completed += 1
                print(f"[{completed}/{total}] {repository} {identifier} {status} {detail}".rstrip(), flush=True)
    finally:
        pool.shutdown(cancel_futures=True)
    print(f"Saved {counts['saved']}, skipped {counts['skipped']}, errors {counts['error']}.")
    return int(bool(counts["error"]))


if __name__ == "__main__":
    sys.exit(main())
