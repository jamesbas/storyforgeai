"""The WanGP LLM server's request handling, without WanGP or a GPU: python -m unittest discover wangp-llm-server"""
import base64
import json
import os
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import protocol  # noqa: E402
import wangp_llm_server as server  # noqa: E402

LIMITS = {"default_max_tokens": 4096, "max_tokens_cap": 16384, "thinking_default": False}


def parse(body):
    return protocol.parse_chat_request(body, **LIMITS)


class ParseChatRequest(unittest.TestCase):
    def test_merges_system_messages_and_reads_text_parts(self):
        request = parse({"messages": [
            {"role": "system", "content": "Agent rules"},
            {"role": "developer", "content": "Schema hint"},
            {"role": "user", "content": [{"type": "text", "text": "Scene"}, {"type": "text", "text": "Brief"}]},
        ], "max_tokens": 900, "temperature": 0.7, "seed": 3})
        self.assertEqual(request.messages, [
            {"role": "system", "content": "Agent rules\n\nSchema hint"},
            {"role": "user", "content": "Scene\nBrief"},
        ])
        self.assertEqual((request.max_tokens, request.temperature, request.seed, request.thinking), (900, 0.7, 3, False))

    def test_json_object_adds_an_instruction_and_text_does_not(self):
        messages = [{"role": "user", "content": "Go"}]
        self.assertEqual(parse({"messages": messages, "response_format": {"type": "json_object"}}).messages[0],
                         {"role": "system", "content": protocol.JSON_MODE_INSTRUCTION})
        self.assertEqual(parse({"messages": messages, "response_format": {"type": "text"}}).messages, messages)

    def test_refuses_json_schema_in_words_a_format_ladder_recognises(self):
        with self.assertRaises(protocol.ProtocolError) as caught:
            parse({"messages": [{"role": "user", "content": "Go"}], "response_format": {"type": "json_schema", "json_schema": {}}})
        self.assertEqual(caught.exception.status, 400)
        self.assertIn("response_format", caught.exception.message)

    def test_refuses_streaming_tools_and_remote_images(self):
        remote = {"role": "user", "content": [{"type": "image_url", "image_url": {"url": "http://example.com/a.png"}}]}
        for body in ({"messages": [remote]},
                     {"messages": [{"role": "user", "content": "Go"}], "stream": True},
                     {"messages": [{"role": "user", "content": "Go"}], "tools": [{"type": "function"}]},
                     {"messages": [{"role": "system", "content": "No user turn"}]},
                     {"messages": []}):
            with self.assertRaises(protocol.ProtocolError):
                parse(body)

    def test_reads_inline_images_with_the_text_around_each(self):
        png = base64.b64encode(b"fake-png").decode()
        url = {"url": f"data:image/png;base64,{png}"}
        request = parse({"messages": [
            {"role": "system", "content": "Grade the frames."},
            {"role": "user", "content": [{"type": "text", "text": "Start frame:"}, {"type": "image_url", "image_url": url},
                                         {"type": "image_url", "image_url": url}, {"type": "text", "text": "Is she seated?"}]},
        ]})
        self.assertEqual(request.vision, protocol.VisionInput(images=[b"fake-png", b"fake-png"], labels=["Start frame:", ""],
                                                             trailing="Is she seated?"))
        self.assertEqual(request.messages[1], {"role": "user", "content": "Start frame:\nIs she seated?"})
        # One question: WanGP's vision path has no conversation.
        with self.assertRaises(protocol.ProtocolError):
            parse({"messages": [{"role": "user", "content": "Earlier"}, {"role": "assistant", "content": "Reply"},
                                {"role": "user", "content": [{"type": "image_url", "image_url": url}]}]})
        with self.assertRaises(protocol.ProtocolError):
            parse({"messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:text/plain;base64,eA=="}}]}]})

    def test_thinking_budget_turns_thinking_on_or_off_and_defaults_from_the_server(self):
        messages = [{"role": "user", "content": "Go"}]
        self.assertEqual((parse({"messages": messages, "thinking_budget": 2048}).thinking,
                          parse({"messages": messages, "thinking_budget": 2048}).thinking_budget), (True, 2048))
        self.assertFalse(parse({"messages": messages, "thinking_budget": 0}).thinking)
        self.assertIsNone(parse({"messages": messages}).thinking_budget)
        thinking = protocol.parse_chat_request({"messages": messages, "reasoning_effort": "high"}, default_max_tokens=10,
                                               max_tokens_cap=100, thinking_default=False, thinking_budget_default=4096)
        self.assertEqual(thinking.thinking_budget, 4096)
        with self.assertRaises(protocol.ProtocolError):
            parse({"messages": messages, "thinking_budget": -1})

    def test_a_json_request_is_told_to_finish_with_json_when_its_thinking_runs_out(self):
        wangp = "\n<wangp_runtime_update>\nOutput only the finished prompt now.\n</wangp_runtime_update>\n</think>\n\n"
        told = protocol.json_answer_notice(wangp)
        self.assertNotIn("finished prompt", told)
        self.assertIn("one complete JSON object", told)
        self.assertTrue(told.startswith("\n<wangp_runtime_update>\n") and told.endswith("\n</wangp_runtime_update>\n</think>\n\n"))
        # A WanGP that words this differently is left alone rather than given a message without its markup.
        self.assertEqual(protocol.json_answer_notice("Answer now."), "Answer now.")
        ask = {"messages": [{"role": "user", "content": "x"}]}
        self.assertTrue(parse({**ask, "response_format": {"type": "json_object"}}).json_mode)
        self.assertFalse(parse(ask).json_mode)
    def test_caps_max_tokens_and_reads_reasoning_effort(self):
        messages = [{"role": "user", "content": "Go"}]
        self.assertEqual(parse({"messages": messages, "max_tokens": 24000}).max_tokens, 16384)
        self.assertEqual(parse({"messages": messages, "max_completion_tokens": 50}).max_tokens, 50)
        self.assertEqual(parse({"messages": messages}).max_tokens, 4096)
        self.assertTrue(parse({"messages": messages, "reasoning_effort": "medium"}).thinking)
        self.assertFalse(parse({"messages": messages, "reasoning_effort": "none"}).thinking)
        with self.assertRaises(protocol.ProtocolError):
            parse({"messages": messages, "max_tokens": 0})
        with self.assertRaises(protocol.ProtocolError):
            parse({"messages": messages, "temperature": 3})


class Responses(unittest.TestCase):
    def test_truncation_reports_length(self):
        for stop_reason, expected in (("stop_token", "stop"), ("max_tokens", "length"),
                                      ("thought_budget_exhausted", "length"), ("context_limit", "length"), (None, "stop")):
            response = protocol.completion_response("wangp/x", "{}", stop_reason=stop_reason, prompt_tokens=5, completion_tokens=2)
            self.assertEqual(response["choices"][0]["finish_reason"], expected)
            self.assertEqual(response["usage"]["total_tokens"], 7)

    def test_host_check_accepts_loopback_names_only(self):
        for host in ("127.0.0.1:7868", "localhost", "[::1]:7868", "LOCALHOST:1"):
            self.assertTrue(protocol.host_allowed(host, "127.0.0.1"), host)
        for host in ("evil.example:7868", "", None, "192.168.1.5:7868"):
            self.assertFalse(protocol.host_allowed(host, "127.0.0.1"), host)
        self.assertTrue(protocol.host_allowed("100.64.0.10:7868", "100.64.0.10"))


class FakeEngine:
    engine_name = "qwen4_35b_a3b"

    def __init__(self, hold: threading.Event | None = None):
        self.requests = []
        self.hold = hold
        self.reported = threading.Event()

    def generate(self, request, on_progress=None):
        self.requests.append(request)
        if on_progress:
            on_progress({"phase": "writing", "promptTokens": 11, "completionTokens": 3, "tokensPerSecond": 212.5})
        self.reported.set()
        if self.hold:
            self.hold.wait(5)
        return {"text": '{"ok": true}', "stop_reason": "stop_token", "prompt_tokens": 11, "completion_tokens": 4,
                "tokens_per_second": 100.0, "read_tokens_per_second": 4400.0, "seconds": 0.04}


class HttpServer(unittest.TestCase):
    def setUp(self):
        args = server.parse_args(["--port", "0", "--idle-exit-seconds", "0"])
        self.state = server.ServerState(args)
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(self.state))
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.state.worker.shutdown(wait=False)

    def call(self, path, body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data=data, method="GET" if body is None else "POST",
                                         headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            with error:
                return error.code, json.loads(error.read())

    def chat(self):
        return self.call("/v1/chat/completions", {"model": "wangp/qwen4_35b_a3b", "messages": [{"role": "user", "content": "Go"}]})

    def test_reports_loading_then_serves_completions_once_ready(self):
        self.assertEqual(self.call("/health")[1]["state"], "loading")
        self.assertEqual(self.call("/v1/models")[1]["data"][0]["state"], "not-loaded")
        status, body = self.chat()
        self.assertEqual((status, body["error"]["code"]), (503, "model_loading"))

        fake = FakeEngine()
        with self.state.lock:
            self.state.engine, self.state.state = fake, "ready"
        self.assertEqual(self.call("/v1/models")[1]["data"][0], {
            "id": "wangp/qwen4_35b_a3b", "object": "model", "owned_by": "wangp", "type": "llm", "state": "loaded"})
        status, body = self.chat()
        self.assertEqual(status, 200)
        self.assertEqual(body["choices"][0], {"index": 0, "message": {"role": "assistant", "content": '{"ok": true}'}, "finish_reason": "stop"})
        self.assertEqual(body["model"], "wangp/qwen4_35b_a3b")
        self.assertEqual(len(fake.requests), 1)

    def test_publishes_live_progress_while_writing_and_the_totals_after(self):
        hold = threading.Event()
        fake = FakeEngine(hold)
        with self.state.lock:
            self.state.engine, self.state.state = fake, "ready"
        self.assertIsNone(self.call("/health")[1]["activity"])
        reply = {}
        worker = threading.Thread(target=lambda: reply.update(result=self.chat()))
        worker.start()
        self.assertTrue(fake.reported.wait(5))
        activity = self.call("/health")[1]["activity"]
        self.assertEqual((activity["phase"], activity["completionTokens"], activity["tokensPerSecond"]), ("writing", 3, 212.5))
        self.assertEqual(activity["maxTokens"], 4096)
        # The first call after loading is flagged: it spends its first seconds warming the engine up.
        self.assertTrue(activity["warmingUp"])
        hold.set()
        worker.join(5)
        self.assertEqual(reply["result"][0], 200)
        health = self.call("/health")[1]
        self.assertIsNone(health["activity"])
        self.assertEqual({k: health["last"][k] for k in ("promptTokens", "completionTokens", "tokensPerSecond", "readTokensPerSecond")},
                         {"promptTokens": 11, "completionTokens": 4, "tokensPerSecond": 100.0, "readTokensPerSecond": 4400})

    def test_shutdown_waits_for_the_generation_in_progress_and_refuses_new_ones(self):
        hold = threading.Event()
        fake = FakeEngine(hold)
        with self.state.lock:
            self.state.engine, self.state.state = fake, "ready"
        exits = []
        original = server.shutdown
        server.shutdown = lambda reason: exits.append(reason)
        try:
            reply = {}
            worker = threading.Thread(target=lambda: reply.update(result=self.chat()))
            worker.start()
            self.assertTrue(fake.reported.wait(5))
            stopper = threading.Thread(target=server.stop_and_exit, args=(self.state, "requested", 5))
            stopper.start()
            time.sleep(0.3)
            # Mid-generation: the process must not exit yet, and nothing new may start.
            self.assertEqual(exits, [])
            self.assertTrue(self.state.stopping.is_set())
            self.assertEqual(self.chat()[1]["error"]["code"], "model_stopping")
            hold.set()
            stopper.join(5)
            worker.join(5)
            self.assertEqual(exits, ["requested"])
            self.assertEqual(reply["result"][0], 200)
        finally:
            server.shutdown = original
    def test_reports_a_failed_load(self):
        with self.state.lock:
            self.state.state, self.state.error = "failed", "ImportError: renamed"
        self.assertEqual(self.call("/health")[1]["error"], "ImportError: renamed")
        status, body = self.chat()
        self.assertEqual(status, 503)
        self.assertIn("renamed", body["error"]["message"])

    def test_refuses_foreign_hosts_and_non_json_posts(self):
        self.assertEqual(self.call("/health", headers={"Host": "rebound.example"})[0], 403)
        request = urllib.request.Request(self.base + "/shutdown", data=b"x", method="POST", headers={"Content-Type": "text/plain"})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=5)
        caught.exception.close()
        self.assertEqual(caught.exception.code, 415)


if __name__ == "__main__":
    unittest.main()
