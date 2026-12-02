import io
import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from unittest.mock import patch
from urllib.error import HTTPError

from src.clients import http_client, llm_client


ENDPOINT = "https://llm.ai.e-infra.cz/v1/chat/completions"
TASK = {"id": "G2.2", "instruction": "Assess the title.", "valueSchema": {}, "responseSchema": {}, "allowExtraKeys": True}
ANSWER = {"coverage": "complete", "items": []}


def response():
    return io.BytesIO(json.dumps(ANSWER).encode())


def rejection(code=429, retry_after=None):
    headers = {} if retry_after is None else {"Retry-After": retry_after}
    return HTTPError(ENDPOINT, code, "Rejected", headers, io.BytesIO())


class LLMRateLimitTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"LLM_URL": ENDPOINT}, clear=True))
        self.gate = llm_client._RequestGate()
        self.enterContext(patch.object(llm_client, "_request_gate", self.gate))

    def simulate_waits(self):
        now = 100.0

        def advance(timeout):
            nonlocal now
            self.assertGreater(timeout, 0)
            now += timeout

        self.enterContext(patch.object(llm_client.time, "monotonic", side_effect=lambda: now))
        self.enterContext(patch.object(llm_client.random, "random", return_value=0.25))
        return self.enterContext(patch.object(self.gate.condition, "wait", side_effect=advance))

    def test_concurrent_evaluations_share_slots_until_the_response_is_read(self):
        workers = 8
        for setting, expected in ((None, 2), ("3", 3), ("8", 4)):
            with self.subTest(setting=setting):
                if setting:
                    os.environ["LLM_MAX_CONCURRENCY"] = setting
                start = threading.Barrier(workers)
                full, overflow, release = threading.Event(), threading.Event(), threading.Event()
                lock = threading.Lock()
                active = 0

                class SlowResponse(io.BytesIO):
                    def read(self, size):
                        nonlocal active
                        with lock:
                            active += 1
                            if active == expected:
                                full.set()
                            if active > expected:
                                overflow.set()
                        try:
                            if not release.wait(5):
                                raise AssertionError("Timed out waiting to release the test response.")
                            return super().read(size)
                        finally:
                            with lock:
                                active -= 1

                def evaluate():
                    start.wait(timeout=5)
                    return llm_client.evaluate_task(TASK, [])

                def send(request, timeout):
                    return SlowResponse(json.dumps(ANSWER).encode())

                with patch.object(llm_client, "urlopen", side_effect=send):
                    with ThreadPoolExecutor(max_workers=workers) as pool:
                        futures = [pool.submit(evaluate) for _ in range(workers)]
                        try:
                            self.assertTrue(full.wait(3))
                            self.assertFalse(overflow.wait(0.05))
                        finally:
                            release.set()
                        self.assertEqual([future.result() for future in futures], [ANSWER] * workers)
                        self.assertFalse(overflow.is_set())

    def test_retries_same_request_after_delta_seconds_or_http_date(self):
        wait = self.simulate_waits()
        now = datetime(2026, 12, 1, tzinfo=timezone.utc)
        retry_date = format_datetime(now + timedelta(seconds=90), usegmt=True)
        first, second = rejection(retry_after="7"), rejection(retry_after=retry_date)
        with patch.object(http_client, "datetime", wraps=datetime) as wall_clock:
            wall_clock.now.return_value = now
            with patch.object(llm_client, "urlopen", side_effect=[first, second, response(), response()]) as send:
                self.assertEqual(llm_client.evaluate_task(TASK, []), ANSWER)
                self.assertEqual(llm_client.evaluate_task(TASK, []), ANSWER)
        self.assertEqual([call.kwargs["timeout"] for call in wait.call_args_list], [7, 90])
        self.assertIs(send.call_args_list[0].args[0], send.call_args_list[2].args[0])
        self.assertTrue(first.fp.closed and second.fp.closed)

    def test_persistent_429_stops_retrying_and_next_check_observes_the_cooldown(self):
        wait = self.simulate_waits()
        errors = [rejection(retry_after="invalid") for _ in range(5)]
        with patch.object(llm_client, "urlopen", side_effect=[*errors, response()]) as send:
            result = llm_client.evaluate_task(TASK, [])
            self.assertEqual(result, {"coverage": "unsure", "items": [], "error": "LLM endpoint returned HTTP 429."})
            self.assertEqual(send.call_count, 5)
            self.assertEqual(llm_client.evaluate_task(TASK, []), ANSWER)
        self.assertEqual([call.kwargs["timeout"] for call in wait.call_args_list], [1.25, 2.25, 4.25, 8.25, 16.25])
        self.assertTrue(all(error.fp.closed for error in errors))

    def test_other_http_errors_return_immediately_and_release_the_slot(self):
        os.environ["LLM_MAX_CONCURRENCY"] = "1"
        wait = self.simulate_waits()
        with patch.object(llm_client, "urlopen", side_effect=[rejection(401), response()]):
            self.assertIn("401", llm_client.evaluate_task(TASK, [])["error"])
            self.assertEqual(llm_client.evaluate_task(TASK, []), ANSWER)
        wait.assert_not_called()
