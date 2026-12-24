"""WanGP's language-model engine, loaded the way wgp.py loads its prompt enhancer (ensure_prompt_enhancer_loaded).

This reaches into WanGP's internal modules rather than a published API, so a WanGP update can rename something it uses.
Loading then fails with the Python error, which the server reports on /health instead of crashing.
"""
from __future__ import annotations

import io
import json
import os
import sys
import time
from typing import Any, Callable

from protocol import ChatRequest, json_answer_notice


def prepare(app_dir: str) -> None:
    """Run before anything initialises CUDA: WanGP's VRAM allocator and CUDA stack reserve, as wgp.py's first import does."""
    os.chdir(app_dir)
    if app_dir not in sys.path:
        sys.path.insert(0, app_dir)
    from shared.cuda_memory import apply_startup_settings

    # Only the program name: this server's own flags mean nothing to WanGP's parser.
    apply_startup_settings(sys.argv[:1], "wgp_config.json")


def read_wgp_config(app_dir: str) -> dict[str, Any]:
    path = os.path.join(app_dir, "wgp_config.json")
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as handle:
        loaded = json.load(handle)
    return loaded if isinstance(loaded, dict) else {}


def resolve_engine(requested: str, wgp_config: dict[str, Any]) -> tuple[str, int]:
    """The local engine name and its enhancer id. "wangp" follows the engine chosen in WanGP's own settings."""
    from shared.remote_llm.config import LOCAL_ENGINE_TO_ENHANCER_ID, PRIME_ENHANCER_IDS, is_remote_engine, resolve_role_engine

    engine = resolve_role_engine(wgp_config, "prompt_enhancer") if requested == "wangp" else requested
    if is_remote_engine(engine):
        raise ValueError(f"WanGP is set to the remote engine {engine!r}; choose a local engine with --engine.")
    enhancer_id = LOCAL_ENGINE_TO_ENHANCER_ID.get(engine)
    if enhancer_id not in PRIME_ENHANCER_IDS:
        choices = ", ".join(name for name, number in LOCAL_ENGINE_TO_ENHANCER_ID.items() if number in PRIME_ENHANCER_IDS)
        raise ValueError(f"Unknown WanGP engine {engine!r}. Local engines: {choices}.")
    return engine, enhancer_id


class Engine:
    def __init__(self, app_dir: str, requested_engine: str, quantization: str, speculative: str, repetition_penalty: str = "off"):
        self.app_dir = app_dir
        self.requested_engine = requested_engine
        self.quantization = quantization
        self.speculative = speculative
        self.repetition_penalty = repetition_penalty
        self.engine_name = requested_engine
        self.llm = None
        self.tokenizer = None
        self.runtime = None
        self._offload = None
        self._thinking_budget: int | None = None
        self._answer_notice: str | None = None
        self._rebuild_after_vision = False
        # Set by the server: polled between generation steps, so a shutdown ends a generation cleanly.
        self.stop_requested: Callable[[], bool] | None = None

    def load(self) -> float:
        started = time.perf_counter()
        from mmgp import offload
        from shared.deepy.config import DEEPY_KV_CACHE_QUANTIZATION_DEFAULT, DEEPY_KV_CACHE_QUANTIZATION_KEY
        from shared.prompt_enhancer import load_prompt_enhancer_runtime
        from shared.prompt_enhancer.config import (
            PROMPT_ENHANCER_SPECULATIVE_DECODING_DEFAULT,
            PROMPT_ENHANCER_SPECULATIVE_DECODING_KEY,
            normalize_prompt_enhancer_speculative_decoding,
        )
        from shared.utils import files_locator as fl
        from shared.utils.download import process_files_def_if_needed

        wgp_config = read_wgp_config(self.app_dir)
        fl.set_checkpoints_paths(wgp_config.get("checkpoints_paths") or fl.default_checkpoints_paths)
        self.engine_name, enhancer_id = resolve_engine(self.requested_engine, wgp_config)
        quantization = self.quantization or wgp_config.get("prompt_enhancer_quantization", "quanto_int8")
        if self.speculative == "off":
            speculative = 0
        elif self.speculative == "auto":
            speculative = {"method": "auto", "tokens": None}
        else:
            speculative = wgp_config.get(PROMPT_ENHANCER_SPECULATIVE_DECODING_KEY, PROMPT_ENHANCER_SPECULATIVE_DECODING_DEFAULT)

        runtime = load_prompt_enhancer_runtime(
            lambda **download_def: process_files_def_if_needed(download_def),
            enhancer_id,
            qwen_backend=quantization,
            speculative_decoding=normalize_prompt_enhancer_speculative_decoding(speculative),
            deepy_kv_cache_quantization=wgp_config.get(DEEPY_KV_CACHE_QUANTIZATION_KEY, DEEPY_KV_CACHE_QUANTIZATION_DEFAULT),
        )
        llm = runtime.pipe_models["llm_model"]
        kwargs: dict[str, Any] = {"budgets": dict(runtime.budgets), "coTenantsMap": dict(runtime.co_tenants)}
        # wgp.init_pipe's defaults for profile 0, which an LLM on MMGP's engine always runs with.
        for name, default in {"transformer": 100, "text_encoder": 100, "text_encoder_2": 100, "*": 3000}.items():
            kwargs["budgets"].setdefault(name, default)
        kwargs.update(preloadExperts=False, perc_reserved_mem_max=wgp_config.get("perc_reserved_mem_max", 0) / 100,
                      extraModelsToQuantize=None, minimumBudget=0, pinnedMemory=False)
        if getattr(llm, "_lm_engine_mmgp", False):
            cpu_compute = wgp_config.get("llm_cpu_compute", "auto")
            kwargs.update(cudaGraphs=["llm_model"] if getattr(llm, "_lm_engine_mmgp_graphs", False) else False, autoPreload=True, smartPinning=0,
                          cpuCompute=["llm_model"] if cpu_compute != "off" else False, cpuComputeForce=cpu_compute == "on")
        self._offload = offload.profile(dict(runtime.pipe_models), profile_no=0, residencyClass=1, **kwargs)
        if self.repetition_penalty == "off":
            # WanGP penalises every token already seen (1.05, when Deepy's repetition penalty is on), prompt included. JSON
            # repeats the same quote, key and brace tokens hundreds of times, and under the penalty the model starts writing
            # keys without their quotes partway through a card. Read per request, so this leaves WanGP's own setting alone.
            llm._prompt_enhancer_repetition_penalty = 1.0
        self.llm, self.tokenizer = llm, runtime.llm_tokenizer
        self.runtime = runtime
        self._install_thinking_budget()
        return time.perf_counter() - started

    def _install_thinking_budget(self) -> None:
        """Let a request set its own thinking budget.

        WanGP sizes the thinking budget itself (_prompt_thinking_budget): at least the whole answer's max_tokens, so a
        16K-token answer may think for 16K tokens before writing. When the budget runs out it tells the model planning is
        over and to write the answer, much as LM Studio's Reasoning Budget Message does. The module function is looked up
        by name at each call, so wrapping it applies a request's budget and leaves WanGP's sizing for every other caller.
        """
        from shared.prompt_enhancer import qwen35_text

        original = getattr(qwen35_text._prompt_thinking_budget, "__wrapped__", qwen35_text._prompt_thinking_budget)
        engine = self

        def thinking_budget(model, prompt_len: int, max_new_tokens: int) -> tuple[int, int]:
            budget = engine._thinking_budget
            if not budget:
                return original(model, prompt_len, max_new_tokens)
            margin = max(0, model._prompt_enhancer_thinking_extra_tokens - model._prompt_enhancer_thinking_max_tokens)
            return budget, max_new_tokens + budget + margin

        thinking_budget.__wrapped__ = original
        qwen35_text._prompt_thinking_budget = thinking_budget

    def _use_answer_notice(self, json_mode: bool) -> None:
        """Choose what the model is told when its thinking budget runs out: WanGP's words, or a request for JSON.

        generate_prompt reads the message from its module at each use, and this engine answers one request at a time.
        """
        from shared.prompt_enhancer import qwen35_prompt_decode

        if self._answer_notice is None:
            self._answer_notice = getattr(qwen35_prompt_decode, "THOUGHT_BUDGET_UPDATE", None)
        if self._answer_notice is not None:
            qwen35_prompt_decode.THOUGHT_BUDGET_UPDATE = json_answer_notice(self._answer_notice) if json_mode else self._answer_notice

    def _prompt_tokens(self, messages: list[dict[str, str]]) -> int:
        try:
            return len(self.tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True))
        except Exception:
            return 0

    def generate(self, request: ChatRequest, on_progress: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
        """One completion. `on_progress` hears where it is, about three times a second, for a live tokens-per-second display."""
        if self.llm is None:
            raise RuntimeError("The WanGP engine is not loaded.")
        if request.vision is not None:
            return self._generate_vision(request, on_progress)
        if self._rebuild_after_vision:
            # An image request ran without speculative decoding, and the engine it used has no draft context cache.
            # Dropped here, so WanGP builds a fresh one with speculation (a few seconds while it captures CUDA graphs).
            from shared.prompt_enhancer import qwen35_text

            qwen35_text._unload_prompt_enhancer_text_runtime(self.llm)
            self._rebuild_after_vision = False
        prompt_tokens = self._prompt_tokens(request.messages)
        final: dict[str, Any] = {}

        def report(event: dict[str, Any]) -> None:
            if on_progress is None:
                return
            tokens = int(event.get("token_count") or 0)
            # The engine reads the whole prompt in one step, so until the first token arrives it is still reading.
            on_progress({"phase": "writing" if tokens else "reading", "promptTokens": prompt_tokens, "completionTokens": tokens,
                         "maxTokens": request.max_tokens, "tokensPerSecond": float(event.get("tokens_per_second") or 0.0),
                         "readSeconds": float(event.get("prefill_seconds") or 0.0)})

        def on_stream(**event):
            if event.get("is_final"):
                final.update(event)
            report(event)

        report({})
        started = time.perf_counter()
        self._thinking_budget = request.thinking_budget if request.thinking else None
        self._use_answer_notice(request.json_mode)
        try:
            outputs = self.llm.generate_messages(
                [request.messages],
                request.max_tokens,
                do_sample=request.temperature is None or request.temperature > 0,
                temperature=request.temperature,
                top_p=request.top_p,
                seed=request.seed,
                thinking_enabled=request.thinking,
                stop_requested=self.stop_requested,
                stream_callback=on_stream,
            )
        finally:
            self._thinking_budget = None
        read_seconds = float(final.get("prefill_seconds") or 0.0)
        return {
            "text": outputs[0] if outputs else "",
            "stop_reason": final.get("stop_reason"),
            "prompt_tokens": prompt_tokens,
            "completion_tokens": int(final.get("token_count") or 0),
            "tokens_per_second": float(final.get("tokens_per_second") or 0.0),
            "read_tokens_per_second": prompt_tokens / read_seconds if read_seconds else 0.0,
            "seconds": time.perf_counter() - started,
        }

    def _generate_vision(self, request: ChatRequest, on_progress: Callable[[dict[str, Any]], None] | None) -> dict[str, Any]:
        """A question about images, through WanGP's vision path (the one Deepy's visual inspector and the prompt enhancer use).

        That path answers a single turn: the system message as its instructions, then the user's text and images in the order
        sent. It always decodes greedily with thinking off, so temperature, seed and thinking do not apply to it.
        """
        from PIL import Image

        from shared.prompt_enhancer.images import VISION_MAX_PIXELS, ImageContext

        vision_input = request.vision
        images = []
        for data in vision_input.images:
            try:
                with Image.open(io.BytesIO(data)) as opened:
                    images.append(opened.convert("RGB"))
            except Exception as error:  # noqa: BLE001
                raise ValueError(f"An image could not be read: {error}") from error
        system = next((m["content"] for m in request.messages if m["role"] == "system"), "")
        # Text after the last image reaches the model through {{request}}, which WanGP substitutes into the instructions.
        instructions = "\n\n".join(part for part in (system, "{{request}}" if vision_input.trailing.strip() else "") if part)
        vision = {"instructions": instructions or "Answer the user's request about the images.",
                  "request": vision_input.trailing, "max_tokens": request.max_tokens, "max_pixels": VISION_MAX_PIXELS}
        prompt_tokens = self._prompt_tokens(request.messages)
        if on_progress:
            on_progress({"phase": "reading", "promptTokens": prompt_tokens, "completionTokens": 0, "maxTokens": request.max_tokens,
                         "tokensPerSecond": 0.0, "readSeconds": 0.0})
        started = time.perf_counter()
        # WanGP's speculative draft (DFlash2) cannot take an image prompt: its context cache is bfloat16 and the embedded
        # prompt arrives as float32, so the first pass fails in index_copy_. The flag is read at each pass, so image
        # requests run without speculation and text requests keep it.
        speculative = getattr(self.llm, "_prompt_enhancer_speculative_decoding", None)
        if speculative:
            self.llm._prompt_enhancer_speculative_decoding = False
            self._rebuild_after_vision = True
        try:
            outputs = self.runtime.image_caption_model.generate_image_captions(
                images, image_contexts=[ImageContext(images, list(vision_input.labels))], offload_manager=self._offload,
                stop_requested=self.stop_requested, vision=vision)
        finally:
            if speculative:
                self.llm._prompt_enhancer_speculative_decoding = speculative
        seconds = time.perf_counter() - started
        text = outputs[0] if outputs else ""
        try:
            completion_tokens = len(self.tokenizer.encode(text))
        except Exception:
            completion_tokens = 0
        return {
            "text": text,
            # The vision path does not report why it stopped; an answer that filled its budget was cut short.
            "stop_reason": "max_tokens" if completion_tokens >= request.max_tokens else "stop_token",
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            # Includes reading the images, which the vision path does not time apart.
            "tokens_per_second": completion_tokens / seconds if seconds else 0.0,
            "read_tokens_per_second": 0.0,
            "seconds": seconds,
        }