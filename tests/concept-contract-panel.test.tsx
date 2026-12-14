import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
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

/** The canvas's part: hold the record and take back whatever the panel saves. */
function Canvas({ initial, projectId = "p1" }: { initial: ProjectRecord; projectId?: string }) {
  const [record, setRecord] = useState(initial);
  return <ConceptContractPanel projectId={projectId} record={record} locked={false} onRecord={setRecord} />;
}

const bodyOf = (fetchMock: ReturnType<typeof answering>, call: number) =>
  JSON.parse(String(fetchMock.mock.calls[call]![1]!.body)) as Record<string, unknown>;

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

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
    const user = userEvent.setup();
    const { unmount } = render(
      <ConceptContractPanel projectId="p1" record={recordWith(bmwContract())} locked={false} onRecord={vi.fn()} />,
    );
    expect(screen.getByTestId("concept-contract-state")).toHaveTextContent("followed by every planning agent");
    await user.click(screen.getByRole("button", { name: "Concept requirements" }));
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Withdraw approval" }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).approve).toBe(false);
    unmount();

    render(<ConceptContractPanel projectId="p1" record={recordWith(draft({ requirements: [] }))} locked={false} onRecord={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("closes to its summary once the lists it found are approved", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(recordWith(draft())), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(recordWith(bmwContract())), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Canvas initial={recordWith()} projectId="p3" />);

    await user.click(screen.getByRole("button", { name: "Find requirements" }));
    await user.click(await screen.findByRole("button", { name: "Approve" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Concept requirements" })).toHaveAttribute("aria-expanded", "false"));
    expect(screen.getByTestId("concept-contract-summary")).toHaveTextContent("3 requirements (2 hard)");
    expect(screen.getByTestId("concept-contract-status")).toHaveTextContent(
      "Approved. Every planning agent now follows these requirements.",
    );
  });

  it("closes an approved list to its summary, and remembers being opened", async () => {
    const user = userEvent.setup();
    const approved = recordWith(bmwContract({ questions: ["Is it day or night?"] }));
    const { unmount } = render(<ConceptContractPanel projectId="p2" record={approved} locked={false} onRecord={vi.fn()} />);

    const toggle = screen.getByRole("button", { name: "Concept requirements" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("concept-contract-summary")).toHaveTextContent("3 requirements (2 hard) · 1 worth settling");
    expect(screen.queryByRole("button", { name: "Withdraw approval" })).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Withdraw approval" })).toBeInTheDocument();
    unmount();

    render(<ConceptContractPanel projectId="p2" record={approved} locked={false} onRecord={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Concept requirements" })).toHaveAttribute("aria-expanded", "true");
  });

  it("suggests ways to settle open items, keeps unsaved edits, and adopts the one chosen", async () => {
    const open = draft({ flexible: ["the paint colour"], questions: ["Do they ever leave the car?"] });
    const fetchMock = answering(recordWith({
      ...open,
      suggestions: [
        {
          list: "flexible", item: "the paint colour", settledBy: [],
          options: [
            { kind: "state", statement: "The BMW is painted deep blue.", strength: "soft" },
            { kind: "state", statement: "The BMW is painted silver.", strength: "soft" },
          ],
        },
        { list: "questions", item: "Do they ever leave the car?", settledBy: ["R03"], options: [] },
      ],
    }));
    const user = userEvent.setup();
    render(<Canvas initial={recordWith(open)} />);

    await user.selectOptions(screen.getByRole("combobox", { name: "How firmly Requirement R01 holds" }), "soft");
    await user.click(screen.getByRole("button", { name: "Suggest for all" }));

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/projects/p1/concept-contract/suggest");
    const asked = bodyOf(fetchMock, 0);
    expect(asked.items).toEqual([
      { list: "flexible", item: "the paint colour" },
      { list: "questions", item: "Do they ever leave the car?" },
    ]);
    // The edit not yet saved is what the suggestions must respect.
    expect(asked.requirements).toContainEqual({ id: "R01", statement: "The car is a BMW.", strength: "soft" });

    expect(await screen.findByText("The BMW is painted deep blue.")).toBeInTheDocument();
    expect(screen.getByTestId("concept-contract-status")).toHaveTextContent(
      "Suggestions are ready for 2 of 2 items; 1 is already settled by a requirement.",
    );
    expect(screen.getByText(/Already settled by R03/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "How firmly Requirement R01 holds" })).toHaveValue("soft");

    await user.selectOptions(screen.getByRole("combobox", { name: "How firmly suggestion 1 for “the paint colour” would hold" }), "hard");
    await user.click(screen.getByRole("button", { name: "Use suggestion 1 for “the paint colour”" }));
    expect(screen.getByRole("textbox", { name: "New requirement 4" })).toHaveValue("The BMW is painted deep blue.");
    expect(screen.queryByTestId("concept-flexible")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const saved = bodyOf(fetchMock, 1) as { requirements: Requirement[]; flexible: string[]; questions: string[] };
    expect(saved.requirements.at(-1)).toMatchObject({
      id: "", kind: "state", statement: "The BMW is painted deep blue.", strength: "hard", source: { kind: "user_approved" },
    });
    expect(saved.flexible).toEqual([]);
    expect(saved.questions).toEqual(["Do they ever leave the car?"]);
  });

  it("makes an open item a requirement to write by hand", async () => {
    render(<Canvas initial={recordWith(draft({ questions: ["Is it day or night?"] }))} />);

    await userEvent.setup().click(screen.getByRole("button", { name: "Make “Is it day or night?” a requirement" }));

    const made = screen.getByRole("textbox", { name: "New requirement 4" });
    expect(made).toHaveValue("Is it day or night?");
    expect(made).toHaveFocus();
    expect(screen.queryByTestId("concept-questions")).toBeNull();
  });

  it("says the saved concept counts as typed on a project from before it was kept", () => {
    render(<ConceptContractPanel projectId="p1" record={recordWith(undefined, false)} locked={false} onRecord={vi.fn()} />);
    expect(screen.getByText(/created before StoryForge kept the concept as you typed it/)).toBeInTheDocument();
  });

  it("shows the concept as typed, and as saved when a suggestion changed it", async () => {
    const record = {
      ...recordWith(draft()),
      conceptOrigin: { typed: "A couple waits in their parked car.", typedHash: "h", recordedAt: "now" },
    } as ProjectRecord;
    render(<ConceptContractPanel projectId="p4" record={record} locked={false} onRecord={vi.fn()} />);

    await userEvent.setup().click(screen.getByText("Your concept as typed"));
    const shown = screen.getByTestId("concept-as-typed");
    expect(shown).toHaveTextContent("A couple waits in their parked car.");
    expect(shown).toHaveTextContent("As saved, after the suggestion you accepted");
    expect(shown).toHaveTextContent(record.project.concept);
  });
});
