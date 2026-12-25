"""A real HTTP server that speaks the parts of each local server's API Monaw uses.

Payloads follow the published Ollama, LM Studio and llama.cpp API documents.
"""

from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs


def text(content: str, **extra) -> dict:
    return {"choices": [{"index": 0, "delta": {"content": content, **extra}, "finish_reason": None}]}


def delta(**fields) -> dict:
    return {"choices": [{"index": 0, "delta": fields, "finish_reason": None}]}


def tool_delta(index: int, arguments: str = "", call_id: str = "", name: str = "") -> dict:
    function = {"arguments": arguments, **({"name": name} if name else {})}
    return delta(tool_calls=[{"index": index, **({"id": call_id, "type": "function"} if call_id else {}),
                              "function": function}])


def finish(reason: str = "stop") -> dict:
    return {"choices": [{"index": 0, "delta": {}, "finish_reason": reason}]}


USAGE = {"choices": [], "usage": {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}}


def answer(content: str = "Hello") -> list:
    return [text(content), finish(), USAGE]


class LocalServerFixture:
    """`replies` is a queue: SSE chunks, or (status, body) for an HTTP error."""

    def __init__(self, kind: str = "ollama", *, api_key: str = "") -> None:
        self.kind = kind
        self.api_key = api_key
        self.replies: list = []
        self.requests: list[dict] = []
        self.paths: list[str] = []
        self.authorization: list[str] = []
        self.headers: list[dict] = []
        self.disconnected = threading.Event()
        self.chunk_delay = 0.0
        self.loaded = True
        self.context = 32_768
        self.capabilities = ["completion", "tools"]
        self.models = ["qwen3:8b"]
        self.show_extra: dict = {}
        self.lm_models: list[dict] = []
        self.props: dict = {}
        # llama-server's multi-model mode: the models it has in memory, or None for one fixed model.
        self.in_memory: set[str] | None = None
        # How many more requests are refused because the server is still loading its model.
        self.loading = 0
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args) -> None:
                pass

            def _json(self, status: int, payload) -> None:
                body = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _record(self) -> bool:
                fixture.paths.append(self.path)
                fixture.authorization.append(self.headers.get("Authorization", ""))
                fixture.headers.append(dict(self.headers))
                # llama-server answers this one path without a key.
                public = fixture.kind == "llamacpp" and self.path == "/v1/models"
                if not public and fixture.api_key and self.headers.get("Authorization") != f"Bearer {fixture.api_key}":
                    self._json(401, {"error": {"message": f"bad key {self.headers.get('Authorization', '')}"}})
                    return False
                return True

            def do_GET(self) -> None:
                if self._record():
                    path, _, query = self.path.partition("?")
                    params = {key: values[0] for key, values in parse_qs(query).items()}
                    self._json(*fixture.read(path, params))

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if not self._record():
                    return
                if self.path == "/api/show" and fixture.kind == "ollama":
                    self._json(*fixture.show(body["model"]))
                elif self.path == "/v1/chat/completions":
                    fixture.requests.append(body)
                    self._chat(body)
                else:
                    self._json(404, {"error": "not found"})

            def _chat(self, body: dict) -> None:
                if not body.get("stream"):
                    fixture.loaded = True  # The one-token request that loads a model.
                    if fixture.in_memory is not None:
                        fixture.in_memory.add(body["model"])
                    self._json(200, {"choices": [{"message": {"content": "H"}, "finish_reason": "length"}]})
                    return
                reply = fixture.replies.pop(0) if fixture.replies else answer()
                if isinstance(reply, tuple):
                    self._json(*reply)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                try:
                    for chunk in reply:
                        payload = {"id": "c", "object": "chat.completion.chunk", "created": 1,
                                   "model": body["model"], **chunk}
                        self.wfile.write(b"data: " + json.dumps(payload).encode() + b"\n\n")
                        self.wfile.flush()
                        time.sleep(fixture.chunk_delay)
                    self.wfile.write(b"data: [DONE]\n\n")
                except OSError:
                    fixture.disconnected.set()

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.origin = f"http://127.0.0.1:{self._server.server_address[1]}"
        self.base_url = f"{self.origin}/v1"
        threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()

    def show(self, model: str) -> tuple[int, dict]:
        if model not in self.models:
            return 404, {"error": f"model '{model}' not found"}
        return 200, {"capabilities": self.capabilities, "model_info": {"qwen3.context_length": 40_960},
                     "parameters": "temperature 0.6", **self.show_extra}

    def read(self, path: str, params: dict | None = None) -> tuple[int, object]:
        params = params or {}
        if self.loading > 0:
            self.loading -= 1
            return 503, {"error": {"message": "Loading model", "type": "unavailable_error"}}
        if path == "/v1/models":
            return 200, {"object": "list", "data": [
                {"id": item, "object": "model", **({"owned_by": "llamacpp"} if self.kind == "llamacpp" else {})}
                for item in self.models
            ]}
        if self.kind == "ollama" and path == "/api/version":
            return 200, {"version": "0.12.0"}
        if self.kind == "ollama" and path == "/api/ps":
            return 200, {"models": [{"name": item, "model": item, "context_length": self.context}
                                    for item in self.models] if self.loaded else []}
        if self.kind == "lmstudio" and path == "/api/v1/models":
            return 200, {"models": self.lm_models}
        if self.kind == "llamacpp" and path == "/props" and self.in_memory is not None:
            if "model" not in params:
                return 200, {"role": "router", "default_generation_settings": {"n_ctx": 0}}
            if params["model"] not in self.models:
                return 400, {"error": {"message": f"model '{params['model']}' not found"}}
            if params["model"] not in self.in_memory and params.get("autoload") == "false":
                return 400, {"error": {"message": "model is not loaded"}}
            self.in_memory.add(params["model"])  # Asking about a model loads it.
        if self.kind == "llamacpp" and path == "/props":
            return 200, {"default_generation_settings": {"n_ctx": self.context}, **self.props}
        if self.kind == "lmstudio":
            return 200, {"error": f"Unexpected endpoint or method. (GET {path})"}
        return 404, {"error": "not found"}

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
