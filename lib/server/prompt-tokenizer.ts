import { readFile } from "node:fs/promises";
import path from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { config } from "@/lib/config";
import { logEvent } from "@/lib/telemetry";
import { registerPromptTokenizer, type PromptTokenCounter } from "@/lib/wangp/prompt-tokens";

/**
 * Loads the Qwen tokenizer that Krea 2, FLUX.2 Klein and Z-Image share, and
 * registers it so the server's prompt-length check counts tokens exactly
 * (SPEC-017). Server-only: it reads a file, and the library must never reach
 * a client bundle (an ESLint rule keeps it out of `components/`).
 */

export type LoadedPromptTokenizer = {
  count: PromptTokenCounter;
  path: string;
  vocab: number;
  ms: number;
};

/** "Hello World" in the Qwen BPE, as WanGP's own Python tokenizer encodes it. */
const QWEN_PROBE = { text: "Hello World", ids: [9707, 4337] } as const;

/** One load per path per process, kept across dev reloads. */
const globalRef = globalThis as unknown as {
  __storyforgePromptTokenizerLoads?: Map<string, Promise<LoadedPromptTokenizer | undefined>>;
};
const loads = (globalRef.__storyforgePromptTokenizerLoads ??= new Map());

/**
 * Build a counter from a `tokenizer.json`, with the `tokenizer_config.json`
 * beside it when there is one. Throws when the file cannot be read or is not
 * the Qwen tokenizer.
 */
export async function loadPromptTokenizer(file: string): Promise<LoadedPromptTokenizer> {
  const started = performance.now();
  const tokenizerJson: unknown = JSON.parse(await readFile(file, "utf8"));
  const tokenizerConfig: unknown = await readFile(path.join(path.dirname(file), "tokenizer_config.json"), "utf8")
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => ({}));
  const tokenizer = new Tokenizer(tokenizerJson as object, tokenizerConfig as object);
  const encode = (text: string) => tokenizer.encode(text, { add_special_tokens: false }).ids;
  const probe = encode(QWEN_PROBE.text);
  if (probe.length !== QWEN_PROBE.ids.length || probe.some((id, index) => id !== QWEN_PROBE.ids[index])) {
    throw new Error("not the Qwen tokenizer Krea 2, FLUX.2 Klein and Z-Image use");
  }
  return {
    count: (text) => encode(text).length,
    path: file,
    vocab: tokenizer.get_vocab(true).size,
    ms: Math.round(performance.now() - started),
  };
}

async function loadOnce(file: string): Promise<LoadedPromptTokenizer | undefined> {
  if (!file) {
    logEvent("prompt.tokenizer.unavailable", { reason: "PROMPT_TOKENIZER_PATH is not set" });
    return undefined;
  }
  try {
    const loaded = await loadPromptTokenizer(file);
    logEvent("prompt.tokenizer.loaded", { path: loaded.path, ms: loaded.ms, vocab: loaded.vocab });
    return loaded;
  } catch (err) {
    logEvent("prompt.tokenizer.unavailable", {
      path: file,
      reason: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/**
 * Register the configured tokenizer, loading it once per process. Never
 * throws: without it every check estimates from words, as before.
 */
export async function registerFromConfig(file: string = config.media.promptTokenizerPath): Promise<boolean> {
  const key = file.trim();
  let load = loads.get(key);
  if (!load) {
    load = loadOnce(key);
    loads.set(key, load);
  }
  const loaded = await load;
  if (loaded) registerPromptTokenizer("qwen", loaded.count);
  return Boolean(loaded);
}
