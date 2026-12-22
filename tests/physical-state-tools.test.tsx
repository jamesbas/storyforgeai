import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PhysicalStateTools } from "@/components/storyboard/physical-state-tools";
import { SceneCheckPanel } from "@/components/storyboard/scene-check-panel";
import type { SceneCheck } from "@/lib/schemas/scene-check";
import type { Scene } from "@/lib/schemas/storyboard";
import { warehouseDrafts, warehouseProject } from "@/tests/fixtures/physics-warehouse";
import { warehouseStates } from "@/tests/fixtures/scene-state";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const scenes = warehouseDrafts(warehouseProject()) as Scene[];
const states = warehouseStates(scenes);

describe("reading every card at once", () => {
  it("says how many are unread, reads them, and says the prompts were left alone", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ record: { project: { id: "p1" } }, read: 1, missed: [2] })));
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn();
    render(<PhysicalStateTools projectId="p1" scenes={scenes} onSaved={onSaved} />);
    expect(screen.getByText("2 of 2 cards not read yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Read all cards" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/scene-states", { method: "POST" });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Read 1 card. Your prompts were not changed. The model gave nothing usable for scene 2"));
    expect(onSaved).toHaveBeenCalledWith({ project: { id: "p1" } });
  });

  it("offers nothing once all are read, and says why it is waiting while something else runs", () => {
    const { rerender } = render(<PhysicalStateTools projectId="p1" scenes={scenes} states={states} onSaved={vi.fn()} />);
    expect(screen.getByText("every card is read")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<PhysicalStateTools projectId="p1" scenes={scenes} disabled onSaved={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Read all cards" })).toBeDisabled();
    expect(screen.getByText("Available when the current run finishes.")).toBeInTheDocument();
  });

  it("points at a correction whose card has changed rather than counting it as unread", () => {
    const moved = scenes.map((scene, i) => (i === 1 ? { ...scene, actionDescription: "Nadia walks out." } : scene));
    render(<PhysicalStateTools projectId="p1" scenes={moved} onSaved={vi.fn()}
      states={{ ...states, [scenes[1]!.id]: { ...states[scenes[1]!.id]!, source: "user" } }} />);
    expect(screen.getByText("every card is read")).toBeInTheDocument();
    expect(screen.getByText(/Your correction on scene 2 is not used/)).toBeInTheDocument();
  });
});

describe("whether a check included the physical checks", () => {
  const check = (over: Partial<SceneCheck> = {}): SceneCheck => ({
    depth: "quick", checkedAt: "2026-12-22T19:00:00.000Z", inputHash: "h", mode: "text", coverage: "complete", findings: [], ...over,
  });
  const lost: SceneCheck["findings"][number] = {
    id: "rule:card:restraint_lost:Nadia", code: "restraint_lost", category: "continuity", severity: "warning", certainty: "likely",
    origin: "rule", field: "card", evidence: [], explanation: "Nadia is free.",
  };
  const show = (value: SceneCheck, physical?: "on" | "off" | "style") => render(
    <SceneCheckPanel projectId="p1" sceneId="s1" checks={{ quick: value }} status={{ quick: "issues", deep: "not_checked" }}
      physical={physical} onRun={vi.fn()} onAccept={vi.fn()} onApplied={vi.fn()} />);

  it.each([
    [check({ physical: "included" }), "on", "included — no problems found"],
    [check({ physical: "included", findings: [lost, { ...lost, id: "x", code: "identity_missing" }] }), "on", "included — 1 of the findings below"],
    [check({ physical: "nothing_recorded" }), "on", "nothing to check"],
    [check({ physical: "unread" }), "on", "not included, because this scene's card has no up-to-date reading"],
    [check(), "on", "not included in this result. Run the check again"],
    [check(), "off", "off for this project"],
    [check(), "style", "not used"],
  ] as const)("says so in one line (%#)", (value, setting, text) => {
    show(value, setting);
    expect(screen.getByTestId("scene-check-physical")).toHaveTextContent(text);
    expect(screen.queryAllByText("physical")).toHaveLength(value.findings.some((finding) => finding.code === "restraint_lost") ? 1 : 0);
  });
});