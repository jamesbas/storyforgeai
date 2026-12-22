import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@/lib/config";
import { countWords } from "@/lib/agents/media-prompt-spec";
import { fiboPromptText } from "@/lib/agents/fibo-prompt";
import { SHORT_ENCODER_WARN_WORDS, textEncoderFor } from "@/lib/wangp/image-capabilities";
import { loadPromptTokenizer } from "@/lib/server/prompt-tokenizer";

/**
 * SPEC-017 FR-7: how many stored keyframe prompts a 512-token encoder would
 * cut, counted exactly, against how many the word estimate flags. Read-only:
 * it reads every `project.json` under the data folder and writes nothing.
 *
 *   npm run prompts:token-audit [-- --tokenizer <tokenizer.json>]
 *
 * Grouped by the project's image pin. A pin whose encoder StoryForge counts
 * exactly (Krea 2, FLUX.2 Klein, Z-Image) is checked against its own window;
 * any other pin against Krea 2's 507 tokens, as if the prompts rendered there.
 */

type Prompt = { text: string; stamped: boolean };

type Group = {
  window: number;
  ownWindow: boolean;
  prompts: number;
  words: number;
  tokens: number;
  maxTokens: number;
  /** The most tokens in a prompt the word check passes: the margin the estimate leaves. */
  maxTokensWithinWords: number;
  overWords: number;
  overTokens: number;
  wordsOnly: number;
  tokensOnly: number;
  stamped: number;
  stampedOver: number;
  stampedTokensOnly: number;
};

const KREA_WINDOW = textEncoderFor("krea2").usableTokens ?? 507;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function storedPrompts(file: string): Promise<{ pin: string; prompts: Prompt[] } | undefined> {
  let record: {
    project?: { imageModel?: string };
    storyboard?: { scenes?: { prompts?: Record<string, unknown> }[] };
  };
  try {
    record = JSON.parse(await readFile(file, "utf8")) as typeof record;
  } catch {
    return undefined;
  }
  const prompts: Prompt[] = [];
  for (const scene of record.storyboard?.scenes ?? []) {
    const stored = scene.prompts ?? {};
    // A stamp means the prompt was written for a known window (3.44 and later).
    const stamped = typeof stored.imagePromptCeiling === "number" && stored.imagePromptCeiling <= SHORT_ENCODER_WARN_WORDS;
    for (const key of ["startFramePrompt", "endFramePrompt", "endFrameEditPrompt"]) {
      const text = stored[key];
      if (typeof text === "string" && text.trim()) prompts.push({ text: fiboPromptText(text), stamped });
    }
  }
  return { pin: record.project?.imageModel || config.wangp.imageModel || "(unpinned)", prompts };
}

async function main() {
  const file = argValue("--tokenizer") ?? config.media.promptTokenizerPath;
  if (!file) {
    throw new Error("Set PROMPT_TOKENIZER_PATH or pass --tokenizer <path to the Qwen tokenizer.json>.");
  }
  const tokenizer = await loadPromptTokenizer(file);
  const root = path.resolve(config.dataDir);
  const groups = new Map<string, Group>();
  let projects = 0;
  const started = performance.now();

  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = await storedPrompts(path.join(root, entry.name, "project.json"));
    if (!found?.prompts.length) continue;
    projects++;
    const encoder = textEncoderFor(found.pin);
    const ownWindow = encoder.tokenizer !== undefined && encoder.usableTokens !== undefined;
    const window = ownWindow ? encoder.usableTokens! : KREA_WINDOW;
    const group = groups.get(found.pin) ?? {
      window, ownWindow, prompts: 0, words: 0, tokens: 0, maxTokens: 0, maxTokensWithinWords: 0, overWords: 0, overTokens: 0,
      wordsOnly: 0, tokensOnly: 0, stamped: 0, stampedOver: 0, stampedTokensOnly: 0,
    };
    for (const prompt of found.prompts) {
      const words = countWords(prompt.text);
      const tokens = tokenizer.count(prompt.text);
      const byWords = words > SHORT_ENCODER_WARN_WORDS;
      const byTokens = tokens > window;
      group.prompts++;
      group.words += words;
      group.tokens += tokens;
      group.maxTokens = Math.max(group.maxTokens, tokens);
      if (!byWords) group.maxTokensWithinWords = Math.max(group.maxTokensWithinWords, tokens);
      if (byWords) group.overWords++;
      if (byTokens) group.overTokens++;
      if (byWords && !byTokens) group.wordsOnly++;
      if (byTokens && !byWords) group.tokensOnly++;
      if (prompt.stamped) {
        group.stamped++;
        if (byTokens) group.stampedOver++;
        if (byTokens && !byWords) group.stampedTokensOnly++;
      }
    }
    groups.set(found.pin, group);
  }

  const rows = [...groups.entries()].sort(([, a], [, b]) => b.prompts - a.prompts);
  const total = rows.reduce((sum, [, group]) => {
    for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += group[key];
    return sum;
  }, { prompts: 0, words: 0, tokens: 0, overWords: 0, overTokens: 0, wordsOnly: 0, tokensOnly: 0, stamped: 0, stampedOver: 0, stampedTokensOnly: 0 });

  const withinWords = Math.max(0, ...rows.map(([, group]) => group.maxTokensWithinWords));
  console.log(`Prompt token audit: ${projects} projects, ${total.prompts} stored keyframe prompts, ` +
    `${Math.round(performance.now() - started)} ms (tokenizer loaded in ${tokenizer.ms} ms).`);
  console.log(`Words flag past ${SHORT_ENCODER_WARN_WORDS}; tokens past the window. "Stamped" prompts were written for a 512-token window (3.44+).\n`);
  console.log("| Image pin | Window (tokens) | Prompts | Tokens/word | Max tokens | Max tokens within words | Over by words | Over by tokens | Words only | Tokens only | Stamped | Stamped over by tokens | Stamped tokens only |");
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const [pin, group] of rows) {
    console.log(`| \`${pin}\` | ${group.window}${group.ownWindow ? "" : " (as Krea 2)"} | ${group.prompts} | ` +
      `${(group.tokens / Math.max(1, group.words)).toFixed(2)} | ${group.maxTokens} | ${group.maxTokensWithinWords} | ` +
      `${group.overWords} | ${group.overTokens} | ` +
      `${group.wordsOnly} | ${group.tokensOnly} | ${group.stamped} | ${group.stampedOver} | ${group.stampedTokensOnly} |`);
  }
  console.log(`| **All** | | ${total.prompts} | ${(total.tokens / Math.max(1, total.words)).toFixed(2)} | | ${withinWords} | ${total.overWords} | ` +
    `${total.overTokens} | ${total.wordsOnly} | ${total.tokensOnly} | ${total.stamped} | ${total.stampedOver} | ${total.stampedTokensOnly} |`);
}

void main().catch((e) => {
  console.error("FAILED:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
