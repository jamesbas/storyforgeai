import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { promptTokens, registerPromptTokenizer, resetPromptTokenizers } from "@/lib/wangp/prompt-tokens";
import { textEncoderFor } from "@/lib/wangp/image-capabilities";
import { loadPromptTokenizer, registerFromConfig, type LoadedPromptTokenizer } from "@/lib/server/prompt-tokenizer";
import { loadPrompts } from "@/scripts/image-ab/harness";

/**
 * SPEC-017 E1: exact token counts for the 512-token encoders, registered by
 * the server. The real-tokenizer cases run only where the file exists.
 */

const TOKENIZER = process.env.PROMPT_TOKENIZER_PATH || "D:\\ckpts\\Qwen3-VL-4B-Instruct\\tokenizer.json";
const DUCK = "On the floorboards in the immediate foreground, centred in the frame, a large bright yellow rubber duck sits alone, glossy and unmistakable.";

afterEach(() => {
  resetPromptTokenizers();
  vi.restoreAllMocks();
});

describe("the prompt-token registry", () => {
  it("counts nothing until a tokenizer is registered, and only for encoders that name one", () => {
    expect(promptTokens("a duck", textEncoderFor("krea2_turbo_edit"))).toBeUndefined();
    registerPromptTokenizer("qwen", (text) => text.length);
    expect(promptTokens("a duck", textEncoderFor("krea2_turbo_edit"))).toBe(6);
    expect(promptTokens("a duck", textEncoderFor("flux_krea", "flux"))).toBeUndefined();
    expect(promptTokens("a duck", textEncoderFor("flux2_dev"))).toBeUndefined();
    resetPromptTokenizers("qwen");
    expect(promptTokens("a duck", textEncoderFor("z_image"))).toBeUndefined();
  });

  it("falls back to no count when the counter fails", () => {
    registerPromptTokenizer("qwen", () => {
      throw new Error("bad input");
    });
    expect(promptTokens("a duck", textEncoderFor("z_image"))).toBeUndefined();
  });
});

describe("the tokenizer loader", () => {
  const events = () => vi.spyOn(console, "log").mockImplementation(() => {});
  const logged = (spy: ReturnType<typeof events>, event: string) =>
    spy.mock.calls.filter(([line]) => String(line).includes(`"event":"${event}"`)).length;

  it("logs a missing file once and registers nothing", async () => {
    const spy = events();
    const missing = path.join(os.tmpdir(), `sf-no-tokenizer-${Date.now()}`, "tokenizer.json");
    expect(await registerFromConfig(missing)).toBe(false);
    expect(await registerFromConfig(missing)).toBe(false);
    expect(logged(spy, "prompt.tokenizer.unavailable")).toBe(1);
    expect(promptTokens("a duck", textEncoderFor("krea2_turbo_edit"))).toBeUndefined();
  });

  it("treats a corrupt file the same way", async () => {
    const spy = events();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sf-tokenizer-"));
    const corrupt = path.join(dir, "tokenizer.json");
    await fs.writeFile(corrupt, "{ not json");
    expect(await registerFromConfig(corrupt)).toBe(false);
    expect(logged(spy, "prompt.tokenizer.unavailable")).toBe(1);
    expect(promptTokens("a duck", textEncoderFor("z_image"))).toBeUndefined();
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe.skipIf(!existsSync(TOKENIZER))("the Qwen tokenizer (real file)", () => {
  let tokenizer: LoadedPromptTokenizer;
  const prompts = loadPrompts();
  const duckAt = (text: string) => {
    const at = text.indexOf(DUCK);
    return { start: tokenizer.count(text.slice(0, at).trimEnd()), end: tokenizer.count(text.slice(0, at + DUCK.length)) };
  };

  beforeAll(async () => {
    tokenizer = await loadPromptTokenizer(TOKENIZER);
  });

  it("encodes as WanGP's Python tokenizer does", () => {
    expect(tokenizer.vocab).toBe(151_669);
    expect(tokenizer.count("Hello World")).toBe(2);
  });

  it("finds the long-prompt duck where report §4.3 measured it", () => {
    expect(duckAt(prompts.longDuckLast).start).toBeGreaterThanOrEqual(675);
    expect(duckAt(prompts.longDuckLast).start).toBeLessThanOrEqual(681);
    expect(duckAt(prompts.longDuckFirst).start).toBeGreaterThanOrEqual(22);
    expect(duckAt(prompts.longDuckFirst).start).toBeLessThanOrEqual(28);
  });

  it("puts the token-boundary duck inside the window in one fixture and past it in the other", () => {
    expect(duckAt(prompts.duckEnds495).end).toBeLessThanOrEqual(495);
    expect(duckAt(prompts.duckStarts515).start).toBeGreaterThanOrEqual(515);
    expect(tokenizer.count(prompts.duckStarts515)).toBe(tokenizer.count(prompts.duckEnds495));
    const words = (text: string) => text.split(/\s+/).sort().join(" ");
    expect(words(prompts.duckStarts515)).toBe(words(prompts.duckEnds495));
  });

  it("counts a 700-word prompt in a few milliseconds", () => {
    const words = `${prompts.longDuckLast} ${prompts.longDuckFirst}`.split(/\s+/).slice(0, 700).join(" ");
    const started = performance.now();
    for (let i = 0; i < 20; i++) tokenizer.count(words);
    const each = (performance.now() - started) / 20;
    console.info(`700 words: ${tokenizer.count(words)} tokens, ${each.toFixed(2)} ms`);
    expect(each).toBeLessThan(50);
  });

  it("is registered by the loader and counted for the encoders that share it", async () => {
    expect(await registerFromConfig(TOKENIZER)).toBe(true);
    const count = tokenizer.count(prompts.appendixA);
    for (const model of ["krea2_turbo_edit", "flux2_klein_9b", "z_image"]) {
      expect(promptTokens(prompts.appendixA, textEncoderFor(model))).toBe(count);
    }
  });
});
