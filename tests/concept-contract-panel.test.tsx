import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConceptContractPanel } from "@/components/agentic-canvas/concept-contract-panel";
import type { ConceptContract, Requirement } from "@/lib/schemas/concept-contract";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { bmwContract, bmwProject } from "@/tests/fixtures/concept-drift-bmw";

/**
 * The review panel: the user, not the reader that proposed the lists, decides
 * what the planning agents are held to.
 */

const proposal: Requirement = {
  id: "R04", kind: "event", statement: "A passerby chats through the open side window.", strength: "soft",
  source: { kind: "accepted_suggestion", quote: "stops at the open side window" },
  entityIds: [], observable: "when_in_shot",
};

const draft = (overrides: Partial<ConceptContract> = {}) =>
  bmwContract({ approval: "draft", approvedAt: undefined, ...overrides });

function recordWith(contract?: ConceptContract, typedKnown = true): ProjectRecord {
  return {
    project: bmwProject(),
    ...(typedKnown ? { conceptOrigin: { typed: "typed", typedHash: "hash", recordedAt: "now" } } : {}),
    ...(contract ? { conceptContract: contract } : {}),
  } as ProjectRecord;
}

function answering(next: ProjectRecord) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify(next), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("the concept requirements panel", () => {
  it("offers to find requirements, and reports what was found", async () => {
    const found = recordWith(draft());
    const fetchMock = answering(found);
    const onRecord = vi.fn();
    render(<ConceptContractPanel projectId="p1" record={recordWith()} locked={false} onRecord={onRecord} />);
    expect(screen.getByTestId("concept-contract-state")).toHaveTextContent("Not found yet");

    await userEvent.setup().click(screen.getByRole("button", { name: "Find requirements" }));

    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/concept-contract/extract", { method: "POST" });
    expect(onRecord).toHaveBeenCalledWith(found);
    expect(await screen.findByTestId("concept-contract-status")).toHaveTextContent("Found 3 requirements");
  });

  it("finds them on arrival when the New Project form asked, but not while another run holds the project", async () => {
    const fetchMock = answering(recordWith(draft()));
    const { rerender } = render(
      <ConceptContractPanel projectId="p1" record={recordWith()} locked onRecord={vi.fn()} findOnLoad />,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Find requirements" })).toBeDisabled();

    rerender(<ConceptContractPanel projectId="p1" record={recordWith()} locked={false} onRecord={vi.fn()} findOnLoad />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("keeps a proposal and approves the lists as edited", async () => {
    const fetchMock = answering(recordWith(bmwContract()));
    const user = userEvent.setup();
    render(
      <ConceptContractPanel projectId="p1" record={recordWith(draft({ proposals: [proposal] }))} locked={false} onRecord={vi.fn()} />,
    );
    expect(screen.getByTestId("concept-contract-state")).toHaveTextContent("Draft — not applied yet");
    expect(screen.getByText("From your concept: “their parked BMW”")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep R04" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "How firmly Requirement R01 holds" }), "soft");
    await user.click(screen.getByRole("button", { name: "Approve" }));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/projects/p1/concept-contract");
    const body = JSON.parse(String(init!.body)) as { approve: boolean; proposals: unknown[]; requirements: Requirement[] };
    expect(body.approve).toBe(true);
    expect(body.proposals).toEqual([]);
    expect(body.requirements.map((r) => [r.id, r.strength, r.source.kind])).toEqual([
      ["R01", "soft", "original_concept"],
      ["R03", "hard", "original_concept"],
      ["R05", "soft", "original_concept"],
      ["R04", "soft", "user_approved"],
    ]);
  });

  it("lets an approval be withdrawn, and has nothing to approve without a requirement", async () => {
    const fetchMock = answering(recordWith(draft()));
    const { unmount } = render(
      <ConceptContractPanel projectId="p1" record={recordWith(bmwContract())} locked={false} onRecord={vi.fn()} />,
    );
    expect(screen.getByTestId("concept-contract-state")).toHaveTextContent("followed by every planning agent");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

    await userEvent.setup().click(screen.getByRole("button", { name: "Withdraw approval" }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).approve).toBe(false);
    unmount();

    render(<ConceptContractPanel projectId="p1" record={recordWith(draft({ requirements: [] }))} locked={false} onRecord={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("says the saved concept counts as typed on a project from before it was kept", () => {
    render(<ConceptContractPanel projectId="p1" record={recordWith(undefined, false)} locked={false} onRecord={vi.fn()} />);
    expect(screen.getByText(/created before StoryForge kept the concept as you typed it/)).toBeInTheDocument();
  });
});
