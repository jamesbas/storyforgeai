import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contractIssues,
  revisedContract,
  type ConceptContract,
  type ContractIssueCode,
} from "@/lib/schemas/concept-contract";
import { contractFromExtraction, type ConceptExtraction } from "@/lib/agents/concept-contract-agent";
import { projectRecordSchema } from "@/lib/schemas/storyboard";
import { planningProject } from "@/lib/agents/creative-context";
import { createProject, getProjectRecord } from "@/lib/services/project-service";
import { BMW_CONCEPT, bmwContract, bmwProject } from "@/tests/fixtures/concept-drift-bmw";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * What the reader proposed is only a claim until the text bears it out. These
 * pin the rule that decides what becomes a requirement, a proposal or nothing.
 */
describe("keeping what the concept's words support", () => {
  const typed = "A couple sit inside their parked BMW at the park.";
  const saved = `${typed} A street musician plays beside the car.`;
  const extraction: ConceptExtraction = {
    entities: [
      { id: "Car 1", kind: "vehicle", label: "their BMW", aliases: ["BMW", "BMW"], parentId: "lot-9", attributes: [{ name: "make", value: "BMW" }] },
      { id: "car-1", kind: "vehicle", label: "a duplicate", aliases: [] },
      { id: "couple", kind: "group", label: "the couple", aliases: ["couple"], parentId: "park" },
      { id: "park", kind: "location", label: "the park", aliases: ["park"], parentId: "couple" },
    ],
    requirements: [
      { kind: "entity", statement: "The car is a BMW.", strength: "hard", quote: "Their Parked  BMW", entityIds: ["Car 1", "ghost"] },
      { kind: "relationship", statement: "The couple sit inside the car.", strength: "hard", quote: "sit inside", entityIds: ["couple"], relation: { subject: "couple", predicate: "seated_in", object: "van-1" } },
      { kind: "event", statement: "A street musician plays beside the car.", strength: "soft", quote: "A street musician plays beside the car", entityIds: [] },
      { kind: "state", statement: "The car is red.", strength: "hard", quote: "their red car", entityIds: [] },
    ],
    flexible: ["paint colour", "Paint colour", " "],
    questions: ["Is it day or night?"],
  };

  it("makes requirements of the typed words, proposals of the suggestion's, and drops the rest", () => {
    const found = contractFromExtraction(extraction, { typed, saved });

    expect(found.requirements.map((r) => [r.id, r.statement, r.source.kind])).toEqual([
      ["R01", "The car is a BMW.", "original_concept"],
      ["R02", "The couple sit inside the car.", "original_concept"],
    ]);
    expect(found.proposals.map((r) => [r.id, r.source.kind])).toEqual([["R03", "accepted_suggestion"]]);
    expect(found.dropped).toBe(1);
    expect(found.flexible).toEqual(["paint colour"]);
    expect(found.questions).toEqual(["Is it day or night?"]);
  });

  it("removes references that lead nowhere, so the contract it makes is sound", () => {
    const found = contractFromExtraction(extraction, { typed, saved });

    expect(found.entities.map((e) => e.id)).toEqual(["car-1", "couple", "park"]);
    expect(found.entities[0]).toMatchObject({ aliases: ["BMW"], attributes: { make: "BMW" } });
    expect(found.entities[0]!.parentId).toBeUndefined();
    expect(found.requirements[0]!.entityIds).toEqual(["car-1"]);
    // Its relation named a van nobody listed, so what is left is a plain state.
    expect(found.requirements[1]).toMatchObject({ kind: "state" });
    expect(found.requirements[1]!.relation).toBeUndefined();

    const { dropped: _dropped, ...lists } = found;
    const contract = bmwContract({ originalConcept: typed, ...lists });
    expect(contractIssues(contract)).toEqual([]);
  });

  it("treats everything as the user's own when no suggestion was accepted", () => {
    const found = contractFromExtraction(extraction, { typed: saved, saved });
    expect(found.proposals).toEqual([]);
    expect(found.requirements).toHaveLength(3);
  });
});

/**
 * The revision names approved content, and an arc records the one it was
 * planned to — so it must move exactly when approved content changes.
 */
describe("the revision a save leaves the contract at", () => {
  const at = "2026-12-14T00:00:00.000Z";
  const content = (contract: ConceptContract) => ({
    adherence: contract.adherence, requirements: contract.requirements, proposals: contract.proposals,
    flexible: contract.flexible, questions: contract.questions, entities: contract.entities,
  });

  it("keeps it for the same content, approved again or withdrawn and restored", () => {
    const approved = bmwContract({ revision: 3 });
    const again = revisedContract(approved, content(approved), true, at);
    expect([again.revision, again.approvedAt]).toEqual([3, approved.approvedAt]);

    const withdrawn = revisedContract(approved, content(approved), false, at);
    expect([withdrawn.approval, withdrawn.revision, withdrawn.approvedAt]).toEqual(["draft", 3, approved.approvedAt]);
    expect(revisedContract(withdrawn, content(withdrawn), true, at).revision).toBe(3);
  });

  it("moves it on when approved content changes, and forgets the old approval", () => {
    const approved = bmwContract({ revision: 3 });
    const changed = { ...content(approved), adherence: "balanced" as const };

    const draft = revisedContract(approved, changed, false, at);
    expect([draft.approval, draft.revision, draft.approvedAt]).toEqual(["draft", 4, undefined]);
    const reapproved = revisedContract(approved, changed, true, at);
    expect([reapproved.revision, reapproved.approvedAt]).toEqual([4, at]);
  });

  it("does not move it for changes to a draft nobody approved", () => {
    const draft = bmwContract({ approval: "draft", approvedAt: undefined });
    const edited = revisedContract(draft, { ...content(draft), questions: ["Day or night?"] }, false, at);
    expect(edited.revision).toBe(1);
    expect(revisedContract(edited, content(edited), true, at)).toMatchObject({ revision: 1, approvedAt: at });
  });
});

describe("checking a concept contract before it is saved", () => {
  it("finds nothing wrong with a sound contract, whatever the quote's case and spacing", () => {
    const contract = bmwContract();
    expect(contractIssues(contract)).toEqual([]);
    contract.requirements[0]!.source.quote = "Their  parked\nBMW";
    expect(contractIssues(contract)).toEqual([]);
  });

  const broken: [string, (c: ConceptContract) => void, ContractIssueCode][] = [
    ["a quotation that is not in the concept", (c) => { c.requirements[0]!.source.quote = "their parked sports car"; }, "quote_not_in_concept"],
    ["a concept requirement that quotes nothing", (c) => { delete c.requirements[0]!.source.quote; }, "quote_missing"],
    ["a malformed requirement id", (c) => { c.requirements[0]!.id = "1"; }, "requirement_id_format"],
    ["a requirement id used twice", (c) => { c.requirements[1]!.id = "R01"; }, "duplicate_requirement_id"],
    ["an entity id used twice", (c) => { c.entities[1]!.id = "park-1"; }, "duplicate_entity_id"],
    ["a requirement naming no entity", (c) => { c.requirements[0]!.entityIds = ["car-2"]; }, "unknown_entity"],
    ["a relation to no entity", (c) => { c.requirements[1]!.relation!.object = "van-1"; }, "unknown_entity"],
    ["a relationship with no relation", (c) => { delete c.requirements[1]!.relation; }, "relation_missing"],
    ["a location inside nothing", (c) => { c.entities[0]!.parentId = "city-1"; }, "unknown_parent"],
    ["a location inside itself", (c) => { c.entities[0]!.parentId = "car-1"; }, "parent_cycle"],
    ["an approval with no date", (c) => { delete c.approvedAt; }, "approved_without_timestamp"],
    ["a proposal reusing a requirement's id", (c) => {
      c.proposals.push({ ...c.requirements[0]!, source: { kind: "accepted_suggestion", quote: "a street musician" } });
    }, "duplicate_requirement_id"],
    ["a suggestion's claim that quotes nothing", (c) => {
      c.proposals.push({ ...c.requirements[0]!, id: "R09", source: { kind: "accepted_suggestion" } });
    }, "quote_missing"],
  ];
  it.each(broken)("reports %s", (_label, breakIt, code) => {
    const contract = bmwContract();
    breakIt(contract);
    expect(contractIssues(contract).map((issue) => issue.code)).toContain(code);
  });

  /**
   * A record that fails its schema is skipped on load, so a broken rule must
   * never be able to make a project disappear. The rules are for writing.
   */
  it("never stops a project loading", () => {
    const contract = bmwContract();
    contract.requirements[0]!.source.quote = "nothing like the concept";
    const record = { project: bmwProject(), conceptContract: contract };
    expect(contractIssues(contract)).not.toEqual([]);
    expect(projectRecordSchema.safeParse(record).success).toBe(true);
  });
});

/**
 * Accepting an Expand with AI suggestion replaces the text in the box, and the
 * typed original used to go nowhere. It is recorded on the record — never on
 * the project, which every planning agent receives.
 */
describe("recording the concept as typed", () => {
  it("records the concept itself when no suggestion was accepted", async () => {
    const project = await createProject({ concept: BMW_CONCEPT, requestedDurationSeconds: 20 });
    const record = await getProjectRecord(project.id);

    expect(record.conceptOrigin).toEqual({
      typed: BMW_CONCEPT, typedHash: sha256(BMW_CONCEPT), recordedAt: project.createdAt,
    });
  });

  it("records what was typed before an accepted expansion, and keeps it from the planners", async () => {
    const typed = "A couple chats with passersby from their parked BMW.";
    const project = await createProject({
      concept: BMW_CONCEPT, typedConcept: typed, requestedDurationSeconds: 20,
    });
    const record = await getProjectRecord(project.id);

    expect(record.project.concept).toBe(BMW_CONCEPT);
    expect(record.conceptOrigin?.typed).toBe(typed);
    expect(record.conceptOrigin?.typedHash).toBe(sha256(typed));
    expect(JSON.stringify(planningProject(record.project))).not.toContain(typed);
  });

  it("records a blank original when the concept was written from images alone", async () => {
    const project = await createProject({ concept: BMW_CONCEPT, typedConcept: "", requestedDurationSeconds: 20 });
    expect((await getProjectRecord(project.id)).conceptOrigin?.typed).toBe("");
  });
});
