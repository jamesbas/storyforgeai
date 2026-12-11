import { describe, expect, it } from "vitest";
import {
  CONCEPT_ENHANCER_SYSTEM,
  conceptWordTarget,
  enhanceConcept,
} from "@/lib/agents/concept-enhancer";
import type { GenerateOptions, PlanningProvider } from "@/lib/agents/llm/provider";
import type { EnhanceConceptInput } from "@/lib/schemas/intake";

const input: EnhanceConceptInput = {
  concept: "A lighthouse keeper befriends a storm.",
  requestedDurationSeconds: 60,
  style: "cinematic",
  tone: "inspirational",
  audience: "general audience",
  creativeMode: "film_short",
};

type Seen = { system?: string; user?: string; options?: GenerateOptions };

type FakeResult =
  | { ok: true; value: { concept: string } }
  | { ok: false; reason: string; detail?: string };

/** Captures what the agent sent, and answers with whatever the test wants. */
function fakeProvider(result: FakeResult, seen: Seen = {}) {
  return {
    name: "fake",
    generateJson: async () => null,
    generate: async (system: string, user: string, _schema: unknown, options?: GenerateOptions) => {
      seen.system = system;
      seen.user = user;
      seen.options = options;
      return { ...result, provider: "fake" };
    },
  } as unknown as PlanningProvider;
}

const ok = (concept: string): FakeResult => ({ ok: true, value: { concept } });

describe("enhanceConcept", () => {
  it("returns the rewritten concept", async () => {
    const expanded =
      "A solitary lighthouse keeper discovers that the storm circling his island responds to " +
      "the beam he tends each night. He tests the strange connection as the sea rises, drawing " +
      "the gale away from a fishing boat but pulling it dangerously close to the tower. When the " +
      "lamp begins to fail, he must keep it alive long enough to guide both the boat and the storm " +
      "past the rocks. By dawn the vessel is safe, the tower is battered, and the storm lingers " +
      "offshore like a wary new companion.";
    const provider = fakeProvider(ok(`  ${expanded}  `));
    await expect(enhanceConcept(input, provider)).resolves.toEqual({
      ok: true,
      concept: expanded,
    });
  });

  /**
   * The screen used to say only that nothing came back, which is the same
   * message whether the server is down or the schema is wrong.
   */
  it("reports why the provider failed rather than collapsing to nothing", async () => {
    const provider = fakeProvider({
      ok: false,
      reason: "request_failed",
      detail: "400 failed to parse grammar",
    });
    const result = await enhanceConcept(input, provider);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/rejected the request/);
    expect(result.ok === false && result.reason).toMatch(/parse grammar/);
  });

  it("names a timeout as a timeout", async () => {
    const result = await enhanceConcept(input, fakeProvider({ ok: false, reason: "timeout" }));
    expect(result.ok === false && result.reason).toMatch(/timed out/);
  });

  it("returns a reason when the answer is empty", async () => {
    const result = await enhanceConcept(input, fakeProvider(ok("   ")));
    expect(result.ok === false && result.reason).toMatch(/empty/);
  });

  /**
   * Offering the writer their own sentence back invites them to accept a no-op
   * and conclude the feature did something.
   */
  it("returns a reason when the model echoes the input", async () => {
    const result = await enhanceConcept(input, fakeProvider(ok(`  ${input.concept}  `)));
    expect(result.ok === false && result.reason).toMatch(/unchanged/);
  });

  it("rejects a short paraphrase that adds no usable development", async () => {
    const result = await enhanceConcept(
      input,
      fakeProvider(ok("A lonely lighthouse keeper forms an unusual friendship with a fierce storm.")),
    );
    expect(result.ok === false && result.reason).toMatch(/only rephrased/);
  });

  it("sends the settings that constrain the rewrite", async () => {
    const seen: Seen = {};
    await enhanceConcept(input, fakeProvider(ok("Expanded."), seen));
    const payload = JSON.parse(seen.user!) as Record<string, unknown>;

    expect(payload).toMatchObject({
      concept: input.concept,
      runningTimeSeconds: 60,
      targetWords: { minimum: 140, maximum: 220 },
      style: "cinematic",
      tone: "inspirational",
      audience: "general audience",
      creativeMode: "film_short",
      creativeModeGuidance:
        "Narrative short film. Three-act shape, character-driven beats, cinematic coverage.",
    });
  });

  it("omits audience when the form left it blank", async () => {
    const seen: Seen = {};
    const { audience: _audience, ...withoutAudience } = input;
    await enhanceConcept(withoutAudience, fakeProvider(ok("Expanded."), seen));

    expect(JSON.parse(seen.user!)).not.toHaveProperty("audience");
  });

  /** Its answer is what Intake and the Story Architect read, so it shares their custom policy. */
  it("carries the Storyboard custom system prompt", async () => {
    const seen: Seen = {};
    await enhanceConcept(input, fakeProvider(ok("Expanded."), seen));

    expect(seen.options).toEqual({ systemPromptScope: "storyboard" });
  });
});

describe("CONCEPT_ENHANCER_SYSTEM", () => {
  /**
   * The prohibitions are the load-bearing half: without them the model invents
   * names and camera direction that override decisions later stages own.
   */
  it("forbids inventing detail and writing craft direction", () => {
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/Do not invent names/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/No shot lists, camera moves/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/Never contradict the premise/);
  });

  it("requires substantive development rather than adjective-heavy paraphrase", () => {
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/Do not merely paraphrase/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/chronological chain/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/concrete end condition/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/Every sentence must add new usable information/);
  });

  it("preserves the intended intensity instead of sanitizing it", () => {
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/Do not sanitize, euphemize/);
  });

  it("asks for prose in the JSON envelope the provider parses", () => {
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/"concept"/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/No headings/);
    expect(CONCEPT_ENHANCER_SYSTEM).toMatch(/bullet points/);
  });
});

describe("conceptWordTarget", () => {
  it("scales development depth with running time", () => {
    expect(conceptWordTarget(30)).toEqual({ minimum: 90, maximum: 150 });
    expect(conceptWordTarget(60)).toEqual({ minimum: 140, maximum: 220 });
    expect(conceptWordTarget(120)).toEqual({ minimum: 180, maximum: 300 });
    expect(conceptWordTarget(300)).toEqual({ minimum: 240, maximum: 400 });
    expect(conceptWordTarget(600)).toEqual({ minimum: 300, maximum: 500 });
  });
});

/**
 * Live: "There are two black robbers waiting for her" came back as "two
 * robbers are already waiting", and everything downstream reads only the
 * expanded concept.
 */
describe("a skin tone the concept states", () => {
  const robbers: EnhanceConceptInput = {
    ...input,
    concept: "TLBr3f walks into her bedroom. There are two black robbers waiting for her. They take her purse and run.",
  };
  const DROPPED =
    "TLBr3f comes inside and walks straight into her bedroom, unaware that two robbers are already waiting " +
    "between the closet and the window. One is thirty-five and muscular; the other is twenty-five and keeps " +
    "glancing at the door. The older man blocks the doorway while his partner snatches her purse off the bed, " +
    "and both men run out through the house, leaving the front door open behind them as she watches.";

  function sequence(...answers: string[]) {
    const calls: { system: string; user: string }[] = [];
    const provider = {
      name: "fake",
      generateJson: async () => null,
      generate: async (system: string, user: string) => {
        calls.push({ system, user });
        return { ok: true, value: { concept: answers[Math.min(calls.length - 1, answers.length - 1)]! }, provider: "fake" };
      },
    } as unknown as PlanningProvider;
    return { provider, calls };
  }

  it("is quoted to the model as something to keep", async () => {
    const { provider, calls } = sequence(DROPPED.replace("two robbers", "two Black robbers"));
    await enhanceConcept(robbers, provider);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.system).toContain('"two black robbers"');
    expect(JSON.parse(calls[0]!.user).conceptPeople).toEqual(["two black robbers"]);
  });

  it("is asked for again when dropped, and put back beside the role word if dropped twice", async () => {
    const { provider, calls } = sequence(DROPPED, DROPPED);
    const result = await enhanceConcept(robbers, provider);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.system).toContain('The previous answer dropped what the note says about "two black robbers"');
    expect(result).toEqual({ ok: true, concept: DROPPED.replace("two robbers", "two Black robbers") });
  });

  it("is reported rather than guessed when the concept only says 'man'", async () => {
    const { provider } = sequence(DROPPED, DROPPED);
    const result = await enhanceConcept(
      { ...robbers, concept: "TLBr3f walks into her bedroom where a Black man waits. He takes her purse and runs." },
      provider,
    );
    expect(result.ok === false && result.reason).toMatch(/dropped what your concept says about "a Black man"/);
  });
});
