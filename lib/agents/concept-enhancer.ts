import { z, type ZodType, type ZodTypeDef } from "zod";
import type { GenerateOptions, PlanningProvider } from "@/lib/agents/llm/provider";
import type { EnhanceConceptInput } from "@/lib/schemas/intake";
import { CREATIVE_MODE_DOCS } from "@/lib/presets";
import {
  conceptPeople,
  conceptPeopleDirective,
  conceptPeoplePayload,
  droppedConceptPeople,
  restoreConceptPeople,
  type ConceptPeople,
} from "@/lib/agents/concept-people";

/**
 * No `.min()` or `.max()` here, deliberately.
 *
 * llama.cpp builds a GBNF grammar from the JSON schema to constrain decoding,
 * and it cannot express string length. A `maxLength` makes LM Studio answer
 * `400 Failed to initialize samplers: failed to parse grammar`, which reads as
 * a dead server rather than a bad schema. Length is checked in code instead.
 */
const enhancedConceptSchema = z.object({ concept: z.string() });

/** Matches the concept field on the New Project form. */
const MAX_CONCEPT_CHARS = 5000;

/** A useful brief grows with the film, without becoming a scene-by-scene treatment. */
export function conceptWordTarget(seconds: number): { minimum: number; maximum: number } {
  if (seconds <= 30) return { minimum: 90, maximum: 150 };
  if (seconds <= 60) return { minimum: 140, maximum: 220 };
  if (seconds <= 120) return { minimum: 180, maximum: 300 };
  if (seconds <= 300) return { minimum: 240, maximum: 400 };
  return { minimum: 300, maximum: 500 };
}

export type ConceptEnhancement =
  | { ok: true; concept: string }
  | { ok: false; reason: string };

/** Shared by both prompts, so the two modes cannot drift apart on format or craft. */
const ENVELOPE = [
  'Return JSON: { "concept": "<the expanded note>" }.',
  "",
  "The note is cohesive prose. Follow the targetWords range in the user payload. No headings,",
  "bullet points, preamble, title, analysis, or commentary about the concept.",
];

const FIT_AND_CRAFT = [
  "Fit the running time and creativeModeGuidance in the user payload. A 30-second piece can carry",
  "one compact progression; a minute needs a clear turn and payoff; several minutes need multiple",
  "causal developments. Do not write a scene list or more story than the duration can hold.",
  "",
  "Leave the craft alone. No shot lists, camera moves, lens or lighting notes, scene numbers or",
  "edit directions — later stages decide those, and naming them here overrides them.",
];

/**
 * The concept is the only thing every downstream agent reads, so a thin one
 * produces a thin film. This expands it without taking the decisions the writer
 * has not made yet — the prohibitions below are the load-bearing half.
 */
export const CONCEPT_ENHANCER_SYSTEM = [
  "You are a development editor. Expand a filmmaker's concept into a substantially more useful",
  "story brief. A storyboarding system reads only this prose, so every addition must give later",
  "agents concrete story information they can stage. Do not merely paraphrase or decorate the",
  "writer's sentences.",
  "",
  ...ENVELOPE,
  "",
  "Preserve the writer's story:",
  "- Every concrete thing already in the note is a decision, not a suggestion: subjects, setting,",
  "  period, relationships, objects, events, outcome, genre, intensity and maturity level.",
  "- That includes how the people look: keep every skin tone, ethnicity, age and build the note",
  "  gives someone, in the same words and beside the word for that person. Never drop one to",
  "  shorten or smooth a sentence.",
  "- Never contradict the premise or quietly correct it, however odd it seems.",
  "- Do not sanitize, euphemize, moralize, or make the premise safer or more conventional. Match",
  "  the supplied tone and audience while remaining direct and specific.",
  "",
  "Develop it rather than repeating it:",
  "- Establish the opening situation and what puts it in motion.",
  "- Add a chronological chain of compatible actions, reactions, pressures or complications in",
  "  which each beat causes or motivates the next. Scale the number of beats to the running time.",
  "- Include a meaningful turn, escalation or reveal already latent in the premise, then state the",
  "  concrete end condition: what is visibly different when the film finishes.",
  "- For informational, commercial or presenter-led work, use question or need, development, proof",
  "  and payoff instead of forcing fictional conflict.",
  "- You may invent compatible connective details, unnamed supporting roles, obstacles, reactions,",
  "  props and consequences. Do not invent names, brands, dialogue, a separate subplot, a moral, or",
  "  a twist or outcome that redirects the writer's premise.",
  "- Prefer actions, choices, sensory details and consequences a camera or microphone can capture.",
  "  Style and tone should shape those details, not appear as a pile of adjectives.",
  "- Every sentence must add new usable information. Do not retell one event several ways to reach",
  "  the word target.",
  "",
  ...FIT_AND_CRAFT,
  "",
  "If the input already meets the requested depth, improve causal clarity and specificity instead",
  "of padding it. The result must still be meaningfully different and more actionable.",
].join("\n");

/**
 * Added only when pictures actually reached the model.
 *
 * Kept as a separate block for the reason QC and the Concept Reader both
 * record: a prompt that says "the attached images show" when nothing was
 * attached does not produce an empty answer, it produces an invented one.
 *
 * The permission here is deliberately wider than the Concept Reader's. That
 * agent is forbidden from inventing story because its output is a look record
 * threaded into the visual agents. This one is writing the concept itself,
 * before anything downstream exists, and the writer is present to accept or
 * reject it — so a picture is allowed to suggest what happens, not merely what
 * it looks like. That is the whole point of showing it one.
 */
export const CONCEPT_ENHANCER_VISUAL = [
  "",
  "REFERENCE IMAGES. The writer has attached pictures of what they have in mind. Read them as",
  "part of the brief, not as decoration.",
  "- Take setting, period, atmosphere, materials, weather and light from them where the note is",
  "  silent, and let what they show suggest events the note has not yet decided.",
  "- The typed note still leads. Where a picture suggests something the note rules out, follow the",
  "  note and ignore the picture on that point.",
  "- Where the pictures disagree with each other, take what they share.",
  "- Write the film, not the photographs. Do not describe the images back, do not refer to them,",
  "  and do not narrate a tour of what is in them.",
  "- Report only what they support. An accurate short development is worth more than a rich",
  "  invented one.",
].join("\n");

/**
 * Used instead of the text prompt when the concept box is blank and pictures
 * are attached.
 *
 * Not the text prompt plus the visual block: that pair is built around
 * preserving a typed note and lets it overrule the pictures, and with no note
 * the model is left guarding a premise that does not exist. Here the pictures
 * are the whole brief, so the model is allowed to find the premise in them — and
 * held to what they show instead, which is the same discipline aimed at a
 * different source.
 */
export const CONCEPT_FROM_IMAGES_SYSTEM = [
  "You are a development editor. The filmmaker has written nothing yet. They have attached",
  "reference pictures and want a film found in them. Write an original story concept those",
  "pictures suggest. A storyboarding system reads only this prose, so it must give later agents",
  "concrete story information they can stage.",
  "",
  ...ENVELOPE,
  "",
  "Find the story in the pictures:",
  "- The people, creatures, places, objects, period, weather and atmosphere they show are the",
  "  world of the film. Draw the premise from a situation, tension or possibility latent in them.",
  "- Treat several pictures as one film. Connect them through a shared cast, place, journey or",
  "  chain of events rather than choosing one and ignoring the rest. Only where they cannot",
  "  plausibly share a world, build from what they have in common.",
  "- Do not contradict what the pictures plainly show: who is there, where, when, and in what",
  "  conditions. Do not add a lead character or a setting the pictures give no basis for.",
  "- Write the film, not the photographs. Do not describe the images back, do not refer to them,",
  "  and do not narrate a tour of what is in them.",
  "- Do not name anyone, even someone you think you recognise, and do not name brands. Refer to",
  "  people by role and appearance.",
  "- Match the supplied style, tone and audience directly. Do not sanitize or moralize.",
  "",
  "Give it a shape:",
  "- Establish the opening situation and what puts it in motion.",
  "- Add a chronological chain of actions, reactions, pressures or complications in which each",
  "  beat causes or motivates the next. Scale the number of beats to the running time.",
  "- Include a meaningful turn, escalation or reveal, then state the concrete end condition: what",
  "  is visibly different when the film finishes.",
  "- For informational, commercial or presenter-led work, use question or need, development, proof",
  "  and payoff instead of forcing fictional conflict.",
  "- No dialogue, separate subplot or moral.",
  "- Prefer actions, choices, sensory details and consequences a camera or microphone can capture.",
  "- Every sentence must add new usable information.",
  "",
  ...FIT_AND_CRAFT,
].join("\n");

/** Fewer words than this is not a concept anything downstream can stage. */
const MIN_FROM_IMAGES_WORDS = 30;

const referenceReadingSchema = z.object({ reading: z.string() });

/**
 * The vision model's half when it is not the planning model: describe, do not
 * write. It is often the smaller model, so the story is left to the other one.
 */
export const REFERENCE_READER_SYSTEM = [
  "You are reading reference pictures for a filmmaker. A writer who cannot see them will build a",
  "story from your description alone, so describe them factually and concretely.",
  "",
  'Return JSON: { "reading": "<the description>" }.',
  "",
  "Write one paragraph per picture, in the order attached, starting with its label from the user",
  "payload. In each, cover:",
  "- Who or what is there: people (apparent age, build, skin tone, hair, clothing, expression,",
  "  posture), animals, vehicles and any object that stands out.",
  "- What is happening or about to happen: actions, gestures, interactions, anything in motion or",
  "  under tension.",
  "- Where and when: setting, landscape or architecture, apparent period, season, weather, time of",
  "  day and light.",
  "- The atmosphere it gives off.",
  "Finish with a sentence or two on what the pictures share or how they might connect: recurring",
  "people, places, objects, palette or mood.",
  "",
  "Describe only what is visible, and say so when something is unclear. Do not invent a story,",
  "motives, names or backstory — that is the writer's job. Do not identify anyone, even someone you",
  "think you recognise, and do not name brands. About 60 to 150 words per picture. No headings or",
  "bullet points.",
].join("\n");

/**
 * Appended when the planning model is working from the reader's text rather
 * than the pictures, so the prompts that talk about pictures still apply.
 */
export const CONCEPT_READING_NOTE = [
  "",
  "REFERENCE READING. The pictures are not attached. `referenceReading` in the user payload is a",
  "factual description of them by a reader who saw them. Wherever these instructions refer to the",
  "pictures, use that description: treat it as what they show and add nothing it does not support.",
  "Do not mention the description or its picture labels in your output.",
].join("\n");

export async function enhanceConcept(
  input: EnhanceConceptInput,
  provider: PlanningProvider,
  images: readonly string[] = [],
  options: {
    /** Have the vision model describe the images and the planning model write from that. */
    readFirst?: boolean;
  } = {},
): Promise<ConceptEnhancement> {
  const fromImages = input.concept.trim() === "";
  if (fromImages && images.length === 0) {
    return { ok: false, reason: "There is no concept to expand and no reference image to write one from." };
  }

  const targetWords = conceptWordTarget(input.requestedDurationSeconds);
  // Live: "two black robbers" came back as "two robbers", and every agent after
  // this reads only the expanded concept, so the trait was gone for good.
  const people = fromImages ? [] : conceptPeople(input.concept);
  const peopleQuoted = conceptPeoplePayload(people);

  // The vision model only reads; the planning model writes from what it read.
  let reading: string | undefined;
  if (options.readFirst && images.length > 0) {
    const read = await readReferenceImages(images, provider);
    if (!read.ok) return read;
    reading = read.reading;
  }

  const user = JSON.stringify({
    // A blank field sent as "" reads as a note that says nothing, not as no note.
    ...(fromImages ? {} : { concept: input.concept }),
    ...(reading ? { referenceReading: reading } : {}),
    runningTimeSeconds: input.requestedDurationSeconds,
    targetWords,
    style: input.style,
    tone: input.tone,
    ...(input.audience ? { audience: input.audience } : {}),
    creativeMode: input.creativeMode,
    creativeModeGuidance: CREATIVE_MODE_DOCS[input.creativeMode],
    ...(peopleQuoted ? { conceptPeople: peopleQuoted } : {}),
  });

  const base = fromImages
    ? CONCEPT_FROM_IMAGES_SYSTEM
    : images.length
      ? CONCEPT_ENHANCER_SYSTEM + "\n" + CONCEPT_ENHANCER_VISUAL
      : CONCEPT_ENHANCER_SYSTEM;
  const system = (reading ? base + "\n" + CONCEPT_READING_NOTE : base) + conceptPeopleDirective(people);
  // The expanded concept is what Intake and the Story Architect read next, so the
  // writer carries the same custom policy they do. The reader below stays
  // unscoped: it only describes pictures, and a story policy invites invention.
  const callOptions: GenerateOptions = {
    systemPromptScope: "storyboard",
    ...(images.length && !reading ? { images } : {}),
  };

  const first = await run(provider, system, user, enhancedConceptSchema, callOptions, "planning model");
  if (!first.ok) return first;
  const firstChecked = checkExpansion(first.value.concept, input, targetWords, fromImages);
  const dropped = firstChecked.ok ? droppedConceptPeople(people, firstChecked.concept) : [];
  if (!firstChecked.ok || !dropped.length) return firstChecked;

  // One retry naming the phrase that was lost. If that also drops it, the
  // concept's own word for those people is where it goes back.
  const retried = await run(
    provider,
    system + droppedPeopleDirective(dropped),
    `${user}\nPrevious answer to rewrite:\n${JSON.stringify({ concept: firstChecked.concept })}`,
    enhancedConceptSchema,
    callOptions,
    "planning model",
  );
  const retryChecked = retried.ok ? checkExpansion(retried.value.concept, input, targetWords, fromImages) : retried;
  const best = retryChecked.ok &&
    droppedConceptPeople(people, retryChecked.concept).length <= dropped.length
    ? retryChecked.concept
    : firstChecked.concept;
  const restored = restoreConceptPeople(best, people);
  if (restored.missing.length) {
    return {
      ok: false,
      reason: `The planning model dropped what your concept says about ${
        restored.missing.map((person) => `"${person.phrase}"`).join(", ")
      }. Try again, or keep your own concept.`,
    };
  }
  if (restored.text.length > MAX_CONCEPT_CHARS) {
    return { ok: false, reason: "The planning model returned more text than the concept field holds." };
  }
  return { ok: true, concept: restored.text };
}

function droppedPeopleDirective(dropped: readonly ConceptPeople[]): string {
  return (
    `\n\nThe previous answer dropped what the note says about ${
      dropped.map((person) => `"${person.phrase}"`).join(", ")
    }. Rewrite it so those people are described with that trait, beside the word for them, ` +
    "exactly as the note states it. Change nothing else."
  );
}

/** The checks every answer must pass before it is offered to the writer. */
function checkExpansion(
  raw: string,
  input: EnhanceConceptInput,
  targetWords: { minimum: number; maximum: number },
  fromImages: boolean,
): ConceptEnhancement {
  const concept = raw.trim();
  if (!concept) return { ok: false, reason: "The planning model returned an empty answer." };
  if (concept.length > MAX_CONCEPT_CHARS) {
    return { ok: false, reason: "The planning model returned more text than the concept field holds." };
  }
  if (fromImages) {
    if (countWords(concept) < MIN_FROM_IMAGES_WORDS) {
      return { ok: false, reason: "The planning model returned too little to build a film from." };
    }
    return { ok: true, concept };
  }
  // Offering the writer their own sentence back invites them to accept a no-op.
  if (concept === input.concept.trim()) {
    return { ok: false, reason: "The planning model returned your concept unchanged." };
  }
  const originalWords = countWords(input.concept);
  const expandedWords = countWords(concept);
  if (originalWords < targetWords.minimum) {
    const minimumGrowth = Math.max(30, Math.ceil(originalWords * 0.35));
    if (expandedWords < originalWords + minimumGrowth) {
      return {
        ok: false,
        reason: "The planning model only rephrased the concept instead of meaningfully expanding it.",
      };
    }
  }

  return { ok: true, concept };
}

function countWords(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Read the pictures into text for a writer who cannot see them.
 *
 * Facts only. The story is the planning model's job, and a reader allowed to
 * speculate hands it a plot the pictures never suggested, presented as what
 * they show.
 */
export async function readReferenceImages(
  images: readonly string[],
  provider: PlanningProvider,
): Promise<{ ok: true; reading: string } | { ok: false; reason: string }> {
  const user = JSON.stringify({
    pictures: images.map((_, index) => `Picture ${index + 1}`),
  });
  const result = await run(provider, REFERENCE_READER_SYSTEM, user, referenceReadingSchema, { images }, "vision model");
  if (!result.ok) return result;
  const reading = result.value.reading.trim();
  if (!reading) return { ok: false, reason: "The vision model returned an empty reading of the images." };
  return { ok: true, reading };
}

/**
 * One structured call, with the failure named after the model that made it —
 * the screen otherwise blames the planning model for the vision model's error.
 */
async function run<T>(
  provider: PlanningProvider,
  system: string,
  user: string,
  schema: ZodType<T, ZodTypeDef, unknown>,
  options: GenerateOptions | undefined,
  who: string,
): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
  // `generate` carries the failure reason; `generateJson` collapses it to null,
  // which left the screen able to say only that nothing came back.
  if (provider.generate) {
    const result = await provider.generate(system, user, schema, options);
    return result.ok
      ? { ok: true, value: result.value }
      : { ok: false, reason: describe(result.reason, who, result.detail) };
  }
  const value = await provider.generateJson(system, user, schema, options);
  return value === null ? { ok: false, reason: `The ${who} returned an empty answer.` } : { ok: true, value };
}

function describe(reason: string, who: string, detail?: string): string {
  switch (reason) {
    case "timeout":
      return `The ${who} timed out. It may still be loading.`;
    case "request_failed":
      return `The ${who} rejected the request${detail ? `: ${detail.slice(0, 200)}` : "."}`;
    case "unparseable_json":
    case "schema_mismatch":
      return `The ${who}'s answer did not match the expected shape.`;
    case "format_unsupported":
      return `The ${who} could not be asked for structured output.`;
    default:
      return `The ${who} failed (${reason}).`;
  }
}
