"""The OpenAI chat-completions contract of the WanGP LLM server: request validation and response shapes.

Standard library only, so it can be tested without WanGP, torch or a GPU.
"""
from __future__ import annotations

import time
import uuid
from dataclasses import dataclass
from typing import Any

MODEL_PREFIX = "wangp/"
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
JSON_MODE_INSTRUCTION = "Respond with one JSON object and nothing else."
# OpenAI's reasoning_effort: these turn thinking off, any other value turns it on.
THINKING_OFF_EFFORTS = frozenset({"none", "minimal"})
# The decoder's stop reasons that mean the answer was cut short rather than finished.
LENGTH_STOP_REASONS = frozenset({"max_tokens", "thought_budget_exhausted", "context_limit"})


class ProtocolError(Exception):
    def __init__(self, status: int, message: str, *, param: str | None = None, code: str = "invalid_request_error"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.param = param
        self.code = code


@dataclass(frozen=True)
class ChatRequest:
    messages: list[dict[str, str]]
    max_tokens: int
    temperature: float | None
    top_p: float | None
    seed: int | None
    thinking: bool


def model_id(engine: str) -> str:
    return f"{MODEL_PREFIX}{engine}"


def host_allowed(host_header: str | None, bind_host: str) -> bool:
    """Whether a request's Host header names this machine, which defeats DNS rebinding from a browser page."""
    if not host_header:
        return False
    host = host_header.strip().lower()
    if host.startswith("["):
        host = host[1:host.find("]")] if "]" in host else host[1:]
    elif host.count(":") == 1:
        host = host.split(":", 1)[0]
    return host in LOOPBACK_HOSTS or host == bind_host.strip().lower()


def _text_of(content: Any, index: int) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for part in content:
            kind = part.get("type") if isinstance(part, dict) else None
            if kind == "text" and isinstance(part.get("text"), str):
                parts.append(part["text"])
            elif kind in ("image_url", "input_image", "image"):
                raise ProtocolError(400, "The WanGP LLM server is text-only and does not accept images.", param=f"messages[{index}].content")
            else:
                raise ProtocolError(400, f"Unsupported content part {kind!r}.", param=f"messages[{index}].content")
        return "\n".join(parts)
    if content is None:
        return ""
    raise ProtocolError(400, "Message content must be a string or a list of text parts.", param=f"messages[{index}].content")


def normalize_messages(raw: Any, *, json_mode: bool = False) -> list[dict[str, str]]:
    """One leading system message (Qwen's chat template accepts no other), then the conversation in order."""
    if not isinstance(raw, list) or not raw:
        raise ProtocolError(400, "messages must be a non-empty list.", param="messages")
    system: list[str] = []
    conversation: list[dict[str, str]] = []
    for index, message in enumerate(raw):
        if not isinstance(message, dict):
            raise ProtocolError(400, "Each message must be an object.", param=f"messages[{index}]")
        role = message.get("role")
        text = _text_of(message.get("content"), index)
        if role in ("system", "developer"):
            if text:
                system.append(text)
        elif role in ("user", "assistant"):
            conversation.append({"role": role, "content": text})
        else:
            raise ProtocolError(400, f"Unsupported message role {role!r}.", param=f"messages[{index}].role")
    if not any(message["role"] == "user" for message in conversation):
        raise ProtocolError(400, "messages must include a user message.", param="messages")
    if json_mode:
        system.append(JSON_MODE_INSTRUCTION)
    return ([{"role": "system", "content": "\n\n".join(system)}] if system else []) + conversation


def _number(body: dict, key: str, *, low: float, high: float) -> float | None:
    value = body.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise ProtocolError(400, f"{key} must be a number from {low} to {high}.", param=key)
    return float(value)


def parse_chat_request(body: Any, *, default_max_tokens: int, max_tokens_cap: int, thinking_default: bool) -> ChatRequest:
    if not isinstance(body, dict):
        raise ProtocolError(400, "The request body must be a JSON object.")
    if body.get("stream"):
        raise ProtocolError(400, "Streaming is not supported by the WanGP LLM server.", param="stream")
    if body.get("n") not in (None, 1):
        raise ProtocolError(400, "Only one choice (n=1) is supported.", param="n")
    if body.get("tools") or body.get("functions"):
        raise ProtocolError(400, "Tool calls are not supported by the WanGP LLM server.", param="tools")

    json_mode = False
    response_format = body.get("response_format")
    if response_format is not None:
        kind = response_format.get("type") if isinstance(response_format, dict) else None
        if kind == "json_object":
            json_mode = True
        elif kind != "text":
            # Worded so OpenAI clients that step down a format ladder recognise a format refusal.
            raise ProtocolError(400, f"response_format {kind} is not supported: the WanGP engine cannot constrain decoding to a schema. "
                                     "Use json_object or text.", param="response_format")

    raw_max = body.get("max_completion_tokens", body.get("max_tokens"))
    if raw_max is None:
        max_tokens = default_max_tokens
    elif isinstance(raw_max, bool) or not isinstance(raw_max, int) or raw_max < 1:
        raise ProtocolError(400, "max_tokens must be a positive integer.", param="max_tokens")
    else:
        max_tokens = raw_max
    seed = body.get("seed")
    if seed is not None and (isinstance(seed, bool) or not isinstance(seed, int)):
        raise ProtocolError(400, "seed must be an integer.", param="seed")
    effort = body.get("reasoning_effort")
    thinking = thinking_default if effort is None else str(effort).strip().lower() not in THINKING_OFF_EFFORTS

    return ChatRequest(
        messages=normalize_messages(body.get("messages"), json_mode=json_mode),
        max_tokens=min(max_tokens, max_tokens_cap),
        temperature=_number(body, "temperature", low=0, high=2),
        top_p=_number(body, "top_p", low=0, high=1),
        seed=seed,
        thinking=thinking,
    )


def finish_reason(stop_reason: str | None) -> str:
    return "length" if stop_reason in LENGTH_STOP_REASONS else "stop"


def completion_response(model: str, text: str, *, stop_reason: str | None, prompt_tokens: int, completion_tokens: int) -> dict:
    return {
        "id": f"chatcmpl-{uuid.uuid4().hex}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": finish_reason(stop_reason)}],
        "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens, "total_tokens": prompt_tokens + completion_tokens},
    }


def models_response(model: str, ready: bool) -> dict:
    # "state" and "type" follow LM Studio's model listing, which StoryForgeAI already reads.
    return {"object": "list", "data": [{"id": model, "object": "model", "owned_by": "wangp", "type": "llm", "state": "loaded" if ready else "not-loaded"}]}


def error_response(message: str, *, code: str = "invalid_request_error", param: str | None = None) -> dict:
    return {"error": {"message": message, "type": code, "param": param, "code": code}}
