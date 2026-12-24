"""The OpenAI chat-completions contract of the WanGP LLM server: request validation and response shapes.

Standard library only, so it can be tested without WanGP, torch or a GPU.
"""
from __future__ import annotations

import base64
import binascii
import re
import time
import uuid
from dataclasses import dataclass
from typing import Any

MODEL_PREFIX = "wangp/"
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
JSON_MODE_INSTRUCTION = "Respond with one JSON object and nothing else."
# What a JSON request is told when its thinking budget runs out. WanGP's own words are "Output only the finished prompt
# now", which some replies take literally: a bare prompt where an object with several fields was asked for.
JSON_ANSWER_NOTICE = (
    "Your planning is complete. Use the decisions you have already made. Write the answer now: one complete JSON object, "
    "starting with { and ending with }, with every field the instructions ask for, and nothing before or after it."
)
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


MAX_IMAGES = 8
IMAGE_MIME_TYPES = frozenset({"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/bmp"})
MAX_THINKING_BUDGET = 32768


@dataclass(frozen=True)
class VisionInput:
    """The images of a request, in order, with the text that came before each one and the text after the last."""
    images: list[bytes]
    labels: list[str]
    trailing: str


@dataclass(frozen=True)
class ChatRequest:
    messages: list[dict[str, str]]
    max_tokens: int
    temperature: float | None
    top_p: float | None
    seed: int | None
    thinking: bool
    # Thinking tokens before the engine is told to write its answer; None leaves WanGP's own sizing.
    thinking_budget: int | None = None
    vision: VisionInput | None = None
    # Whether the reply has to be a JSON object.
    json_mode: bool = False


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


def _image_bytes(part: dict, index: int) -> bytes:
    """An inline (data URL) image. Remote URLs are refused: this server never fetches anything."""
    url = part.get("image_url")
    url = url.get("url") if isinstance(url, dict) else url
    if not isinstance(url, str) or not url.startswith("data:"):
        raise ProtocolError(400, "Images must be sent inline as data URLs.", param=f"messages[{index}].content")
    header, _, data = url.partition(",")
    mime = header[5:].split(";", 1)[0].strip().lower()
    if mime not in IMAGE_MIME_TYPES or ";base64" not in header.lower():
        raise ProtocolError(400, f"Unsupported image data URL ({mime or 'no type'}); send base64 PNG, JPEG or WebP.",
                            param=f"messages[{index}].content")
    try:
        return base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ProtocolError(400, "An image's base64 data is invalid.", param=f"messages[{index}].content") from error


def _parts_of(content: Any, index: int) -> list[tuple[str, Any]]:
    """The content as ("text", str) and ("image", bytes) parts, in order."""
    if isinstance(content, str):
        return [("text", content)]
    if content is None:
        return []
    if isinstance(content, list):
        parts: list[tuple[str, Any]] = []
        for part in content:
            kind = part.get("type") if isinstance(part, dict) else None
            if kind == "text" and isinstance(part.get("text"), str):
                parts.append(("text", part["text"]))
            elif kind == "image_url":
                parts.append(("image", _image_bytes(part, index)))
            else:
                raise ProtocolError(400, f"Unsupported content part {kind!r}.", param=f"messages[{index}].content")
        return parts
    raise ProtocolError(400, "Message content must be a string or a list of content parts.", param=f"messages[{index}].content")


def _vision_of(parts: list[tuple[str, Any]]) -> VisionInput:
    images: list[bytes] = []
    labels: list[str] = []
    pending: list[str] = []
    for kind, value in parts:
        if kind == "text":
            pending.append(value)
        else:
            images.append(value)
            labels.append("\n".join(pending))
            pending = []
    if len(images) > MAX_IMAGES:
        raise ProtocolError(400, f"At most {MAX_IMAGES} images per request.", param="messages")
    return VisionInput(images=images, labels=labels, trailing="\n".join(pending))


def normalize_messages(raw: Any, *, json_mode: bool = False) -> tuple[list[dict[str, str]], VisionInput | None]:
    """One leading system message (Qwen's chat template accepts no other), then the conversation in order.

    A request with images is a single question about them, the only shape WanGP's vision path answers: a system
    message and one user message. Its images come back separately, with the text around them.
    """
    if not isinstance(raw, list) or not raw:
        raise ProtocolError(400, "messages must be a non-empty list.", param="messages")
    system: list[str] = []
    conversation: list[dict[str, str]] = []
    vision: VisionInput | None = None
    for index, message in enumerate(raw):
        if not isinstance(message, dict):
            raise ProtocolError(400, "Each message must be an object.", param=f"messages[{index}]")
        role = message.get("role")
        parts = _parts_of(message.get("content"), index)
        text = "\n".join(value for kind, value in parts if kind == "text")
        has_images = any(kind == "image" for kind, _ in parts)
        if has_images and role != "user":
            raise ProtocolError(400, "Only a user message may carry images.", param=f"messages[{index}].content")
        if role in ("system", "developer"):
            if text:
                system.append(text)
        elif role in ("user", "assistant"):
            conversation.append({"role": role, "content": text})
            if has_images:
                vision = _vision_of(parts)
        else:
            raise ProtocolError(400, f"Unsupported message role {role!r}.", param=f"messages[{index}].role")
    if not any(message["role"] == "user" for message in conversation):
        raise ProtocolError(400, "messages must include a user message.", param="messages")
    if vision is not None and len(conversation) != 1:
        raise ProtocolError(400, "A request with images must be a single user message (after any system message): "
                                 "WanGP's vision path answers one question, without a conversation.", param="messages")
    if json_mode:
        system.append(JSON_MODE_INSTRUCTION)
    return ([{"role": "system", "content": "\n\n".join(system)}] if system else []) + conversation, vision


def _number(body: dict, key: str, *, low: float, high: float) -> float | None:
    value = body.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise ProtocolError(400, f"{key} must be a number from {low} to {high}.", param=key)
    return float(value)


def parse_chat_request(body: Any, *, default_max_tokens: int, max_tokens_cap: int, thinking_default: bool,
                       thinking_budget_default: int | None = None) -> ChatRequest:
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
    # Not an OpenAI field: a token budget for thinking, like LM Studio's Reasoning Budget. 0 turns thinking off.
    budget = body.get("thinking_budget")
    if budget is not None:
        if isinstance(budget, bool) or not isinstance(budget, int) or not 0 <= budget <= MAX_THINKING_BUDGET:
            raise ProtocolError(400, f"thinking_budget must be an integer from 0 to {MAX_THINKING_BUDGET}.", param="thinking_budget")
        thinking = budget > 0
    else:
        budget = thinking_budget_default
    messages, vision = normalize_messages(body.get("messages"), json_mode=json_mode)

    return ChatRequest(
        messages=messages,
        max_tokens=min(max_tokens, max_tokens_cap),
        temperature=_number(body, "temperature", low=0, high=2),
        top_p=_number(body, "top_p", low=0, high=1),
        seed=seed,
        thinking=thinking,
        thinking_budget=budget if thinking and budget else None,
        vision=vision,
        json_mode=json_mode,
    )


def json_answer_notice(original: str) -> str:
    """WanGP's end-of-thinking message asking for JSON, its markup kept. Unchanged if WanGP has reworded the markup."""
    return re.sub(r"(<wangp_runtime_update>\s*).*?(\s*</wangp_runtime_update>)",
                  lambda match: f"{match[1]}{JSON_ANSWER_NOTICE}{match[2]}", original, count=1, flags=re.DOTALL)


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
