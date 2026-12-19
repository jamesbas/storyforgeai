"""WanGP LLM server: WanGP's own language-model engine behind an OpenAI-compatible API, for StoryForgeAI's planning agents.

Run it with the Python of WanGP's virtual environment (StoryForgeAI starts it on demand):

    <wangp>\\venv\\Scripts\\python.exe wangp_llm_server.py --app C:\\pinokio\\api\\wan.git\\app

Endpoints (loopback only):
    GET  /health                -> {"state": "loading" | "ready" | "failed", "model", "error", ...}
    GET  /v1/models             -> the one model this process serves
    POST /v1/chat/completions   -> OpenAI chat completion (no streaming, no json_schema; inline images go to WanGP's vision path)
    POST /shutdown              -> exits the process, which is the only way to hand back all of its VRAM and pinned RAM

The model loads in the background as soon as the port is bound, so /health answers while it loads.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import protocol  # noqa: E402

MAX_BODY_BYTES = 32 * 1024 * 1024


def log(message: str) -> None:
    print(f"[wangp-llm] {time.strftime('%H:%M:%S')} {message}", flush=True)


class ServerState:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.model = protocol.model_id(args.engine)
        self.state = "loading"
        self.error = ""
        self.load_seconds = 0.0
        self.last_used = time.monotonic()
        self.busy = 0
        # The completion in progress (for a live tokens-per-second display) and the one before it.
        self.activity: dict | None = None
        self.activity_started = 0.0
        self.last: dict | None = None
        # The first completion after loading also captures CUDA graphs and moves experts into VRAM.
        self.completed = 0
        self.lock = threading.Lock()
        # One worker thread owns the engine: it loads and generates on the same thread, one request at a time.
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="wangp-llm-engine")
        self.engine = None
        # Set by /shutdown: the generation in progress ends at its next step, and no new one starts.
        self.stopping = threading.Event()

    def health(self) -> dict:
        with self.lock:
            activity = None
            if self.activity is not None:
                activity = {**self.activity, "seconds": round(time.monotonic() - self.activity_started, 1)}
            return {"state": self.state, "model": self.model, "error": self.error, "pid": os.getpid(),
                    "loadSeconds": round(self.load_seconds, 1), "busy": self.busy > 0,
                    "idleSeconds": round(time.monotonic() - self.last_used, 1),
                    "activity": activity, "last": self.last}

    def progress(self, update: dict) -> None:
        with self.lock:
            if self.activity is not None:
                self.activity.update(update)


def load_engine(state: ServerState) -> None:
    args = state.args
    try:
        from engine import Engine, prepare

        prepare(args.app)
        engine = Engine(args.app, args.engine, args.quantization, args.speculative, args.repetition_penalty)
        engine.stop_requested = state.stopping.is_set
        log(f"loading engine {args.engine} (quantization {args.quantization or 'from WanGP settings'})")
        seconds = engine.load()
        with state.lock:
            state.engine = engine
            state.model = protocol.model_id(engine.engine_name)
            state.load_seconds = seconds
            state.state = "ready"
            state.last_used = time.monotonic()
        log(f"ready: {state.model} loaded in {seconds:.1f}s")
    except BaseException as error:  # noqa: BLE001 - reported on /health rather than killing the process silently
        traceback.print_exc()
        with state.lock:
            state.state = "failed"
            state.error = f"{type(error).__name__}: {error}"
        log(f"load failed: {state.error}")


def make_handler(state: ServerState):
    class Handler(BaseHTTPRequestHandler):
        server_version = "WanGP-LLM/1"

        def log_message(self, format, *args):  # noqa: A002 - the stdlib's signature
            if self.path not in ("/health", "/v1/models"):
                log(f"{self.command} {self.path} {format % args}")

        def _send(self, status: int, payload: dict) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _error(self, status: int, message: str, *, code: str = "invalid_request_error", param: str | None = None) -> None:
            self._send(status, protocol.error_response(message, code=code, param=param))

        def _guard(self) -> bool:
            if not protocol.host_allowed(self.headers.get("Host"), state.args.host):
                self._error(403, "Requests must address this machine by a loopback name.", code="forbidden")
                return False
            return True

        def _json_body(self):
            # A JSON content type forces a CORS preflight, which this server never grants, so a web page cannot post here.
            if "application/json" not in (self.headers.get("Content-Type") or "").lower():
                raise protocol.ProtocolError(415, "Content-Type must be application/json.")
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY_BYTES:
                raise protocol.ProtocolError(413, "Request body is too large.")
            raw = self.rfile.read(length) if length else b""
            try:
                return json.loads(raw or b"{}")
            except json.JSONDecodeError as error:
                raise protocol.ProtocolError(400, f"Request body is not valid JSON: {error}") from error

        def do_GET(self):  # noqa: N802 - the stdlib's naming
            if not self._guard():
                return
            if self.path == "/health":
                self._send(200, state.health())
            elif self.path in ("/v1/models", "/models"):
                self._send(200, protocol.models_response(state.model, state.health()["state"] == "ready"))
            else:
                self._error(404, f"No route for GET {self.path}.", code="not_found")

        def do_POST(self):  # noqa: N802
            if not self._guard():
                return
            try:
                if self.path == "/shutdown":
                    self._json_body()
                    self._send(200, {"state": "stopping"})
                    threading.Thread(target=stop_and_exit, args=(state, "requested"), daemon=True).start()
                elif self.path in ("/v1/chat/completions", "/chat/completions"):
                    self._chat(self._json_body())
                else:
                    self._error(404, f"No route for POST {self.path}.", code="not_found")
            except protocol.ProtocolError as error:
                self._error(error.status, error.message, code=error.code, param=error.param)

        def _chat(self, body) -> None:
            args = state.args
            request = protocol.parse_chat_request(body, default_max_tokens=args.default_max_tokens,
                                                  max_tokens_cap=args.max_tokens, thinking_default=args.thinking == "on",
                                                  thinking_budget_default=args.thinking_budget or None)
            health = state.health()
            if state.stopping.is_set():
                self._error(503, "The WanGP engine is shutting down.", code="model_stopping")
                return
            if health["state"] == "loading":
                self._error(503, "The WanGP engine is still loading. Retry when /health reports ready.", code="model_loading")
                return
            if health["state"] == "failed":
                self._error(503, f"The WanGP engine failed to load: {health['error']}", code="model_failed")
                return
            with state.lock:
                state.busy += 1
            try:
                result = state.worker.submit(run_completion, state, request).result()
            except Exception as error:  # noqa: BLE001
                traceback.print_exc()
                self._error(500, f"Generation failed: {type(error).__name__}: {error}", code="server_error")
                return
            finally:
                with state.lock:
                    state.busy -= 1
                    state.last_used = time.monotonic()
            log(f"generated {result['completion_tokens']} tokens in {result['seconds']:.1f}s "
                f"({result['tokens_per_second']:.0f} tok/s, stop {result['stop_reason']})")
            self._send(200, protocol.completion_response(state.model, result["text"], stop_reason=result["stop_reason"],
                                                         prompt_tokens=result["prompt_tokens"], completion_tokens=result["completion_tokens"]))

    return Handler


def run_completion(state: ServerState, request: protocol.ChatRequest) -> dict:
    """On the engine thread: one completion, with its progress published for /health while it runs."""
    with state.lock:
        state.activity = {"phase": "reading", "promptTokens": 0, "completionTokens": 0, "maxTokens": request.max_tokens,
                          "tokensPerSecond": 0.0, "readSeconds": 0.0, "warmingUp": state.completed == 0}
        state.activity_started = time.monotonic()
    try:
        result = state.engine.generate(request, on_progress=state.progress)
    finally:
        with state.lock:
            state.activity = None
    with state.lock:
        state.completed += 1
        state.last = {"promptTokens": result["prompt_tokens"], "completionTokens": result["completion_tokens"],
                      "tokensPerSecond": round(result["tokens_per_second"], 1),
                      "readTokensPerSecond": round(result.get("read_tokens_per_second", 0.0)),
                      "seconds": round(result["seconds"], 1), "finishedAt": time.time()}
    return result


def stop_and_exit(state: ServerState, reason: str, wait_seconds: float = 60.0) -> None:
    """Stop the generation in progress, wait until the engine thread is idle, then exit.

    Exiting while the GPU is mid-generation (CUDA graphs and speculative-decoding kernels in flight) left the process
    unable to finish exiting: it went on holding the port, 15 GB of VRAM and the GPU at 100%, and only killing its
    launcher released them. The engine polls `state.stopping` between steps and ends the generation at the next one,
    usually within a second.
    """
    state.stopping.set()
    log(f"stopping ({reason})")
    try:
        # The engine has one worker thread, so a no-op queued behind the current job runs once that job has ended.
        state.worker.submit(lambda: None).result(timeout=wait_seconds)
    except Exception:  # noqa: BLE001 - exit regardless; the client confirms the process ended
        log(f"the engine did not stop within {wait_seconds:.0f}s; exiting anyway")
    shutdown(reason)


def shutdown(reason: str) -> None:
    log(f"exiting ({reason})")
    time.sleep(0.2)  # let the reply that asked for it reach the client
    # Process exit is what returns the GPU: the driver reclaims the whole CUDA context, pinned RAM included.
    os._exit(0)


def watch_idle(state: ServerState) -> None:
    limit = state.args.idle_exit_seconds
    while True:
        time.sleep(15)
        health = state.health()
        if health["state"] == "ready" and not health["busy"] and health["idleSeconds"] >= limit:
            stop_and_exit(state, f"idle for {limit}s")


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="WanGP's language-model engine behind an OpenAI-compatible API.")
    parser.add_argument("--app", default=os.environ.get("WAN2GP_PATH", r"C:\pinokio\api\wan.git\app"), help="WanGP's app folder (holds wgp.py)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=7868)
    parser.add_argument("--engine", default="qwen4_35b_a3b", help="a local WanGP engine (qwen4_35b_a3b, qwen38_27b, inkling2_mini, ...) or 'wangp' to follow WanGP's settings")
    parser.add_argument("--quantization", default="", help="e.g. gguf_iq4_xs; empty uses WanGP's prompt_enhancer_quantization")
    parser.add_argument("--speculative", choices=("auto", "off", "wangp"), default="auto", help="speculative decoding: auto, off, or as WanGP is set")
    parser.add_argument("--thinking", choices=("on", "off"), default="off", help="thinking when a request does not set reasoning_effort")
    parser.add_argument("--thinking-budget", type=int, default=4096,
                        help="thinking tokens before the model is told to answer, when a request thinks without its own thinking_budget; 0 leaves WanGP's sizing")
    parser.add_argument("--repetition-penalty", choices=("off", "wangp"), default="off",
                        help="off for structured output; wangp applies WanGP's own (Deepy's) setting")
    parser.add_argument("--max-tokens", type=int, default=16384, help="ceiling on any request's max_tokens (sizes the KV cache)")
    parser.add_argument("--default-max-tokens", type=int, default=4096)
    parser.add_argument("--idle-exit-seconds", type=int, default=1200, help="exit after this long without a request, 0 never")
    return parser.parse_args(argv)


def main() -> int:
    args = parse_args()
    args.app = os.path.abspath(args.app)
    if not os.path.isfile(os.path.join(args.app, "wgp.py")):
        log(f"no wgp.py in {args.app}; pass --app with WanGP's app folder")
        return 2
    state = ServerState(args)
    try:
        # Bound before anything loads, so a second copy fails at once instead of after reading 20 GB.
        httpd = ThreadingHTTPServer((args.host, args.port), make_handler(state))
    except OSError as error:
        log(f"cannot listen on {args.host}:{args.port}: {error}")
        return 3
    # The engine thread runs WanGP's startup settings before it touches CUDA; nothing on this thread does.
    state.worker.submit(load_engine, state)
    if args.idle_exit_seconds > 0:
        threading.Thread(target=watch_idle, args=(state,), daemon=True).start()
    log(f"listening on http://{args.host}:{args.port} (pid {os.getpid()})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
