import type { Scene } from "@/lib/schemas/storyboard";

/**
 * Whether one scene's start frame can legitimately be the previous scene's end
 * frame.
 *
 * `reuse_end_frame` is a saving worth having when the action runs continuously
 * across a segment boundary, and a defect when it does not: the next scene's
 * start-frame prompt is never rendered, so a planned cut to a different shot
 * size silently becomes a freeze on the old framing, and the video model is
 * handed a start image that contradicts its own prompt.
 */

/** Coarse shot sizes. Only whether two differ matters, not the spacing. */
export type ShotSize =
  | "extreme_wide"
  | "wide"
  | "full"
  | "medium_wide"
  | "cowboy"
  | "medium"
  | "medium_close"
  | "close"
  | "extreme_close";

/** Wide to tight. Adjacency is what makes a camera move plausible. */
const SIZE_ORDER: readonly ShotSize[] = [
  "extreme_wide",
  "wide",
  "full",
  "medium_wide",
  "cowboy",
  "medium",
  "medium_close",
  "close",
  "extreme_close",
];

/**
 * Longer phrases are listed with the shorter ones they contain, because the
 * earliest match wins and "medium close-up" must not be read as "medium".
 */
const PATTERNS: readonly (readonly [ShotSize, RegExp])[] = [
  ["extreme_close", /extreme\s+close[-\s]?ups?|\bECU\b|\bXCU\b/i],
  ["medium_close", /medium\s+close[-\s]?ups?|\bMCU\b/i],
  ["close", /close[-\s]?ups?|\bCU\b/i],
  ["extreme_wide", /extreme\s+(?:wide|long)\s+shots?|establishing\s+shots?|\bEWS\b|\bXWS\b/i],
  ["medium_wide", /medium\s+(?:wide|long)\s+shots?|\bMWS\b/i],
  ["cowboy", /\bcowboy\s+shots?\b|\bcowboy\b/i],
  ["wide", /wide\s+shots?|long\s+shots?|\bWS\b/i],
  ["full", /full\s+shots?|full[-\s]body\s+shots?|\bFS\b/i],
  ["medium", /medium\s+shots?|mid\s+shots?|\bMS\b/i],
];

/**
 * Prompt agents are instructed to open with shot size and camera height, and
 * the cast sheet appended to every prompt is full of words like "shoulders" and
 * "long lean legs". Reading only the opening keeps that text out of range.
 */
const LEAD_CHARS = 160;

/** The shot size a prompt asks for, or undefined when it never states one. */
export function shotSizeOf(text: string | undefined): ShotSize | undefined {
  if (!text) return undefined;
  return leadShot(text)?.size;
}

function leadShot(text: string): { size: ShotSize; at: number; len: number } | undefined {
  const lead = text.slice(0, LEAD_CHARS);
  let best: { size: ShotSize; at: number; len: number } | undefined;
  for (const [size, pattern] of PATTERNS) {
    const m = lead.match(pattern);
    if (!m || m.index === undefined) continue;
    // Earliest wins; on a tie the longer phrase is the more specific one.
    if (!best || m.index < best.at || (m.index === best.at && m[0].length > best.len)) {
      best = { size, at: m.index, len: m[0].length };
    }
  }
  return best;
}

/** How each size is written out when a prompt has to be given one. */
const PHRASES: Record<ShotSize, string> = {
  extreme_wide: "extreme wide shot",
  wide: "wide shot",
  full: "full shot",
  medium_wide: "medium wide shot",
  cowboy: "cowboy shot",
  medium: "medium shot",
  medium_close: "medium close-up",
  close: "close-up",
  extreme_close: "extreme close-up",
};

/**
 * The tightest framing that can still hold this many people.
 *
 * A close-up is a frame around one face. Asked for a close-up naming three
 * people at opposite ends of a body, the model renders whoever was described
 * first and crops the rest out — the frame has nowhere to put them. Live, a
 * three-hander written as a close-up came back with the second man missing
 * entirely and an unidentifiable object where his cock should have been, which
 * is what a model draws when it is asked for anatomy it has no room for.
 *
 * One person has no floor: a close-up is exactly right there.
 */
export function minimumShotSizeFor(people: number): ShotSize | undefined {
  if (people <= 1) return undefined;
  if (people === 2) return "medium_close";
  if (people === 3) return "medium";
  return "medium_wide";
}

/** Whether `size` is tighter than `floor` — closer in, holding less. */
export function isTighterThan(size: ShotSize, floor: ShotSize): boolean {
  return SIZE_ORDER.indexOf(size) > SIZE_ORDER.indexOf(floor);
}

/**
 * Rewrite the shot size a prompt opens with, leaving everything else alone.
 *
 * Only the phrase itself is replaced. The camera height, the lens and the
 * described action all still hold at a wider size, so rewriting more than the
 * two or three words that state the framing would discard direction that is
 * not at fault.
 */
export function widenShotSize(text: string, floor: ShotSize): string {
  const found = leadShot(text);
  if (!found) return text;
  const phrase =
    found.at === 0 ? PHRASES[floor][0]!.toUpperCase() + PHRASES[floor].slice(1) : PHRASES[floor];
  return text.slice(0, found.at) + phrase + text.slice(found.at + found.len);
}

/**
 * Close-up or tighter, where a head-to-toe character description is out of
 * frame and competes with the framing the prompt just asked for.
 */
export function isTightShot(text: string | undefined): boolean {
  const size = shotSizeOf(text);
  return size === "close" || size === "extreme_close";
}

/** Any named transition marks a new shot; continuous action is not "cut to". */
const NEW_SHOT_TRANSITION = /\b(?:cut|dissolve|fade|wipe|smash|jump)\b/i;

export type SeamBreak = {
  reason: "shot_size_change" | "transition" | "cast_change";
  detail: string;
};

/** Whether a scene's transition names a new shot rather than continuous action. */
export function isNewShotTransition(transition: string | undefined): boolean {
  return Boolean(transition && NEW_SHOT_TRANSITION.test(transition));
}

/**
 * A scene card as this check needs it — prompts optional, because the same
 * question is asked before they are written and after.
 */
type SeamScene = Pick<Scene, "visualDescription" | "transitionIn"> & {
  prompts?: { startFramePrompt?: string; endFramePrompt?: string };
};

/**
 * Report why this scene cannot inherit the previous scene's end frame, or null
 * when the seam is continuous.
 *
 * Shot size is checked first because it is the stronger evidence: a storyboard
 * that goes from a wide two-shot to an extreme close-up has planned a cut
 * whatever its transition field happens to say.
 *
 * Only evidence that the storyboard *planned a cut* belongs here. A character
 * arriving, or a face coming into view, is not that: both happen inside an
 * unbroken take all the time, and breaking the seam for them would manufacture
 * the cut the continuity setting was chosen to avoid. Someone entering is
 * rendered by the seam working as intended — the start frame is the frame
 * before they arrive, the clip carries them in, and the end frame has them.
 *
 * That last sentence is the whole justification, and it assumes a clip. With
 * `clipCarriesArrivals` false there is none, so nothing carries anybody in:
 * the end frame has to introduce them against an inherited picture of the old
 * cast, and the picture wins. A third person walking into a two-shot came back
 * as the same two people, and every later scene inherited that. So when no clip
 * will do the work, a change in the stated headcount breaks the seam and the
 * scene renders its own start frame.
 */
export function seamBreak(
  previous: SeamScene,
  scene: SeamScene,
  options: { clipCarriesArrivals?: boolean } = {},
): SeamBreak | null {
  // An opening copied verbatim from the previous closing prompt is that same
  // frame, so its shot size cannot have changed. Falling back to the two scene
  // cards here compared one scene's opening plan with the next one's and
  // declared a cut that nothing planned — live, a closing prompt that forgot
  // its shot size broke two continuous seams in a row.
  const previousEnd = previous.prompts?.endFramePrompt?.trim();
  const sameFrame = Boolean(previousEnd) && previousEnd === scene.prompts?.startFramePrompt?.trim();
  const from = shotSizeOf(previous.prompts?.endFramePrompt) ?? shotSizeOf(previous.visualDescription);
  const to = shotSizeOf(scene.prompts?.startFramePrompt) ?? shotSizeOf(scene.visualDescription);
  if (!sameFrame && from && to && from !== to) {
    return { reason: "shot_size_change", detail: `${label(from)} to ${label(to)}` };
  }
  if (scene.transitionIn && NEW_SHOT_TRANSITION.test(scene.transitionIn)) {
    return { reason: "transition", detail: scene.transitionIn };
  }
  if (options.clipCarriesArrivals === false) {
    const before = statedHeadcount(previous.prompts?.endFramePrompt);
    const after = statedHeadcount(scene.prompts?.startFramePrompt);
    if (before !== null && after !== null && before !== after) {
      return { reason: "cast_change", detail: `${before} to ${after} in frame` };
    }
  }
  return null;
}

const HEADCOUNT_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/** The population a prompt states, from the "exactly N people in frame" clause. */
export function statedHeadcount(prompt: string | undefined): number | null {
  const found = prompt?.match(
    /\bexactly\s+(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+(?:person|people|woman|women|man|men)\b/i,
  );
  if (!found) return null;
  const word = found[1]!.toLowerCase();
  return HEADCOUNT_WORDS[word] ?? Number(word);
}

const LABELS: Record<ShotSize, string> = {
  extreme_wide: "extreme wide",
  wide: "wide",
  full: "full",
  medium_wide: "medium wide",
  cowboy: "cowboy",
  medium: "medium",
  medium_close: "medium close-up",
  close: "close-up",
  extreme_close: "extreme close-up",
};

/**
 * Where a per-segment shot plan contradicts the take it claims to be.
 *
 * Three separate faults, all found in live plans. The seam fault is a segment
 * opening on a size the last one never reached. The move fault is a segment
 * whose stated movement cannot produce its own size change — a push-in that
 * ends wider. The rig fault is a lens or camera height changing partway
 * through, which no unbroken take can do.
 *
 * Fixing only the seams moved the contradiction inside the segments, so all
 * three are checked together.
 */
export type ShotPlanIssue = {
  kind: "seam" | "move" | "lens" | "height";
  /** Segment the fault is reported against. */
  at: number;
  detail: string;
};

const INWARD = /push[-\s]?in|dolly\s+in|zoom\s+in|move\s+in|closer/i;
const OUTWARD = /pull[-\s]?out|pull\s+back|dolly\s+out|zoom\s+out|widen|reveal/i;

export function shotPlanIssues(sceneShotPlans: Record<string, string>): ShotPlanIssue[] {
  const numbered = Object.keys(sceneShotPlans)
    .map((k) => ({ n: Number(k), text: sceneShotPlans[k]! }))
    .filter((e) => Number.isFinite(e.n))
    .sort((a, b) => a.n - b.n);

  const issues: ShotPlanIssue[] = [];
  const lenses = new Map<string, number>();
  let previousHeight: string | undefined;

  for (let i = 0; i < numbered.length; i += 1) {
    const { n, text } = numbered[i]!;
    const from = shotSizeOf(text);
    const to = endSizeOf(text);

    // A move that goes the opposite way to the size change it claims.
    if (from && to && from !== to) {
      const tighter = SIZE_ORDER.indexOf(to) > SIZE_ORDER.indexOf(from);
      const inward = INWARD.test(text);
      const outward = OUTWARD.test(text);
      if (tighter && outward && !inward) {
        issues.push({ kind: "move", at: n, detail: `pulls out but ends tighter (${label(from)} to ${label(to)})` });
      } else if (!tighter && inward && !outward) {
        issues.push({ kind: "move", at: n, detail: `pushes in but ends wider (${label(from)} to ${label(to)})` });
      }
    }

    const lens = text.match(/(\d{2,3})\s*mm/)?.[1];
    if (lens) lenses.set(lens, (lenses.get(lens) ?? 0) + 1);

    // Height is not like lens: an operator walks, a crane rises, so a moving
    // camera may legitimately end up somewhere else. Only a static one cannot.
    const height = heightOf(text);
    if (height && previousHeight && height !== previousHeight && STATIC.test(text)) {
      issues.push({
        kind: "height",
        at: n,
        detail: `is ${height} where segment ${numbered[i - 1]!.n} was ${previousHeight}, with a static camera to carry it`,
      });
    }
    if (height) previousHeight = height;

    if (i === 0) continue;
    const previous = endSizeOf(numbered[i - 1]!.text);
    if (previous && from && previous !== from) {
      issues.push({
        kind: "seam",
        at: n,
        detail: `opens on ${label(from)} but segment ${numbered[i - 1]!.n} ended on ${label(previous)}`,
      });
    }
  }

  // Reported once for the plan rather than per segment: the fault is the set.
  if (lenses.size > 1) {
    issues.push({ kind: "lens", at: 0, detail: `${[...lenses.keys()].sort().join("mm, ")}mm` });
  }
  return issues;
}

const STATIC = /\bstatic\b|\blocked[-\s]?off\b|\bfixed\b/i;

function heightOf(text: string): string | undefined {
  return text
    .match(/eye\s+level|overhead|high\s+angle|low\s+angle|\blow\b|\bhigh\b/i)?.[0]
    .toLowerCase();
}

/**
 * Where a shot-plan entry leaves the camera. An explicit "ENDS <size>" wins over
 * the last size named, which may be a word from the description after it.
 */
export function endShotSizeOf(text: string | undefined): ShotSize | undefined {
  if (!text) return undefined;
  const stated = text.match(/\bENDS\s+([^,.;]{1,40})/);
  return (stated ? shotSizeOf(stated[1]) : undefined) ?? endSizeOf(text);
}

/** The last size named in a plan entry, which is where that segment leaves the camera. */
function endSizeOf(text: string): ShotSize | undefined {
  const lead = text.slice(0, LEAD_CHARS);
  let best: { size: ShotSize; at: number } | undefined;
  for (const [size, pattern] of PATTERNS) {
    for (const m of lead.matchAll(new RegExp(pattern.source, pattern.flags + "g"))) {
      if (m.index === undefined) continue;
      if (!best || m.index > best.at) best = { size, at: m.index };
    }
  }
  return best?.size ?? shotSizeOf(text);
}

export function label(size: ShotSize): string {
  return LABELS[size];
}
