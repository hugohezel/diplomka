import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from evaluation import run


class BatchResultTests(unittest.TestCase):
    def setUp(self):
        self.results = Path(self.enterContext(TemporaryDirectory()))
        self.folder = self.results / "zenodo"

    def test_each_completed_record_is_saved_while_other_records_are_running(self):
        started, release = threading.Event(), threading.Event()
        checks = {"recordLevel": [{"testId": "G1.1", "status": "PASS"}], "aggregators": [{"status": "FAIL"}]}

        def evaluate(reference, repository, *, on_event):
            on_event({"event": "record_loaded"})
            on_event({"event": "check_finished", "check": checks["recordLevel"][0]})
            if reference == "zenodo:2":
                started.set()
                if not release.wait(5):
                    raise TimeoutError("The other record did not finish in time.")
            on_event({"event": "aggregator_finished", "check": checks["aggregators"][0]})
            return {"repositoryResponse": {}, "checks": checks}

        with patch.object(run, "evaluate_reference", side_effect=evaluate) as service, ThreadPoolExecutor(1) as pool:
            pending = pool.submit(run.evaluate_one, "zenodo", "2", self.results)
            try:
                self.assertTrue(started.wait(5))
                self.assertEqual(list(self.folder.iterdir()), [])
                self.assertEqual(run.evaluate_one("zenodo", "1", self.results), ("saved", ""))
                completed = self.folder / "id_1.json"
                self.assertEqual(list(self.folder.iterdir()), [completed])
                self.assertEqual(json.loads(completed.read_text()), {"identifier": "1", "checks": checks})
                self.assertEqual(run.evaluate_one("zenodo", "1", self.results), ("skipped", ""))
            finally:
                release.set()
            self.assertEqual(pending.result(), ("saved", ""))
            self.assertEqual(service.call_count, 2)

    def test_only_fetch_errors_are_retried_and_failed_records_have_no_output(self):
        attempts = 0

        def fail(reference, repository, *, on_event):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise TimeoutError("Fetching the record")
            on_event({"event": "record_loaded"})
            on_event({"event": "check_finished", "check": {"status": "PASS"}})
            raise TimeoutError("Evaluating the record")

        with patch.object(run, "evaluate_reference", side_effect=fail), patch.object(run.time, "sleep") as sleep:
            self.assertEqual(run.evaluate_one("zenodo", "1", self.results), ("error", "TimeoutError: Evaluating the record"))
        self.assertEqual(attempts, 2)
        sleep.assert_called_once_with(2)
        self.assertEqual(list(self.folder.iterdir()), [])
