"""Compare LLM verdicts against the golden sets."""

import argparse
import json
import os
from pathlib import Path

from src.clients import llm_client
from src.searchability.catalogue import catalogue, registries
from src.searchability.model import reduce_status
from src.searchability.semantics import task_response_schema, task_schema


ALL_ITEMS_CHECKS = {"G4.2", "G6.2", "G8.1", "G9.3"}
STATUSES = ("PASS", "FAIL", "UNSURE")


def verdicts(check_id, response, required_keys):
    if not isinstance(response, dict) or "error" in response:
        return None
    coverage, items = response.get("coverage"), response.get("items")
    if coverage not in ("complete", "unsure") or not isinstance(items, list):
        return None

    statuses = []
    required_verdicts = {}
    for item in items:
        if not isinstance(item, dict) or item.get("status") not in STATUSES:
            return None
        status = item["status"]
        statuses.append(status)
        key = item.get("key")
        if key in required_keys:
            if key in required_verdicts:
                return None
            required_verdicts[key] = status
    if len(required_verdicts) != len(required_keys):
        return None

    quantifier = "ALL" if check_id in ALL_ITEMS_CHECKS else "ANY"
    overall = reduce_status(statuses, quantifier=quantifier, complete=coverage == "complete")
    return overall, required_verdicts


def main():
    sets = json.loads(Path(__file__).with_name("golden_sets.json").read_text(encoding="utf-8"))["sets"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", choices=sets, help="Evaluate a single check (default: all checks).")
    args = parser.parse_args()
    if not os.environ.get("LLM_URL", "").strip():
        parser.error("Set LLM_URL to your LLM endpoint.")

    definitions = {check["id"]: check for check in catalogue()["checks"]}
    registry = registries()
    for check_id in [args.check] if args.check else sets:
        task = {
            "id": check_id,
            "instruction": definitions[check_id]["task"]["instruction"],
            "valueSchema": task_schema(check_id, registry),
            "responseSchema": task_response_schema(check_id, registry),
        }
        cases = sets[check_id]
        correct = errors = 0
        first_error = None
        for case in cases:
            inputs = case["input"]
            keys = inputs["requiredKeys"]
            expected = verdicts(check_id, case["expectedOutput"], keys)
            if expected is None:
                raise ValueError(f"Invalid golden verdicts in {case['id']}.")

            task["allowExtraKeys"] = inputs["allowExtraKeys"]
            response = llm_client.evaluate_task(task, inputs["fields"], required_keys=keys)
            actual = verdicts(check_id, response, keys)
            if actual is None:
                errors += 1
                if first_error is None:
                    message = response.get("error") if isinstance(response, dict) else None
                    first_error = message or "Invalid or missing verdicts in the response."
            correct += actual == expected

        print(f"{check_id}: accuracy {correct / len(cases):.1%} ({correct}/{len(cases)}), errors {errors}", flush=True)
        if first_error:
            print(f"  First error: {first_error}", flush=True)


if __name__ == "__main__":
    main()
