import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { zodResponseFormat } from "openai/helpers/zod";
import { describeSchema, withSchemaHint } from "@/lib/agents/llm/schema-hint";
import { extractJsonObject, isResponseFormatRejection, repairJson } from "@/lib/agents/llm/provider";
import { maybe } from "@/lib/schemas/maybe";
import {
  scenePromptsSchema,
  sceneSchema,
  sceneDraftSchema,
  storyboardSnapshotSchema,
} from "@/lib/schemas/storyboard";
import { qcResultSchema } from "@/lib/schemas/generation";
import { creativeBriefSchema, storyPlanSchema, visualBibleSchema } from "@/lib/schemas/agents";
import { audioPlanSchema } from "@/lib/schemas/audio";
import {
  worldBibleSchema,
  directorialPlanSchema,
  cinematographyPlanSchema,
  artDirectionPlanSchema,
  creativeVariantSchema,
} from "@/lib/schemas/canvas";

describe("describeSchema", () => {
  it("lists required and optional keys with their types", () => {
    const shape = describeSchema(
      z.object({ a: z.string(), b: z.number().optional(), c: z.boolean() }),
    );
    expect(shape).toBe("{ a: string, b?: number, c: boolean }");
  });

  it("marks defaulted fields as optional for the model", () => {
    expect(describeSchema(z.object({ a: z.string().default("x") }))).toBe("{ a?: string }");
  });

  it("describes enums by their allowed values", () => {
    expect(describeSchema(z.object({ kind: z.enum(["music", "sfx"]) }))).toContain(
      'one of "music"|"sfx"',
    );
  });

  it("describes arrays of primitives and of objects", () => {
    expect(describeSchema(z.object({ tags: z.array(z.string()) }))).toBe(
      "{ tags: array of string }",
    );
    expect(
      describeSchema(z.object({ lines: z.array(z.object({ who: z.string(), text: z.string() })) })),
    ).toBe("{ lines: array of { who: string, text: string } }");
  });

  it("reaches nested objects inside arrays inside arrays", () => {
    // Regression: the storyboard schema nests dialogue objects two arrays deep.
    // At the original depth limit they rendered as a bare "object", so the model
    // never learned the `character` / `line` keys and omitted them.
    const schema = z.object({
      scenes: z.array(
        z.object({
          title: z.string(),
          dialogue: z.array(z.object({ character: z.string(), line: z.string() })),
        }),
      ),
    });
    const shape = describeSchema(schema)!;
    expect(shape).toContain("character: string");
    expect(shape).toContain("line: string");
  });

  it("returns null for a non-object schema", () => {
    expect(describeSchema(z.array(z.string()))).toBeNull();
  });

  it("states numeric bounds so models do not violate them", () => {
    // Observed failure: a 9B model emitted `trimAtEndSeconds: 0` for "no trim"
    // against a .positive() field, because the hint only said "number".
    const shape = describeSchema(
      z.object({ trimAtEndSeconds: z.number().int().positive().optional() }),
    )!;
    expect(shape).toContain("integer");
    expect(shape).toContain("> 0");
  });

  it("renders inclusive bounds and ranges", () => {
    expect(describeSchema(z.object({ p: z.number().min(0).max(100) }))!).toContain(
      ">= 0 and <= 100",
    );
  });

  it("tells the model to omit optional keys rather than send placeholders", () => {
    const hinted = withSchemaHint("Agent.", z.object({ a: z.string().optional() }));
    expect(hinted).toMatch(/omit them entirely/i);
  });

  it("describes a real StoryForge artifact schema", () => {
    const shape = describeSchema(scenePromptsSchema)!;
    expect(shape).toContain("startFramePrompt: string");
    expect(shape).toContain("videoPromptSegment: string");
  });
});

describe("withSchemaHint", () => {
  it("appends the shape and keeps the original instruction", () => {
    const hinted = withSchemaHint("You are the Image Prompt Agent.", z.object({ a: z.string() }));
    expect(hinted).toContain("You are the Image Prompt Agent.");
    expect(hinted).toContain("{ a: string }");
    expect(hinted).toMatch(/exactly this shape/i);
  });

  it("leaves the prompt untouched when there is no useful shape", () => {
    const system = "Return a list.";
    expect(withSchemaHint(system, z.array(z.string()))).toBe(system);
  });
});

describe("extractJsonObject", () => {
  it("parses raw JSON", () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
  });

  it("recovers JSON from a fenced block", () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it("recovers JSON surrounded by prose", () => {
    expect(extractJsonObject('Sure! Here it is: {"a":1} Hope that helps.')).toEqual({ a: 1 });
  });

  it("strips an inline reasoning block before parsing", () => {
    // Some reasoning models inline <think> in content instead of splitting it
    // into reasoning_content.
    expect(extractJsonObject('<think>weighing options</think>\n{"a":1}')).toEqual({ a: 1 });
  });

  it("takes the finished object when a model thinks aloud and drafts one first", () => {
    const reply =
      ", so I will include them.\n\nDraft {\"startFramePrompt\": \"A man {or two} at a bar\"}\n\nToo short. Final:\n\n" +
      "{\"startFramePrompt\": \"A man at a bar\", \"detail\": {\"lens\": \"40mm\"}}";
    expect(extractJsonObject(reply)).toEqual({ startFramePrompt: "A man at a bar", detail: { lens: "40mm" } });
  });

  it("returns null when there is no JSON at all", () => {
    expect(extractJsonObject("I cannot help with that.")).toBeNull();
  });

  /** Live: a story-arc continuation, complete but for its final brace, cost the whole arc. */
  it("closes a finished reply that is a bracket short, when asked to", () => {
    const short = '{"entries":{"9":"a","10":"b {x}"},"emotions":{"9":"c"}';
    expect(extractJsonObject(short)).toBeNull();
    expect(extractJsonObject(short, { closeUnfinished: true })).toEqual({
      entries: { "9": "a", "10": "b {x}" },
      emotions: { "9": "c" },
    });
  });

  it("does not close a reply that stopped mid-answer", () => {
    for (const cut of ['{"entries":{"9":"a","10":"b', '{"entries":{"9":"a",', '{"a":{"b":{"c":[1']) {
      expect(extractJsonObject(cut, { closeUnfinished: true })).toBeNull();
    }
  });

  /** Live on WanGP's engine: keys lost their quotes partway through a card, and the batch was discarded. */
  it("repairs keys that lost their quotes and trailing commas, and says it did", () => {
    const reply = '```json\n{\n  "scenes": [\n    {\n      "title": "Burst",\n      sceneObjective: "Escape: fast, {loud}",\n      storyBeat : "run",\n      "tags": [true, null, 2,],\n    },\n  ]\n}\n```';
    const onRepair = vi.fn();
    expect(extractJsonObject(reply, { onRepair })).toEqual({
      scenes: [{ title: "Burst", sceneObjective: "Escape: fast, {loud}", storyBeat: "run", tags: [true, null, 2] }],
    });
    expect(onRepair).toHaveBeenCalledOnce();
  });

  it("leaves valid JSON and text inside strings untouched", () => {
    expect(repairJson('{"a": "b, c: d", "e": [1, true]}')).toBeUndefined();
    expect(repairJson('{"a": "x", b: "y, z: w"}')).toBe('{"a": "x", "b": "y, z: w"}');
    const onRepair = vi.fn();
    expect(extractJsonObject('{"a":1}', { onRepair })).toEqual({ a: 1 });
    expect(onRepair).not.toHaveBeenCalled();
  });
});

describe("isResponseFormatRejection", () => {
  it("recognizes the LM Studio rejection", () => {
    expect(isResponseFormatRejection("400 'response_format.type' must be 'json_schema' or 'text'")).toBe(true);
  });

  it("does not treat unrelated failures as format problems", () => {
    expect(isResponseFormatRejection("connect ECONNREFUSED 127.0.0.1:1234")).toBe(false);
  });

  /**
   * llama.cpp compiles the schema into GBNF; `maxLength` has no grammar and
   * comes back naming neither the format nor the schema. Treating it as an
   * ordinary request failure stopped the ladder falling back to `text`.
   */
  it("recognizes a grammar the server cannot build from the schema", () => {
    expect(
      isResponseFormatRejection("Failed to initialize samplers: failed to parse grammar"),
    ).toBe(true);
  });
});

/**
 * Structured output is the only thing keeping a small local model on-shape, and
 * losing it is silent — the call still returns JSON, just with the wrong keys.
 *
 * A schema OpenAI's strict mode refuses never reaches the server as
 * `json_schema` at all. Bare `.optional()` is the usual cause; `maybe()`
 * expresses the same intent and converts.
 */
describe("schemas that must survive strict JSON Schema conversion", () => {
  const converts = (schema: unknown) => {
    try {
      zodResponseFormat(schema as never, "probe");
      return true;
    } catch {
      return false;
    }
  };

  it("accepts maybe() where strict mode refuses optional", () => {
    expect(converts(z.object({ a: z.string().optional() }))).toBe(false);
    expect(converts(z.object({ a: maybe(z.string()) }))).toBe(true);
  });

  /** Every schema an agent asks a model to fill. Add new ones here. */
  const responseSchemas = {
    creativeBriefSchema,
    storyPlanSchema,
    visualBibleSchema,
    scenePromptsSchema,
    sceneSchema,
    sceneDraftSchema,
    storyboardSnapshotSchema,
    qcResultSchema,
    audioPlanSchema,
    worldBibleSchema,
    directorialPlanSchema,
    cinematographyPlanSchema,
    artDirectionPlanSchema,
    creativeVariantSchema,
  };

  for (const [name, schema] of Object.entries(responseSchemas)) {
    it(`converts ${name}`, () => {
      expect(converts(schema)).toBe(true);
    });
  }
});

/**
 * `maybe()` must stay a drop-in for `.optional()`: an absent value has to stay
 * absent, or every stored record grows explicit nulls.
 */
describe("maybe()", () => {
  const schema = z.object({ a: maybe(z.string()) });

  it("accepts a missing key, a null, and a value", () => {
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ a: null })).toEqual({});
    expect(schema.parse({ a: "x" })).toEqual({ a: "x" });
  });

  it("does not serialise an absent value as null", () => {
    expect(JSON.stringify(schema.parse({ a: null }))).toBe("{}");
  });

  it("still rejects the wrong type", () => {
    expect(schema.safeParse({ a: 7 }).success).toBe(false);
  });
});
