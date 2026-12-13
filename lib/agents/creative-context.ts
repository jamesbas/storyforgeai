import type {
  ArtDirectionPlan,
  CinematographyPlan,
  DirectorialPlan,
  WorldBible,
} from "@/lib/schemas/canvas";
import type { Character } from "@/lib/schemas/character";

/**
 * Threads the Agentic Canvas plans into the storyboard pipeline.
 *
 * These four agents used to be write-only: their artifacts were stored and
 * displayed, but nothing read them back, so a Director's per-scene intent never
 * influenced a single rendered frame.
 *
 * The reason it is not simply "put the whole plan in every prompt" is that video
 * models truncate, and the signal that matters (subject, action, camera) gets
 * buried behind pages of world-building. So the documents are handed whole to
 * the *planning* agents, which run once and produce prose, while the *prompt*
 * agents receive only the slice that belongs to their scene. That is what the
 * `sceneIntent` and `sceneShotPlans` maps were designed for.
 */

export type CreativePlans = {
  worldBible?: WorldBible;
  directorialPlan?: DirectorialPlan;
  cinematographyPlan?: CinematographyPlan;
  artDirectionPlan?: ArtDirectionPlan;
};

/**
 * Project fields a planning agent has no use for: render settings, and the
 * per-scene bookkeeping that grows with the storyboard.
 */
const RENDER_ONLY_PROJECT_FIELDS = [
  "resolutionPreset", "videoResolutionPreset", "modelStrategy", "imageModel", "videoModel",
  "videoTier", "imageSteps", "videoSteps", "videoAcceleratorProfile", "referenceCompression", "qcEnabled", "sceneCheckDepth", "checkFirst", "characterIds",
  "useCharacterReferenceImages", "videoCharacterReferences", "videoReferencesPerCharacter",
  "endFrameReferences", "conceptImages", "wardrobeChanges", "loras", "sceneLoras",
  "sceneSeeds", "sceneEndFrameRefs", "openingFrame", "clipTrim", "sceneTrims", "loudnessNormalize",
  "status", "createdAt", "updatedAt",
] as const;

/**
 * The project as a planning agent needs it: the creative brief and the shape of
 * the piece, without its render settings.
 *
 * The whole record rode on every planning request, and part of it grows with
 * the storyboard — a seed and wardrobe entry per scene. On a 50-scene project it
 * came to about 4,000 tokens per request, half of it those two maps, on requests
 * LM Studio was already rejecting for exceeding the context window.
 */
export function planningProject<T extends object>(project: T): Partial<T> {
  const kept: Record<string, unknown> = { ...(project as Record<string, unknown>) };
  for (const field of RENDER_ONLY_PROJECT_FIELDS) delete kept[field];
  return kept as Partial<T>;
}

/**
 * A cast member as a planning agent needs them: who they are and what they wear.
 *
 * The full library record carried face-swap prompts, reference-image and voice
 * filenames and timestamps into every canvas request — render plumbing a planner
 * cannot use, paid for in context on every call. A whitelist, so a field added
 * to the library later does not start riding along unnoticed. `id` stays
 * because `project.characterWardrobe` is keyed by it.
 */
export function planningCast(
  cast: readonly Character[],
): Pick<Character, "id" | "name" | "description" | "facialDescription" | "wardrobe">[] {
  return cast.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    ...(c.facialDescription ? { facialDescription: c.facialDescription } : {}),
    ...(c.wardrobe ? { wardrobe: c.wardrobe } : {}),
  }));
}

export function hasCreativePlans(plans: CreativePlans | undefined): boolean {
  if (!plans) return false;
  return Boolean(
    plans.worldBible ||
      plans.directorialPlan ||
      plans.cinematographyPlan ||
      plans.artDirectionPlan,
  );
}

/**
 * Look up a per-scene entry.
 *
 * The deterministic builders key these maps by scene number, but a model asked
 * for "a record keyed by scene" will just as happily emit the scene id or
 * "Scene 3". Accepting all three costs nothing and avoids silently dropping the
 * most valuable part of the plan.
 */
function sceneEntry(
  map: Record<string, string> | undefined,
  scene: { id: string; sceneNumber: number },
): string | undefined {
  if (!map) return undefined;
  const candidates = [
    scene.id,
    String(scene.sceneNumber),
    `scene ${scene.sceneNumber}`,
    `Scene ${scene.sceneNumber}`,
  ];
  for (const key of candidates) {
    const value = map[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  // Last resort: case-insensitive match, so "SCENE 3" still resolves.
  const wanted = `scene ${scene.sceneNumber}`;
  for (const [key, value] of Object.entries(map)) {
    if (key.trim().toLowerCase() === wanted && value.trim()) return value.trim();
  }
  return undefined;
}

export type SceneCreativeSlice = {
  intent?: string;
  shotPlan?: string;
};

/**
 * Segment numbers a per-scene plan map has nothing for.
 *
 * The schema is `z.record(z.string())`, so a plan claiming one entry per
 * segment parses with none, half, or keys that resolve to no segment at all.
 * Resolution reuses `sceneEntry`, so a gap here is a gap the render will
 * actually see rather than a stricter reading of the keys.
 */
export function segmentsMissingFrom(
  map: Record<string, string> | undefined,
  segmentCount: number | undefined,
): number[] {
  if (segmentCount === undefined || segmentCount <= 0) return [];
  const missing: number[] = [];
  for (let sceneNumber = 1; sceneNumber <= segmentCount; sceneNumber += 1) {
    if (!sceneEntry(map, { id: `scene-${sceneNumber}`, sceneNumber })) missing.push(sceneNumber);
  }
  return missing;
}

/**
 * One segment's entry, however the model chose to key it.
 *
 * Exposed so a gap-filling follow-up can normalise what comes back: the second
 * call is as free to answer "Scene 19" as "19", and the merged map has to end
 * up keyed the one way `segmentsMissingFrom` will agree is covered.
 */
export function planEntryFor(
  map: Record<string, string> | undefined,
  sceneNumber: number,
): string | undefined {
  return sceneEntry(map, { id: `scene-${sceneNumber}`, sceneNumber });
}

/** The portion of the plans that belongs to one specific scene. */
export function sceneCreativeSlice(
  plans: CreativePlans | undefined,
  scene: { id: string; sceneNumber: number },
): SceneCreativeSlice {
  if (!plans) return {};
  return {
    intent: sceneEntry(plans.directorialPlan?.sceneIntent, scene),
    shotPlan: sceneEntry(plans.cinematographyPlan?.sceneShotPlans, scene),
  };
}

function firstFew(values: readonly string[] | undefined, limit: number): string[] {
  return (values ?? [])
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, limit);
}

/**
 * The opening sentences of a plan field.
 *
 * `productionDesign` rides on every image and video prompt in the project, and
 * was the one entry here with no bound — a model that answered at length put a
 * paragraph in front of every render, crowding out the shot description the
 * rest of the prompt is for.
 */
function firstSentences(text: string, limit: number): string {
  const trimmed = text.trim();
  const sentences = trimmed.match(/[^.!?]+[.!?]+/g);
  if (!sentences || sentences.length <= limit) return trimmed;
  return sentences.slice(0, limit).join(" ").trim();
}

/**
 * Global rules compact enough to ride along in a render prompt.
 *
 * Deliberately capped: these compete for attention with the scene description,
 * and past a couple of clauses each they cost more adherence than they buy.
 * The colour script is deliberately absent — the prompt agents read it when
 * writing a scene, which is better than appending it to every job.
 */
export function globalStyleSuffix(plans: CreativePlans | undefined): string {
  if (!plans) return "";
  const parts: string[] = [];

  const wardrobe = firstFew(plans.artDirectionPlan?.wardrobeRules, 1);
  const props = firstFew(plans.artDirectionPlan?.propRules, 1);
  const setDressing = firstFew(plans.artDirectionPlan?.setDressingRules, 1);
  const lighting = firstFew(plans.cinematographyPlan?.lightingRules, 1);
  const lens = firstFew(plans.cinematographyPlan?.lensAndFramingRules, 1);
  const motifs = firstFew(plans.worldBible?.visualAnchors, 1);

  if (plans.artDirectionPlan?.productionDesign) {
    parts.push(firstSentences(plans.artDirectionPlan.productionDesign, 2));
  }
  parts.push(...wardrobe, ...props, ...setDressing, ...lens, ...lighting, ...motifs);

  return parts.length ? ` Art direction: ${parts.join(" ")}` : "";
}

/** Per-scene direction, appended to that scene's prompts only. */
export function sceneDirectionSuffix(slice: SceneCreativeSlice): string {
  const parts: string[] = [];
  if (slice.intent) parts.push(`Scene intent: ${slice.intent}`);
  if (slice.shotPlan) parts.push(`Shot plan: ${slice.shotPlan}`);
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/** World-continuity rules that must not be contradicted, for negative prompting. */
export function continuityNegativeSuffix(plans: CreativePlans | undefined): string {
  const forbidden = firstFew(plans?.worldBible?.forbiddenContradictions, 2);
  return forbidden.length ? `, ${forbidden.join(", ")}` : "";
}

/**
 * Precedence rule appended to planning system prompts.
 *
 * Two plans can legitimately disagree — the Art Director specifies a wardrobe
 * while a pinned library character specifies another. Without a stated order the
 * model resolves it differently on every scene, which is exactly the drift the
 * plans were meant to prevent. A pinned character is the strongest explicit
 * signal of user intent, so it wins outright.
 */
export function precedenceDirective(
  cast: readonly Character[],
  plans: CreativePlans | undefined,
): string {
  if (!hasCreativePlans(plans)) return "";
  const order = cast.length
    ? "the pinned character library, then the Visual Bible, then the Art Direction, " +
      "Cinematography and World Bible plans"
    : "the Visual Bible, then the Art Direction, Cinematography and World Bible plans";
  return (
    " Additional approved plans are supplied in the user message. Follow them. " +
    `Where two sources conflict, obey them in this order: ${order}. ` +
    "Never restate a conflict as a compromise: pick the higher-precedence source and apply it exactly."
  );
}

/** Plan documents handed whole to the planning agents (not to render prompts). */
export function planningPayload(plans: CreativePlans | undefined): CreativePlans | undefined {
  return hasCreativePlans(plans) ? plans : undefined;
}

/**
 * The plans, with the per-scene maps cut down to the scenes one call is writing.
 *
 * `sceneIntent` and `sceneShotPlans` are keyed by segment across the whole
 * project, so handing the plans over whole gives a storyboard call writing
 * scenes 5 to 8 the Director's notes for all twenty-seven — the rest of the
 * film, in detail, while the beats it was given cover four segments. The
 * storyboard agent was careful to slice the beats for exactly that reason and
 * the plans came in through the other door.
 *
 * Live on a 27-segment project: scene 8 came back as intents 8, 11 and 12
 * merged into a single card, so four later scenes' worth of action was
 * compressed into one twenty-second shot and the scenes that should have
 * carried it were left with nothing to do.
 *
 * The project-level fields — thesis, pacing, camera language, lighting rules —
 * are kept whole, because those are supposed to apply to every scene.
 */
export function planningPayloadForSegments(
  plans: CreativePlans | undefined,
  segments: readonly number[],
): CreativePlans | undefined {
  const payload = planningPayload(plans);
  if (!payload) return payload;

  const scoped = (map: Record<string, string> | undefined) => {
    const kept: Record<string, string> = {};
    if (!map) return kept;
    for (const segment of segments) {
      const entry = planEntryFor(map, segment);
      if (entry) kept[String(segment)] = entry;
    }
    return kept;
  };

  return {
    ...payload,
    ...(payload.directorialPlan
      ? {
          directorialPlan: {
            ...payload.directorialPlan,
            sceneIntent: scoped(payload.directorialPlan.sceneIntent),
          },
        }
      : {}),
    ...(payload.cinematographyPlan
      ? {
          cinematographyPlan: {
            ...payload.cinematographyPlan,
            sceneShotPlans: scoped(payload.cinematographyPlan.sceneShotPlans),
          },
        }
      : {}),
  };
}

export type SharedPlans = {
  worldBible?: WorldBible;
  directorialPlan?: Omit<DirectorialPlan, "sceneIntent">;
  cinematographyPlan?: Omit<CinematographyPlan, "sceneShotPlans">;
  artDirectionPlan?: ArtDirectionPlan;
};

/**
 * The same scoped plans, split into the part every batch shares and the
 * per-scene entries for this batch.
 *
 * A batched agent re-sends the project-wide plans on every call. Held apart
 * from the per-scene maps they are byte-identical from one call to the next,
 * so they can lead the prompt and a local server can reuse the prefix it has
 * already processed instead of reading ~20K tokens again for each batch.
 */
export function splitPlansForSegments(
  plans: CreativePlans | undefined,
  segments: readonly number[],
): { shared?: SharedPlans; sceneIntent?: Record<string, string>; sceneShotPlans?: Record<string, string> } {
  const scoped = planningPayloadForSegments(plans, segments);
  if (!scoped) return {};
  const { directorialPlan, cinematographyPlan, ...rest } = scoped;
  const shared: SharedPlans = { ...rest };
  let sceneIntent: Record<string, string> | undefined;
  let sceneShotPlans: Record<string, string> | undefined;
  if (directorialPlan) {
    const { sceneIntent: intents, ...director } = directorialPlan;
    shared.directorialPlan = director;
    sceneIntent = intents;
  }
  if (cinematographyPlan) {
    const { sceneShotPlans: shots, ...camera } = cinematographyPlan;
    shared.cinematographyPlan = camera;
    sceneShotPlans = shots;
  }
  // Key order follows the stored plans, so the shared block stays identical.
  const ordered: SharedPlans = {};
  for (const key of Object.keys(scoped) as (keyof SharedPlans)[]) {
    if (shared[key] !== undefined) (ordered as Record<string, unknown>)[key] = shared[key];
  }
  return { shared: ordered, sceneIntent, sceneShotPlans };
}
