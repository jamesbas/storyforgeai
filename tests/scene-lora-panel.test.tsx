import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SceneLoraPanel, mergeLoras } from "@/components/storyboard/scene-lora-panel";
import type { SceneLoraOverride } from "@/lib/schemas/lora";

// The real selector fetches the installed-LoRA catalogue on mount; the panel's
// own behaviour is the subject here.
vi.mock("@/components/settings/lora-selector", () => ({
  LoraSelector: ({ kind, value }: { kind: string; value: { name: string }[] }) => (
    <div data-testid={`selector-${kind}`}>{value.map((v) => v.name).join(",")}</div>
  ),
}));

const previous: SceneLoraOverride = {
  mode: "override",
  image: [{ name: "noir.safetensors", strength: 1 }],
  video: [{ name: "handheld.safetensors", strength: 0.8 }],
};

function open() {
  const details = screen.getByText("LoRAs").closest("details");
  if (details) details.open = true;
}

describe("SceneLoraPanel copy-previous option", () => {
  it("is hidden when the previous scene inherits", () => {
    render(<SceneLoraPanel projectId="p1" onSave={vi.fn()} />);
    open();
    expect(screen.queryByLabelText("Copy previous scene's LoRAs")).toBeNull();
  });

  it("is hidden when there is no previous scene override to copy", () => {
    render(
      <SceneLoraPanel
        projectId="p1"
        previousLoras={{ mode: "inherit", image: [], video: [] }}
        onSave={vi.fn()}
      />,
    );
    open();
    expect(screen.queryByLabelText("Copy previous scene's LoRAs")).toBeNull();
  });

  it("copies both kinds from the previous scene and saves as an override", async () => {
    const onSave = vi.fn();
    render(<SceneLoraPanel projectId="p1" previousLoras={previous} onSave={onSave} />);
    open();

    await userEvent.click(screen.getByLabelText("Copy previous scene's LoRAs"));

    expect(screen.getByTestId("selector-image")).toHaveTextContent("noir.safetensors");
    expect(screen.getByTestId("selector-video")).toHaveTextContent("handheld.safetensors");
    expect(screen.getByTestId("lora-copied-note")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Save scene LoRAs" }));
    expect(onSave).toHaveBeenCalledWith({
      mode: "override",
      image: previous.image,
      video: previous.video,
    });
  });

  it("snapshots the selection rather than sharing the previous scene's arrays", async () => {
    const onSave = vi.fn();
    render(<SceneLoraPanel projectId="p1" previousLoras={previous} onSave={onSave} />);
    open();

    await userEvent.click(screen.getByLabelText("Copy previous scene's LoRAs"));
    await userEvent.click(screen.getByRole("button", { name: "Save scene LoRAs" }));

    const saved = onSave.mock.calls[0][0] as SceneLoraOverride;
    expect(saved.image).not.toBe(previous.image);
    expect(saved.video).not.toBe(previous.video);
  });

  it("goes back to inheriting without keeping the copied selection", async () => {
    const onSave = vi.fn();
    render(<SceneLoraPanel projectId="p1" previousLoras={previous} onSave={onSave} />);
    open();

    await userEvent.click(screen.getByLabelText("Copy previous scene's LoRAs"));
    await userEvent.click(screen.getByLabelText("Use storyboard LoRAs"));
    await userEvent.click(screen.getByRole("button", { name: "Save scene LoRAs" }));

    expect(onSave.mock.calls[0][0]).toMatchObject({ mode: "inherit" });
  });
});

describe("SceneLoraPanel storyboard pull-in", () => {
  const storyboard = {
    image: [{ name: "noir.safetensors", strength: 1 }],
    video: [
      { name: "handheld.safetensors", strength: 0.8 },
      { name: "grain.safetensors", strength: 0.5 },
    ],
  };

  it("starts an override from the storyboard LoRAs instead of an empty list", async () => {
    const onSave = vi.fn();
    render(<SceneLoraPanel projectId="p1" storyboardLoras={storyboard} onSave={onSave} />);
    open();

    await userEvent.click(screen.getByLabelText("Override for this scene"));

    expect(screen.getByTestId("selector-image")).toHaveTextContent("noir.safetensors");
    expect(screen.getByTestId("selector-video")).toHaveTextContent("handheld.safetensors,grain.safetensors");
    expect(screen.getByTestId("lora-pulled-note")).toHaveTextContent("Pulled in 3 storyboard LoRAs");

    await userEvent.click(screen.getByRole("button", { name: "Save scene LoRAs" }));
    const saved = onSave.mock.calls[0][0] as SceneLoraOverride;
    expect(saved).toEqual({ mode: "override", ...storyboard });
    expect(saved.video).not.toBe(storyboard.video);
  });

  it("pulls in only what an existing override lacks, keeping its own strengths", async () => {
    const onSave = vi.fn();
    const own: SceneLoraOverride = {
      mode: "override",
      image: [],
      video: [
        { name: "grain.safetensors", strength: 0.9 },
        { name: "dolly.safetensors", strength: 1 },
      ],
    };
    render(<SceneLoraPanel projectId="p1" value={own} storyboardLoras={storyboard} onSave={onSave} />);
    open();

    await userEvent.click(screen.getByRole("button", { name: "Pull in storyboard LoRAs (3)" }));
    await userEvent.click(screen.getByRole("button", { name: "Save scene LoRAs" }));

    expect(onSave.mock.calls[0][0]).toEqual({
      mode: "override",
      image: [{ name: "noir.safetensors", strength: 1 }],
      video: [
        { name: "grain.safetensors", strength: 0.9 },
        { name: "dolly.safetensors", strength: 1 },
        { name: "handheld.safetensors", strength: 0.8 },
      ],
    });
  });

  it("stops at the per-model limit and says how many did not fit", () => {
    const full = Array.from({ length: 8 }, (_, i) => ({ name: `own-${i}.safetensors`, strength: 1 }));
    const { merged, skipped } = mergeLoras(full, storyboard.video);
    expect(merged).toHaveLength(8);
    expect(skipped).toBe(2);
  });

  it("offers no pull-in when the storyboard has no LoRAs", async () => {
    render(<SceneLoraPanel projectId="p1" storyboardLoras={{ image: [], video: [] }} onSave={vi.fn()} />);
    open();
    await userEvent.click(screen.getByLabelText("Override for this scene"));
    expect(screen.queryByRole("button", { name: /Pull in storyboard LoRAs/ })).toBeNull();
    expect(screen.getByTestId("selector-video")).toHaveTextContent("");
  });
});
