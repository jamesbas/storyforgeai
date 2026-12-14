import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { createProject, generateStoryboard, getProjectRecord } from "@/lib/services/project-service";
import { extractConceptContract, saveConceptContract, suggestRequirementOptions } from "@/lib/services/concept-contract-service";
import { getAgentRun, trackAgentRun } from "@/lib/services/agent-runs";
import { latestExecution } from "@/lib/schemas/provenance";
import type { ConceptContractUpdate, Requirement } from "@/lib/schemas/concept-contract";
import { recordingProvider, storyboardAnswer } from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 slices 3–4: the reader proposes, the text decides what it may keep,
 * and only the user's approval makes the planners follow it.
 */

const live = vi.hoisted(() => ({ provider: null as PlanningProvider | null }));
vi.mock("@/lib/agents/llm/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/llm/provider")>()),
  getPlanningProvider: () => live.provider,
}));
afterEach(() => {
  live.provider = null;
});

const TYPED = "A husband and wife sit inside their parked BMW in the parking area of a city park.";
/** What the box held after an Expand with AI suggestion was accepted. */
const SAVED = `${TYPED} A passerby stops at the open side window to chat.`;

const READING = {
  entities: [{ id: "car-1", kind: "vehicle", label: "their BMW", aliases: ["BMW"], attributes: [] }],
  requirements: [
    { kind: "entity", statement: "The car is a BMW.", strength: "hard", quote: "their parked BMW", entityIds: ["car-1"] },
    {
      kind: "state", statement: "The husband and wife stay seated inside the car.", strength: "hard",
      quote: "sit inside their parked BMW", entityIds: ["car-1"],
    },
    {
      kind: "event", statement: "A passerby chats through the open side window.", strength: "soft",
      quote: "stops at the open side window", entityIds: [],
    },
  ],
  flexible: ["the paint colour"],
  questions: ["Is it day or night?"],
};

async function project(): Promise<string> {
  const created = await createProject({
    concept: SAVED, typedConcept: TYPED, requestedDurationSeconds: 20, generationMode: "storyboard_only",
  });
  return created.id;
}

describe("finding a concept's requirements", () => {
  it("keeps the facts in what was typed and proposes the suggestion's", async () => {
    const id = await project();
    const recorder = recordingProvider({ concept_contract: () => READING });
    live.provider = recorder.provider;

    const record = await extractConceptContract(id);

    const contract = record.conceptContract!;
    expect(contract).toMatchObject({ approval: "draft", revision: 1, adherence: "strict", originalConcept: TYPED });
    expect(contract.requirements.map((r) => r.statement)).toEqual([
      "The car is a BMW.", "The husband and wife stay seated inside the car.",
    ]);
    expect(contract.proposals.map((r) => r.statement)).toEqual(["A passerby chats through the open side window."]);
    expect(contract.flexible).toEqual(["the paint colour"]);
    expect(recorder.calls.map((c) => c.agent)).toEqual(["concept_contract"]);
    expect(recorder.calls[0]!.payload).toMatchObject({ typedConcept: TYPED, savedConcept: SAVED });
    expect(latestExecution(record.executions, "concept_contract")?.source).toBe("llm");
    expect(record.history?.at(-1)?.action).toBe("concept_contract.found");
    expect(getAgentRun(id)).toBeNull();
  });

  it("starts an empty draft to fill by hand when there is no planning model", async () => {
    const record = await extractConceptContract(await project());
    expect(record.conceptContract).toMatchObject({ approval: "draft", requirements: [], proposals: [] });
  });
});

describe("reviewing and approving them", () => {
  async function found() {
    const id = await project();
    live.provider = recordingProvider({ concept_contract: () => READING }).provider;
    const contract = (await extractConceptContract(id)).conceptContract!;
    live.provider = null;
    const panel = (overrides: Partial<ConceptContractUpdate> = {}): ConceptContractUpdate => ({
      adherence: contract.adherence, requirements: contract.requirements, proposals: contract.proposals,
      flexible: contract.flexible, questions: contract.questions, approve: false, ...overrides,
    });
    return { id, contract, panel };
  }

  it("numbers a requirement the user adds, and keeps a proposal they chose", async () => {
    const { id, contract, panel } = await found();
    const kept: Requirement = { ...contract.proposals[0]!, source: { kind: "user_approved", quote: contract.proposals[0]!.source.quote } };
    const added: Requirement = {
      id: "", kind: "state", statement: "  The  roof stays intact. ", strength: "hard",
      source: { kind: "user_approved" }, entityIds: [], observable: "when_in_shot",
    };

    const saved = (await saveConceptContract(id, panel({
      requirements: [...contract.requirements, kept, added], proposals: [], approve: true,
    }))).conceptContract!;

    expect(saved.requirements.map((r) => [r.id, r.statement])).toEqual([
      ["R01", "The car is a BMW."],
      ["R02", "The husband and wife stay seated inside the car."],
      ["R03", "A passerby chats through the open side window."],
      ["R04", "The roof stays intact."],
    ]);
    expect(saved).toMatchObject({ approval: "approved", revision: 1 });
  });

  it("moves to a new revision only when approved requirements change", async () => {
    const { id, contract, panel } = await found();
    await saveConceptContract(id, panel({ approve: true }));

    const withdrawn = await saveConceptContract(id, panel());
    expect(withdrawn.conceptContract).toMatchObject({ approval: "draft", revision: 1 });
    expect(withdrawn.history?.at(-1)?.action).toBe("concept_contract.withdrawn");
    expect((await saveConceptContract(id, panel({ approve: true }))).conceptContract!.revision).toBe(1);

    const changed = await saveConceptContract(id, panel({ approve: true, requirements: contract.requirements.slice(0, 1) }));
    expect(changed.conceptContract!.revision).toBe(2);
  });

  it("refuses an empty approval, a misquotation and a save while another run holds the project", async () => {
    const { id, contract, panel } = await found();
    await expect(saveConceptContract(id, panel({ requirements: [], approve: true })))
      .rejects.toThrow(/at least one requirement/);
    const misquoted: Requirement = {
      ...contract.requirements[0]!, source: { kind: "original_concept", quote: "their red sports car" },
    };
    await expect(saveConceptContract(id, panel({ requirements: [misquoted] }))).rejects.toThrow(/not in the concept/);

    let release!: () => void;
    const running = trackAgentRun(id, "storyboard", "Storyboard Artist", () =>
      new Promise<void>((resolve) => { release = resolve; }));
    await expect(saveConceptContract(id, panel({ approve: true }))).rejects.toThrow(/Wait for the current/);
    release();
    await running;
  });

  it("suggests ways to settle open items without touching the approval", async () => {
    const { id, contract, panel } = await found();
    const approved = (await saveConceptContract(id, panel({ approve: true }))).conceptContract!;
    const recorder = recordingProvider({
      concept_options: () => ({
        items: [
          {
            index: 0,
            options: [
              { kind: "relationship", statement: "The BMW is painted deep blue.", strength: "soft" },
              { kind: "state", statement: " The  BMW is painted deep blue. ", strength: "soft" },
              { kind: "entity", statement: "The car is a BMW.", strength: "hard" },
            ],
          },
          { index: 1, settledBy: ["r02", "R99"], options: [{ kind: "state", statement: "It is day.", strength: "soft" }] },
          { index: 7, options: [{ kind: "state", statement: "Nothing asked for this.", strength: "soft" }] },
        ],
      }),
    });
    live.provider = recorder.provider;

    const record = await suggestRequirementOptions(id, {
      items: [
        { list: "flexible", item: "the paint colour" },
        { list: "questions", item: "Is it day or night?" },
        { list: "questions", item: "Not an open item" },
      ],
    });

    const after = record.conceptContract!;
    // Matched by number; repeats of a requirement or of each other dropped; a
    // relationship without its relation is a state; unknown ids are ignored.
    expect(after.suggestions).toEqual([
      {
        list: "flexible", item: "the paint colour", settledBy: [],
        options: [{ kind: "state", statement: "The BMW is painted deep blue.", strength: "soft" }],
      },
      { list: "questions", item: "Is it day or night?", settledBy: ["R02"], options: [] },
    ]);
    expect(after).toMatchObject({ approval: "approved", revision: approved.revision, approvedAt: approved.approvedAt });
    expect(recorder.calls[0]!.payload).toMatchObject({
      openItems: [
        { index: 0, kind: "flexible", text: "the paint colour" },
        { index: 1, kind: "question", text: "Is it day or night?" },
      ],
      requirements: contract.requirements.map((r) => ({ id: r.id, statement: r.statement, strength: r.strength })),
    });
    expect(latestExecution(record.executions, "concept_options")?.source).toBe("llm");

    // Settling an item by adopting a suggestion takes its suggestions with it.
    live.provider = null;
    const adopted: Requirement = {
      id: "", kind: "state", statement: "The BMW is painted deep blue.", strength: "soft",
      source: { kind: "user_approved" }, entityIds: [], observable: "when_in_shot",
    };
    const saved = (await saveConceptContract(id, panel({
      requirements: [...contract.requirements, adopted], flexible: [], approve: true,
    }))).conceptContract!;
    expect(saved.suggestions.map((s) => s.item)).toEqual(["Is it day or night?"]);
    expect(saved.revision).toBe(approved.revision + 1);
  });

  it("asks for a planning model before suggesting anything", async () => {
    const { id } = await found();
    await expect(suggestRequirementOptions(id, { items: [{ list: "flexible", item: "the paint colour" }] }))
      .rejects.toThrow(/planning model/);
  });

  it("is followed by the planners once approved", async () => {
    const { id, panel } = await found();
    await saveConceptContract(id, panel({ approve: true }));
    const { project: stored } = await getProjectRecord(id);
    const watched = recordingProvider({ storyboard: () => storyboardAnswer(stored) });
    live.provider = watched.provider;

    const boarded = await generateStoryboard(id);

    const architect = watched.calls.find((c) => c.agent === "story_architect")!;
    expect(architect.payload?.conceptRequirements).toMatchObject({
      adherence: "strict",
      requirements: [{ id: "R01", statement: "The car is a BMW." }, { id: "R02" }],
    });
    expect(boarded.storyPlan?.writtenAgainst?.contractRevision).toBe(1);
  });
});
