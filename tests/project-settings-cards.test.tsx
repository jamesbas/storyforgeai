import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSettings } from "@/components/settings/project-settings";
import type { ProjectRecord } from "@/lib/schemas/storyboard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const project = {
  id: "p1",
  title: "Mara at the window",
  concept: "Mara turns from the window.",
  requestedDurationSeconds: 60,
  segmentSeconds: 10,
  segmentCount: 6,
  generatedDurationSeconds: 60,
  finalTrimSeconds: 0,
  aspectRatio: "16:9",
  resolutionPreset: "draft",
  style: "Naturalistic",
  tone: "Quiet",
  creativeMode: "film_short",
  narrationRequired: false,
  dialogueRequired: false,
  musicRequired: false,
  sfxRequired: false,
  generationMode: "video_segments",
  modelStrategy: "auto",
  status: "draft",
  createdAt: "2026-12-23T00:00:00.000Z",
  updatedAt: "2026-12-23T00:00:00.000Z",
} as ProjectRecord["project"];

/** The page with a store behind it. `refuse` makes every save fail with that reason; `vision` is the model that is sent images. */
async function settings({ refuse, vision = "wangp/qwen" }: { refuse?: string; vision?: string } = {}) {
  let record = { project } as ProjectRecord;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/projects/p1/models" && init?.method === "PATCH") {
      if (refuse) return Response.json({ error: refuse }, { status: 500 });
      record = { ...record, project: { ...record.project, ...JSON.parse(String(init.body)) } };
      return Response.json(record);
    }
    if (url === "/api/projects/p1") return Response.json(record);
    if (url.startsWith("/api/wangp/models")) return Response.json({ models: [], total: 0, availabilityKnown: true });
    if (url.startsWith("/api/wangp/loras")) {
      return Response.json({
        supported: true, modelType: "m", directory: "m",
        loras: [{ name: "rain.safetensors", label: "Neon Rain", triggerWords: [], sizeMb: 72 }],
      });
    }
    if (url === "/api/characters") return Response.json({ characters: [] });
    if (url === "/api/settings/planning-model") return Response.json({ settings: { effectiveVisionModel: vision } });
    return Response.json({ status: { enabled: true, mode: "live", ok: true, url: "http://localhost/mcp" }, image: null, video: null });
  }));
  const user = userEvent.setup();
  render(<ProjectSettings projectId="p1" />);
  await screen.findByTestId("checks-section");
  return user;
}

const heading = (card: string) => within(screen.getByTestId(card)).getByRole("heading", { level: 2 }).closest("summary")!;

it("opens with every card shut, and says Saved on the card that changed and nowhere else", async () => {
  const user = await settings();
  const cards = ["story", "concept-images", "climax", "models", "output", "dialogue", "checks", "loras"].map((id) => `${id}-section`);
  for (const card of cards) expect(screen.getByTestId(card)).not.toHaveAttribute("open");

  await user.selectOptions(screen.getByTestId("physical-checks"), "flag");

  expect(await screen.findByTestId("settings-save-toast")).toHaveTextContent("Saved — Scene check");
  expect(cards.filter((card) => /Saved/.test(heading(card).textContent ?? ""))).toEqual(["checks-section"]);
});

it("keeps the story climax card open when saving it, and says what is still to be saved", async () => {
  const user = await settings();
  await user.click(heading("climax-section"));
  await user.type(screen.getByRole("textbox", { name: /Climax/ }), "Mara opens the door");
  expect(within(screen.getByTestId("climax-section")).getByText("Not saved yet")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Save climax" }));

  expect(await screen.findByTestId("settings-save-toast")).toHaveTextContent("Saved — Story climax");
  expect(screen.getByTestId("climax-section")).toHaveAttribute("open");
  expect(screen.queryByText("Not saved yet")).not.toBeInTheDocument();
});

it("saves a listed audience as it is picked, and wording of your own on its button", async () => {
  const user = await settings();
  await user.click(heading("story-section"));
  const card = within(screen.getByTestId("story-section"));
  // Made before the setting existed, so there is nothing to show as chosen.
  expect(card.getByRole("combobox", { name: "Audience" })).toHaveDisplayValue("Not set");
  await user.selectOptions(card.getByRole("combobox", { name: "Audience" }), "Families");
  expect(await screen.findByTestId("settings-save-toast")).toHaveTextContent("Saved — Story settings");
  expect(card.getByRole("combobox", { name: "Audience" })).toHaveDisplayValue("Families");

  // Not one of the list, so it is shown as it was typed.
  const own = card.getByRole("textbox", { name: "Tone (custom)" });
  expect(own).toHaveValue("Quiet");
  await user.clear(own);
  expect(card.getByRole("button", { name: "Save tone" })).toBeDisabled();
  // Passes through a listed value on the way, which must not take the box away.
  await user.type(own, "neutral but warm");
  expect(card.getByText("Not saved yet")).toBeInTheDocument();
  await user.click(card.getByRole("button", { name: "Save tone" }));
  await screen.findByTestId("settings-save-toast");
  expect(card.queryByText("Not saved yet")).not.toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => JSON.parse(String(init!.body))))
    .toEqual([{ audience: expect.any(String) }, { tone: "neutral but warm" }]);
});

it("goes back to the audience that is stored when a new one could not be saved", async () => {
  const user = await settings({ refuse: "The project file is locked." });
  await user.click(heading("story-section"));
  const audience = within(screen.getByTestId("story-section")).getByRole("combobox", { name: "Audience" });
  await user.selectOptions(audience, "Families");
  expect(await screen.findByRole("alert")).toHaveTextContent("Not saved — Story settings");
  expect(audience).toHaveDisplayValue("Not set");
});

it("says a change was not saved, and why", async () => {
  const user = await settings({ refuse: "The project file is locked." });
  await user.selectOptions(screen.getByTestId("physical-checks"), "flag");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Not saved — Scene check");
  expect(alert).toHaveTextContent("The project file is locked.");
  expect(heading("checks-section")).toHaveTextContent("Not saved");
});

it("keeps LoRAs picked but not yet saved when a setting on another card is saved", async () => {
  const user = await settings();
  const loras = within(screen.getByTestId("loras-section"));
  await user.selectOptions(await loras.findByLabelText("Add image LoRA"), "rain.safetensors");
  expect(heading("loras-section")).toHaveTextContent("Not saved yet");

  await user.selectOptions(screen.getByTestId("physical-checks"), "flag");
  await screen.findByTestId("settings-save-toast");

  expect(heading("loras-section")).toHaveTextContent("Not saved yet");
});

it("names the model that looks at images, and warns only when there is none", async () => {
  await settings();
  expect(await screen.findByTestId("vision-in-use")).toHaveTextContent("wangp/qwen");
  expect(screen.queryByTestId("no-vision-model")).not.toBeInTheDocument();
  cleanup();

  await settings({ vision: "" });
  expect(await screen.findByTestId("no-vision-model")).toBeInTheDocument();
  expect(screen.queryByTestId("vision-in-use")).not.toBeInTheDocument();
});

it("switches the QC agent on from its place among the other checks", async () => {
  const user = await settings();
  const qc = screen.getByRole("combobox", { name: "QC agent", hidden: true });
  await user.selectOptions(qc, "on");
  expect(await screen.findByTestId("settings-save-toast")).toHaveTextContent("Saved — Scene check");
  expect(qc).toHaveValue("on");
});
