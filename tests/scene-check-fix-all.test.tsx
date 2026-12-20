import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SceneCheckFixAll } from "@/components/storyboard/scene-check-fix-all";
import type { SceneChecksApi } from "@/components/storyboard/use-scene-checks";
import type { SceneCheck, SceneFinding } from "@/lib/schemas/scene-check";
import type { Scene } from "@/lib/schemas/storyboard";

const finding = (id: string, severity: SceneFinding["severity"], extra: Partial<SceneFinding> = {}): SceneFinding => ({
  id, code: "act_not_shown", category: "action", severity, certainty: "likely", origin: "vision",
  field: "endImage", evidence: [], explanation: `Finding ${id}.`, ...extra,
});

const check = (findings: SceneFinding[], inputHash = "h"): SceneCheck => ({
  depth: "keyframes", checkedAt: "2026-12-19T00:00:00Z", inputHash, mode: "text+vision", coverage: "complete", findings,
});

const scene = (n: number) => ({ id: `s${n}`, sceneNumber: n }) as Scene;

function api(fixAll = vi.fn()): SceneChecksApi {
  const status = (hash: string) => ({
    quick: "not_checked", deep: "not_checked", keyframes: "issues",
    currentHash: { quick: "q", deep: "d", keyframes: hash },
    fixesApplied: { quick: false, deep: false, keyframes: false },
  }) as const;
  return {
    data: {
      checks: {
        s1: { keyframes: check([finding("a", "warning"), finding("b", "error"), finding("done", "warning", { fixed: { at: "x" } })]) },
        s2: { keyframes: check([finding("c", "warning"), finding("note", "info")]) },
        // Edited since its check: nothing in it can be fixed.
        s3: { keyframes: check([finding("stale", "error")], "old") },
      },
      status: { s1: status("h"), s2: status("h"), s3: status("new") },
      progress: { entries: [], active: false, remaining: 0 },
      fixRun: null,
    },
    error: null,
    fixAll,
  } as unknown as SceneChecksApi;
}

describe("SceneCheckFixAll", () => {
  it("lists only the findings still open on current checks, and fixes the whole selection at once", () => {
    const fixAll = vi.fn();
    render(
      <SceneCheckFixAll scenes={[scene(1), scene(2), scene(3)]} checks={api(fixAll)} rendersKeyframes checksAutomatically={false} />,
    );

    expect(screen.getByText("3 open in 2 scenes")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("fix-all-select-all"));
    fireEvent.click(screen.getByTestId("fix-all-start"));

    expect(fixAll).toHaveBeenCalledWith(
      [
        { sceneId: "s1", depth: "keyframes", findingId: "a" },
        { sceneId: "s1", depth: "keyframes", findingId: "b" },
        { sceneId: "s2", depth: "keyframes", findingId: "c" },
      ],
      { rerender: true, recheck: true },
    );
  });

  it("picks errors only, and leaves re-rendering out when asked", () => {
    const fixAll = vi.fn();
    render(<SceneCheckFixAll scenes={[scene(1), scene(2)]} checks={api(fixAll)} rendersKeyframes checksAutomatically />);

    fireEvent.click(screen.getByText("Errors only"));
    fireEvent.click(screen.getByTestId("fix-all-rerender"));
    expect(screen.getByTestId("fix-all-start")).toHaveTextContent("Fix 1 issue");
    fireEvent.click(screen.getByTestId("fix-all-start"));

    expect(fixAll).toHaveBeenCalledWith([{ sceneId: "s1", depth: "keyframes", findingId: "b" }], { rerender: false, recheck: true });
  });
});
