import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SceneStatePanel } from "@/components/storyboard/scene-state-panel";
import { warehouseDrafts, warehouseProject } from "@/tests/fixtures/physics-warehouse";
import { warehouseStates } from "@/tests/fixtures/scene-state";
import type { Scene } from "@/lib/schemas/storyboard";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const drafts = warehouseDrafts(warehouseProject());
const scene = drafts[1] as Scene;
const state = warehouseStates(drafts)[scene.id]!;
const open = () => { screen.getByTestId<HTMLDetailsElement>("scene-state").open = true; };

describe("the Physical state row", () => {
  it("says in one line who is held and who has what", () => {
    render(<SceneStatePanel scene={scene} projectId="p1" state={state} />);
    expect(screen.getByText("Nadia: held by handcuffs fixed to the iron ring \u00b7 brass key: Nadia")).toBeInTheDocument();
    expect(screen.queryByText("Edited by you")).toBeNull();
    expect(screen.queryByText("Card changed since")).toBeNull();
  });

  it("flags a correction whose card has changed", () => {
    render(<SceneStatePanel scene={{ ...scene, actionDescription: "Nadia walks away." }} projectId="p1" state={{ ...state, source: "user" }} />);
    expect(screen.getByText("Edited by you")).toBeInTheDocument();
    expect(screen.getByText("Card changed since")).toBeInTheDocument();
    expect(screen.getByText(/it is not being used\. Save it again/)).toBeInTheDocument();
  });

  it("saves a correction, treating a blank owner as unstated and leaving out unnamed rows", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ project: { id: "p1" } })));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<SceneStatePanel scene={scene} projectId="p1" state={state} />);
    open();
    const end = within(screen.getByTestId("scene-state-end"));
    await user.selectOptions(end.getAllByRole("combobox", { name: "Restraint" })[0]!, "free");
    await user.clear(end.getByRole("textbox", { name: "Who has it" }));
    await user.click(end.getByRole("button", { name: "Add object" }));
    await user.click(screen.getByRole("button", { name: "Save physical state" }));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/projects/p1/scenes/${scene.id}/state`);
    const body = JSON.parse(String(init.body));
    expect(init.method).toBe("PUT");
    expect(body.end.people[0].restraint.state).toBe("free");
    expect(body.end.objects).toEqual([{ ...state.end.objects[0], holder: "unstated" }]);
    expect(body.start).toEqual(state.start);
  });

  it("keeps an edit under way when the project is polled, and takes a new reading", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SceneStatePanel scene={scene} projectId="p1" state={state} />);
    open();
    const place = () => within(screen.getByTestId("scene-state-start")).getAllByRole("textbox", { name: "Place" })[0]!;
    await user.clear(place());
    await user.type(place(), "by the door");
    rerender(<SceneStatePanel scene={scene} projectId="p1" state={structuredClone(state)} />);
    expect(place()).toHaveValue("by the door");
    const next = structuredClone(state);
    next.start.people[0]!.place = "on the stage";
    rerender(<SceneStatePanel scene={scene} projectId="p1" state={next} />);
    expect(place()).toHaveValue("on the stage");
  });
});