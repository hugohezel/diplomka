"""Exercise streamed progress through the real adapters and HTTP handler, offline."""

import json
import sys
import threading
import unittest
from contextlib import ExitStack, contextmanager
from copy import deepcopy
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import server
from src.adapters import cern_open_data_adapter, mdposit_adapter
from src.adapters import mast_adapter, metabolights_adapter, opencontext_adapter, openml_adapter, zenodo_adapter
from src.clients import llm_client, repository_client
from src.searchability.lookups import LookupService
from src.utils import aggregator_checks


ZENODO_RECORD = {
    "id": 123,
    "metadata": {"title": "River temperature observations", "description": "Daily river temperature measurements."},
}
OPENML_RECORD = {"data_set_description": {"id": "61"}}
OPENCONTEXT_UUID = "00112233-4455-6677-8899-aabbccddeeff"
OPENCONTEXT_RECORD = {"id": f"https://opencontext.org/subjects/{OPENCONTEXT_UUID}", "uuid": OPENCONTEXT_UUID,
                      "type": "FeatureCollection", "@context": {"@vocab": "https://opencontext.org/"}}
MAST_OBSERVATION = {"status": "COMPLETE", "data": [{"obsid": "123"}], "paging": {"rowsFiltered": 1}}
METABOLIGHTS_RECORD = {"mtblsStudy": {}, "isaInvestigation": {"identifier": "MTBLS1", "studies": [{"identifier": "MTBLS1"}]}}


def semantic_response(task, fields, **kwargs):
    return {"coverage": "complete", "items": []}


@contextmanager
def offline_services(semantic=semantic_response):
    with ExitStack() as stack:
        for module, value in (
            (repository_client, ZENODO_RECORD),
            (openml_adapter, OPENML_RECORD),
            (mast_adapter, MAST_OBSERVATION),
            (opencontext_adapter, OPENCONTEXT_RECORD),
            (metabolights_adapter, METABOLIGHTS_RECORD),
        ):
            stack.enter_context(patch.object(module, "fetch_json", side_effect=lambda *args, record=value, **kwargs: deepcopy(record)))
        stack.enter_context(patch.object(llm_client, "evaluate_task", side_effect=semantic))
        stack.enter_context(patch.object(LookupService, "lookup", return_value=[]))
        stack.enter_context(patch.object(aggregator_checks, "find_in_openaire", return_value=("record", "https://example.test/openaire")))
        stack.enter_context(patch.object(aggregator_checks, "find_in_openalex", return_value=("record", "https://example.test/openalex")))
        yield


class AdapterProgressTests(unittest.TestCase):
    def test_all_repositories_emit_ordered_progress_and_unchanged_results(self):
        with offline_services():
            for repository, reference in (
                ("zenodo", "123"),
                ("openml", "61"),
                ("opencontext", OPENCONTEXT_RECORD["id"]),
                ("mast", "123"),
                ("metabolights", "MTBLS1"),
            ):
                with self.subTest(repository=repository):
                    events = []
                    result = server.evaluate_reference(reference, repository, on_event=events.append)
                    self.assertEqual(events[0]["event"], "record_loaded")
                    self.assertEqual(events[0]["catalogue"]["repository"], repository)
                    checks = result["checks"]["recordLevel"]
                    self.assertEqual(len(checks), 26)
                    progress = events[1:53]
                    for index, check in enumerate(checks):
                        preview = events[0]["catalogue"]["checks"][index]
                        self.assertEqual(preview["question"], check["question"])
                        self.assertTrue(check["explanation"]["summary"])
                        self.assertNotEqual(check["explanation"]["summary"], check["passRule"])
                        self.assertEqual(progress[index * 2], {"event": "check_started", "testId": check["testId"]})
                        self.assertEqual(progress[index * 2 + 1], {"event": "check_finished", "check": check})
                    self.assertEqual(sum(event["event"] == "aggregator_finished" for event in events), 2)

    def test_fast_aggregator_is_reported_before_slow_aggregator(self):
        release = threading.Event()
        finished = []

        def slow_lookup(doi):
            if not release.wait(2):
                raise AssertionError("The faster aggregator was buffered behind the slower one.")
            return "slow", "https://example.test/slow"

        def on_event(event):
            if event["event"] == "aggregator_finished":
                finished.append(event["check"]["label"])
                release.set()

        with patch.object(aggregator_checks, "find_in_openaire", side_effect=slow_lookup), patch.object(
            aggregator_checks, "find_in_openalex", return_value=("fast", "https://example.test/fast")
        ):
            try:
                results = aggregator_checks.evaluate_aggregators("10.1234/example", on_event=on_event)
            finally:
                release.set()
        self.assertEqual(finished, ["Discoverable in OpenAlex", "Discoverable in OpenAIRE"])
        self.assertEqual([result["label"] for result in results], ["Discoverable in OpenAIRE", "Discoverable in OpenAlex"])


class ExplanationTests(unittest.TestCase):
    def evaluate(self, record, semantic=semantic_response):
        with offline_services(semantic):
            return {check["testId"]: check for check in zenodo_adapter.evaluate(record, reference="Zenodo:123")}

    def test_cern_run_numbers_count_as_searchable_subject_terms(self):
        record = {"id": "6004", "metadata": {"type": {"primary": "Dataset"}, "run_numbers": ["193834", "193835"]}}
        with offline_services(), patch.object(cern_open_data_adapter, "fetch_json", return_value=record):
            checks = server.evaluate_reference("6004", "cern-open-data")["checks"]["recordLevel"]

        result = next(check for check in checks if check["testId"] == "G4.1")
        items = result["explanation"]["items"]
        self.assertEqual(result["status"], "PASS")
        self.assertEqual([(item["value"], item["path"], item["status"]) for item in items],
                         [("193834", "/metadata/run_numbers/0", "PASS"), ("193835", "/metadata/run_numbers/1", "PASS")])

    def test_mdposit_g8_1_treats_force_field_and_water_model_as_settings(self):
        def incomplete_review(task, fields, **kwargs):
            return {"coverage": "unsure", "items": []}

        methods = {"METHOD": "Classical MD", "PROGRAM": "Amber"}
        for production, description, expected in (
            (methods, None, "PASS"),
            ({}, None, "FAIL"),
            (methods, "Part of the trajectory may have been smoothed.", "UNSURE"),
        ):
            metadata = {**production, "FF": ["ParmBSC1"], "WAT": "OPC", "DESCRIPTION": description}
            record = {"accession": "MD-A003OP", "metadata": metadata}
            with self.subTest(metadata=metadata), offline_services(incomplete_review), patch.object(
                mdposit_adapter, "fetch_json", return_value=record
            ):
                checks = server.evaluate_reference(record["accession"], "mdposit")["checks"]["recordLevel"]
                result = next(check for check in checks if check["testId"] == "G8.1")
                self.assertEqual(result["status"], expected)
                self.assertCountEqual([item["value"] for item in result["explanation"]["items"]], production.values())
                review = next(step for step in result["steps"] if step["operation"] == "LLM")
                self.assertEqual(review["executed"], bool(description))
                if description:
                    self.assertEqual([field["path"] for field in review["input"]["fields"]], ["/metadata/DESCRIPTION"])

    def test_selects_the_passing_identifier_and_the_failing_file(self):
        checks = self.evaluate({"id": "bad", "doi": "10.5281/zenodo.123",
                                "metadata": {"title": "Untitled"}, "files": [{"key": "data.csv"}, {"key": "measurements"}]})
        self.assertEqual(checks["G1.1"]["status"], "PASS")
        self.assertEqual(checks["G1.1"]["explanation"]["example"], "10.5281/zenodo.123")
        self.assertEqual(checks["G5.3"]["status"], "FAIL")
        self.assertEqual(checks["G5.3"]["explanation"]["example"], "measurements")
        files = checks["G5.3"]["explanation"]["items"]
        self.assertEqual([(f["value"], f["path"], f["status"]) for f in files],
                         [("data.csv", "/files/0/key", "PASS"), ("measurements", "/files/1/key", "FAIL")])
        self.assertEqual(files[0]["facts"], [{"label": "Filename extension", "text": "csv", "path": "/files/0/key"}])
        self.assertIn("placeholder", checks["G2.1"]["explanation"]["summary"])
        self.assertEqual(checks["G2.1"]["explanation"]["example"], "Untitled")

    def test_distinguishes_missing_partial_and_inapplicable_metadata(self):
        checks = self.evaluate({"metadata": {}})
        self.assertEqual(checks["G2.1"]["status"], "FAIL")
        self.assertIn("no title", checks["G2.1"]["explanation"]["summary"])
        self.assertEqual(checks["G5.3"]["status"], "UNSURE")
        self.assertIn("complete file list", checks["G5.3"]["explanation"]["summary"])
        self.assertEqual(checks["G6.3"]["status"], "NOT_APPLICABLE")
        self.assertIn("no identifiers", checks["G6.3"]["explanation"]["summary"])
        self.assertNotIn("example", checks["G6.3"]["explanation"])
        self.assertEqual(checks["G6.3"]["explanation"]["items"], [])

    def test_every_identifier_explains_namespace_and_only_the_syntax_actually_checked(self):
        record = {"id": 123, "links": {"html": "https://zenodo.org/records/123"},
                  "metadata": {"alternate_identifiers": [
                      {"identifier": "123"}, {"identifier": "10.bad"}, {"identifier": "abc", "scheme": "local"},
                      {"identifier": "10.1234/demo", "scheme": "isbn"}, {"identifier": "123"},
                      {"identifier": "0000-0002-1825-0097", "scheme": "orcid"},
                  ]}}
        result = self.evaluate(record)["G1.1"]
        details = result["explanation"]["items"]
        self.assertEqual(result["status"], "PASS")
        self.assertIn("3 of 8", result["explanation"]["summary"])
        self.assertEqual([i["status"] for i in details], ["PASS", "PASS", "FAIL", "FAIL", "UNSURE", "FAIL", "FAIL", "PASS"])
        self.assertEqual([i["path"] for i in details], ["/id", "/links/html", *[
            f"/metadata/alternate_identifiers/{i}/identifier" for i in range(6)]])
        self.assertIn("zenodo_record", details[0]["facts"][0]["text"])
        self.assertEqual(details[0]["facts"][1]["rule"], "[1-9][0-9]*")
        self.assertIn("123", details[1]["facts"][1]["text"])
        self.assertEqual([fact["label"] for fact in details[2]["facts"]], ["Namespace"])
        self.assertIn("doi", details[3]["facts"][0]["text"])
        self.assertIn("Invalid", details[3]["facts"][1]["text"])
        self.assertIn("local", details[4]["facts"][0]["text"])
        self.assertFalse(any("rule" in fact for fact in details[5]["facts"]))
        self.assertIn("isbn", details[5]["facts"][-1]["text"])
        self.assertNotIn("path", details[5]["facts"][0])
        self.assertEqual(details[5]["facts"][-1]["path"], "/metadata/alternate_identifiers/3/scheme")
        self.assertIn("check digit", details[7]["facts"][1]["rule"])

    def test_repeated_descriptions_keep_their_individual_field_paths(self):
        result = self.evaluate({"metadata": {"title": "River data", "description": "River data", "notes": "River data"}})["G3.2"]
        self.assertEqual(result["status"], "FAIL")
        self.assertEqual([item["path"] for item in result["explanation"]["items"]], ["/metadata/description", "/metadata/notes"])
        self.assertTrue(all("repeats a title" in item["facts"][0]["text"] for item in result["explanation"]["items"]))

    def test_uses_only_validated_semantic_reasons_and_quotes(self):
        def answer(quote):
            def semantic(task, fields, **kwargs):
                if task["id"] != "G2.2":
                    return {"coverage": "unsure", "items": [], "error": "Service offline."}
                return {"coverage": "complete", "items": [{
                    "key": "subject", "status": "PASS", "value": {"detail": quote, "type": "subject"},
                    "reason": "The title names the measured property.",
                    "evidence": [{"path": fields[0]["path"], "quote": quote}],
                }]}
            return semantic

        valid = self.evaluate(ZENODO_RECORD, answer("temperature"))
        explanation = valid["G2.2"]["explanation"]
        self.assertEqual(explanation["summary"], "The title names the measured property.")
        self.assertEqual(explanation["items"][0]["quotes"], [{"path": "/metadata/title", "quote": "temperature"}])
        self.assertIn("unavailable", valid["G3.1"]["explanation"]["summary"])
        rejected = self.evaluate(ZENODO_RECORD, answer("salinity"))["G2.2"]
        self.assertEqual(rejected["status"], "UNSURE")
        self.assertNotIn("example", rejected["explanation"])
        self.assertNotIn("quotes", rejected["explanation"]["items"][0])
        self.assertIn("verifiable evidence", rejected["explanation"]["summary"])


class QuietHandler(server.Handler):
    def log_message(self, *args):
        pass


class StreamingHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=3)

    def request(self, body, accept="application/x-ndjson"):
        connection = HTTPConnection(*self.httpd.server_address, timeout=5)
        self.addCleanup(connection.close)
        connection.request("POST", "/evaluate", body=json.dumps(body), headers={"Content-Type": "application/json", "Accept": accept})
        return connection.getresponse()

    def test_progress_arrives_while_llm_is_still_blocked(self):
        release = threading.Event()
        entered = threading.Event()

        def blocked_semantic(task, fields, **kwargs):
            if task["id"] == "G2.2":
                entered.set()
                if not release.wait(4):
                    raise AssertionError("The client did not receive progress before inference finished.")
            return semantic_response(task, fields, **kwargs)

        with offline_services(blocked_semantic):
            try:
                response = self.request({"reference": "123", "repository": "zenodo"})
                self.assertEqual(response.status, 200)
                self.assertEqual(response.getheader("Content-Type"), "application/x-ndjson; charset=utf-8")
                self.assertEqual(response.getheader("X-Accel-Buffering"), "no")
                events = []
                while True:
                    event = json.loads(response.readline())
                    events.append(event)
                    if event == {"event": "check_started", "testId": "G2.2"}:
                        break
                self.assertTrue(entered.wait(1))
                self.assertEqual(sum(event["event"] == "check_finished" for event in events), 3)
                self.assertFalse(release.is_set())
                release.set()
                events.extend(json.loads(line) for line in response if line.strip())
            finally:
                release.set()
        self.assertEqual(events[-1]["event"], "evaluation_finished")
        self.assertEqual(len(events[-1]["result"]["checks"]["recordLevel"]), 26)

    def test_invalid_input_keeps_http_error_response(self):
        response = self.request({"reference": " "})
        self.assertEqual(response.status, 400)
        self.assertTrue(response.getheader("Content-Type").startswith("application/json"))
        self.assertIn("error", json.load(response))

    def test_error_after_progress_is_a_terminal_stream_event(self):
        def fail(reference, repository, *, on_event):
            on_event({"event": "check_started", "testId": "G2.2"})
            raise ValueError("Malformed upstream response")

        with patch.object(server, "evaluate_reference", side_effect=fail):
            response = self.request({"reference": "123"})
            events = [json.loads(line) for line in response if line.strip()]
        self.assertEqual(response.status, 200)
        self.assertEqual(events[-1], {"event": "evaluation_error", "error": "Invalid service response: Malformed upstream response"})
        self.assertFalse(any(event["event"] == "evaluation_finished" for event in events))

    def test_json_clients_still_receive_a_complete_result(self):
        with offline_services():
            response = self.request({"reference": "123", "repository": "zenodo"}, "application/json")
            result = json.load(response)
        self.assertEqual(response.status, 200)
        self.assertEqual(len(result["checks"]["recordLevel"]), 26)
        self.assertEqual(len(result["checks"]["aggregators"]), 2)


if __name__ == "__main__":
    unittest.main()
