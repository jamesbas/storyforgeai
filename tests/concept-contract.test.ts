import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  contractIssues,
  type ConceptContract,
  type ContractIssueCode,
} from "@/lib/schemas/concept-contract";
import { projectRecordSchema } from "@/lib/schemas/storyboard";
import { planningProject } from "@/lib/agents/creative-context";
import { createProject, getProjectRecord } from "@/lib/services/project-service";
import { BMW_CONCEPT, bmwContract, bmwProject } from "@/tests/fixtures/concept-drift-bmw";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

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
