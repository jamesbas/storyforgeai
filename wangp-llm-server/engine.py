"""WanGP's language-model engine, loaded the way wgp.py loads its prompt enhancer (ensure_prompt_enhancer_loaded).

This reaches into WanGP's internal modules rather than a published API, so a WanGP update can rename something it uses.
Loading then fails with the Python error, which the server reports on /health instead of crashing.
"""
from __future__ import annotations

import json
import os
import sys
import time
from typing import Any, Callable

from protocol import ChatRequest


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
        self._offload = None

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
        return time.perf_counter() - started

    def _prompt_tokens(self, messages: list[dict[str, str]]) -> int:
        try:
            return len(self.tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True))
        except Exception:
            return 0

    def generate(self, request: ChatRequest, on_progress: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
        """One completion. `on_progress` hears where it is, about three times a second, for a live tokens-per-second display."""
        if self.llm is None:
            raise RuntimeError("The WanGP engine is not loaded.")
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
        outputs = self.llm.generate_messages(
            [request.messages],
            request.max_tokens,
            do_sample=request.temperature is None or request.temperature > 0,
            temperature=request.temperature,
            top_p=request.top_p,
            seed=request.seed,
            thinking_enabled=request.thinking,
            stream_callback=on_stream,
        )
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
