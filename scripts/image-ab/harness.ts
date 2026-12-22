import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { countWords } from "@/lib/agents/media-prompt-spec";
import { applyProfileSettings, type AppliedProfile } from "@/lib/wangp/accelerator-profile";
import {
  AB_TEST_NAMES,
  AB_TESTS,
  expandTest,
  MISSING_CARRIED_FRAME,
  MISSING_CHARACTER_PHOTO,
  MISSING_PROMPT_FILE,
  type AbPrompts,
  type AbRun,
  type AbTestName,
} from "./tests";

/**
 * The parts of the image A/B harness that touch no GPU (SPEC-014 T1): reading
 * the fixtures, the command line, the recent-render guard, resolving one run's
 * output into another's references, and the JSONL row. `scripts/image-ab.ts`
 * does the submitting.
 */

/** A render this recent may still be part of a running generation (report §12 rule 7). */
export const RECENT_RENDER_WINDOW_MS = 3 * 60 * 1000;

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

export function loadPrompts(dir = FIXTURES): AbPrompts {
  const read = (name: string) => readFileSync(path.join(dir, name), "utf8").trim();
  return {
    appendixA: read("appendix-a.txt"),
    longDuckLast: read("long-duck.txt"),
    longDuckFirst: read("long-duck-first.txt"),
    duckEnds495: read("duck-ends-495.txt"),
    duckStarts515: read("duck-starts-515.txt"),
  };
}

export type AbArgs = {
  test?: string;
  models?: string[];
  seeds?: number[];
  force: boolean;
  dryRun: boolean;
  help: boolean;
  out?: string;
  carried?: string;
  photo?: string;
  promptFile?: string;
  /** `--legend`: add each reference/handoff arm again with the reference legend (SPEC-015). */
  legend: boolean;
  subject?: string;
};

/** The tests whose arms send a frame and a photo, and so can carry a legend. */
const LEGEND_TESTS: readonly string[] = ["reference", "handoff"];

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);

/** `--flag value` and `--flag=value` alike; lists are comma-separated. */
export function parseArgs(argv: readonly string[]): AbArgs {
  const args: AbArgs = { force: false, dryRun: false, help: false, legend: false };
  const valued = new Set(["model", "seed", "out", "carried", "photo", "prompt-file", "subject"]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "-h") {
      args.help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      if (args.test === undefined) args.test = token;
      else throw new Error(`Unexpected argument "${token}"; run one test at a time.`);
      continue;
    }
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    if (name === "help" || name === "h") args.help = true;
    else if (name === "force") args.force = true;
    else if (name === "dry-run") args.dryRun = true;
    else if (name === "legend") args.legend = true;
    else if (valued.has(name)) {
      const value = inline ?? argv[++index];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value.`);
      if (name === "model") args.models = [...(args.models ?? []), ...list(value)];
      else if (name === "seed") {
        const seeds = list(value).map(Number);
        if (!seeds.length || seeds.some((seed) => !Number.isSafeInteger(seed) || seed < 0)) {
          throw new Error(`--seed takes whole numbers, comma-separated; got "${value}".`);
        }
        args.seeds = [...(args.seeds ?? []), ...seeds];
      } else if (name === "out") args.out = value;
      else if (name === "carried") args.carried = value;
      else if (name === "prompt-file") args.promptFile = value;
      else if (name === "subject") args.subject = value;
      else args.photo = value;
    } else {
      throw new Error(`Unknown option --${name}. Run with --help.`);
    }
  }
  if (args.subject !== undefined && !args.legend) throw new Error("--subject only applies with --legend.");
  if (args.legend && args.test !== undefined && !LEGEND_TESTS.includes(args.test)) {
    throw new Error(`--legend applies to the ${LEGEND_TESTS.join(" and ")} tests only.`);
  }
  return args;
}

export function isTestName(value: string | undefined): value is AbTestName {
  return (AB_TEST_NAMES as readonly string[]).includes(value ?? "");
}

export function helpText(prompts: AbPrompts): string {
  const tests = AB_TEST_NAMES.map((name) => {
    const runs = expandTest(name, prompts).length;
    return `  ${name.padEnd(15)} ${String(runs).padStart(2)} runs  ${AB_TESTS[name].description}`;
  });
  return [
    "Side-by-side image A/B tests on WanGP (SPEC-014 T1). Renders on the GPU.",
    "",
    "Usage: npm run image:ab -- <test> [--model a,b] [--seed n,m] [--out file.jsonl]",
    "                          [--carried frame.png --photo person.png] [--prompt-file prompt.txt]",
    "                          [--legend [--subject name]] [--dry-run] [--force]",
    "",
    "Tests:",
    ...tests,
    "",
    "Options:",
    "  --model    only these models' runs (and any run one of them takes its reference from)",
    "  --seed     replace the test's seeds",
    "  --out      append results here instead of <STORYFORGE_DATA_DIR>/image-ab/results.jsonl",
    "  --carried  reference/handoff: the frame to edit",
    "  --photo    reference/handoff: the character photo",
    "  --prompt-file  reference: replaces Appendix A; handoff: the stored edit prompt (required)",
    "  --legend   reference/handoff: each arm again with the reference legend appended (SPEC-015)",
    "  --subject  with --legend: who the photo shows; named only if the prompt uses the name",
    "  --dry-run  print the runs and their settings; submit nothing",
    "  --force    start even though WANGP_OUTPUT_DIR changed in the last 3 minutes",
    "",
    "Settings are built by hand, so StoryForge's step, negative-routing and prompt",
    "rules do not apply: only the variable under test changes between arms.",
  ].join("\n");
}

/** Entries of the output folder modified within the window, newest first. */
export function recentOutputs(dir: string, now = Date.now(), windowMs = RECENT_RENDER_WINDOW_MS): string[] {
  return readdirSync(dir)
    .map((name) => ({ name, modified: statSync(path.join(dir, name)).mtimeMs }))
    .filter(({ modified }) => now - modified < windowMs)
    .sort((a, b) => b.modified - a.modified)
    .map(({ name }) => name);
}

/**
 * Whether to start: never on top of a render that may still be running. The
 * folder is WanGP's own output folder, so a StoryForge batch, a WanGP UI job
 * and an earlier harness run all show up in it.
 */
export function renderGuard(options: {
  outputDir: string | undefined;
  force: boolean;
  now?: number;
}): { ok: true; warning?: string } | { ok: false; reason: string } {
  if (options.force) return { ok: true, warning: "--force: the recent-render check was skipped." };
  if (!options.outputDir) {
    return { ok: false, reason: "WANGP_OUTPUT_DIR is not set, so a running render cannot be ruled out. Set it, or pass --force." };
  }
  let recent: string[];
  try {
    recent = recentOutputs(options.outputDir, options.now);
  } catch (error) {
    return {
      ok: false,
      reason: `Cannot read WANGP_OUTPUT_DIR (${options.outputDir}): ${error instanceof Error ? error.message : error}. Pass --force to skip the check.`,
    };
  }
  if (!recent.length) return { ok: true };
  return {
    ok: false,
    reason: `${recent.length} output(s) changed in the last 3 minutes (newest: ${recent[0]}). ` +
      "A generation may be running; wait for the folder to go quiet, or pass --force.",
  };
}

/** Runs that still carry a placeholder for an input the command line did not give. */
export function missingInputs(runs: readonly AbRun[]): string[] {
  const missing = new Set<string>();
  for (const run of runs) {
    const refs = run.settings.image_refs;
    const given = [...(Array.isArray(refs) ? refs : []), run.settings.image_guide];
    if (given.includes(MISSING_CARRIED_FRAME)) missing.add("--carried");
    if (given.includes(MISSING_CHARACTER_PHOTO)) missing.add("--photo");
    if (run.settings.prompt === MISSING_PROMPT_FILE) missing.add("--prompt-file");
  }
  return [...missing];
}

/**
 * The settings to submit, with the outputs of the runs this one depends on
 * placed first in `image_refs`.
 */
export function withResolvedRefs(run: AbRun, outputs: ReadonlyMap<string, string>): Record<string, unknown> {
  if (!run.refsFrom?.length) return run.settings;
  const resolved = run.refsFrom.map((id) => {
    const file = outputs.get(id);
    if (!file) throw new Error(`${run.label} needs the output of ${id}, which did not render.`);
    return file;
  });
  const own = Array.isArray(run.settings.image_refs) ? (run.settings.image_refs as string[]) : [];
  return { ...run.settings, image_refs: [...resolved, ...own] };
}

/** A prompt as the results file records it: identifiable, never quoted. */
export function promptDigest(prompt: string): { sha256: string; words: number } {
  return { sha256: createHash("sha256").update(prompt).digest("hex"), words: countWords(prompt) };
}

/**
 * An arm's settings with a WanGP accelerator profile laid over them, as
 * StoryForge's keyframe render applies one (SPEC-016): the profile's sampler,
 * CFG, custom settings and step count replace the recipe's, and its LoRAs are
 * the stack, with multipliers exactly as WanGP wrote them.
 */
export function withProfile(settings: Record<string, unknown>, profile: AppliedProfile): Record<string, unknown> {
  const next = { ...settings };
  applyProfileSettings(next, profile);
  next.activated_loras = profile.loras.map((lora) => lora.name);
  next.loras_multipliers = profile.loras.map((lora) => lora.multiplier).join(" ");
  return next;
}

/** What StoryForge itself would do with the arm's model, from the live profile. */
export type StoryforgeLabels = {
  profileSource: "definition" | "fallback";
  recipe: { steps?: number; guidance?: number; trusted: boolean };
  /** `previewImageSteps` at the Standard preset with no override. */
  steps?: { steps: number; reason: string };
  /** `negativeReach` at the arm's own CFG and NAG, for arms that send a negative. */
  negative?: { reaches: boolean; reason?: string };
  /** `wordCeilingFor(profile.textEncoder)`: what StoryForge writes to and flags at. */
  ceiling: { budgetWords?: number; warnWords?: number };
};

export type AbResultRow = {
  id: string;
  label: string;
  test: AbTestName;
  model: string;
  seed: number;
  variable: string;
  settings: Record<string, unknown> & { prompt: { sha256: string; words: number } };
  seconds: number | null;
  file: string | null;
  /** The size the image came back at, which need not be the size requested. */
  outputSize?: string;
  startedAt: string;
  /** The first run on this model in this session, so its time includes loading the model. */
  firstOnModel?: true;
  storyforge?: StoryforgeLabels;
  error?: string;
};

export function resultRow(
  run: AbRun,
  submitted: Record<string, unknown>,
  outcome: {
    startedAt: Date;
    seconds?: number;
    file?: string;
    outputSize?: string;
    firstOnModel?: boolean;
    storyforge?: StoryforgeLabels;
    error?: string;
  },
): AbResultRow {
  return {
    id: run.id,
    label: run.label,
    test: run.test,
    model: run.model,
    seed: run.seed,
    variable: run.variable,
    settings: { ...submitted, prompt: promptDigest(String(submitted.prompt ?? "")) },
    seconds: outcome.seconds === undefined ? null : Math.round(outcome.seconds * 10) / 10,
    file: outcome.file ?? null,
    ...(outcome.outputSize ? { outputSize: outcome.outputSize } : {}),
    startedAt: outcome.startedAt.toISOString(),
    ...(outcome.firstOnModel ? { firstOnModel: true as const } : {}),
    ...(outcome.storyforge ? { storyforge: outcome.storyforge } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
  };
}

export function defaultResultsPath(dataDir: string): string {
  return path.resolve(dataDir, "image-ab", "results.jsonl");
}
