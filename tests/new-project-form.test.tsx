import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewProjectForm } from "@/components/intake/new-project-form";
import { MAX_CONCEPT_CHARACTERS } from "@/lib/types";

describe("NewProjectForm", () => {
  it("renders the concept field and submit button", () => {
    render(<NewProjectForm onSubmit={vi.fn()} />);
    expect(screen.getByLabelText(/concept/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create storyboard/i })).toBeInTheDocument();
  });

  it("submits captured values", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<NewProjectForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/concept/i), "A robot paints a sunset.");
    await user.click(screen.getByRole("button", { name: /create storyboard/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const values = onSubmit.mock.calls[0]![0];
    expect(values.concept).toBe("A robot paints a sunset.");
    expect(values.requestedDurationSeconds).toBe(60);
    expect(values.aspectRatio).toBe("16:9");
    // Unchecked now means a silent film, so a project speaks unless asked not to.
    expect(values.dialogueRequired).toBe(true);
    expect(values.dialogueDepth).toBe("auto");
    // No suggestion was accepted, so the concept is all the user's own.
    expect(values.typedConcept).toBeUndefined();
    // Finding the concept's requirements is left for the user to ask for.
    expect(onSubmit.mock.calls[0]![2]).toEqual({ findRequirements: false });
  });

  it("finds the requirements straight away when asked to", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<NewProjectForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/concept/i), "A robot paints a sunset.");
    await user.click(screen.getByRole("checkbox", { name: /list the facts the film must keep/i }));
    await user.click(screen.getByRole("button", { name: /create storyboard/i }));

    expect(onSubmit.mock.calls[0]![2]).toEqual({ findRequirements: true });
  });

  it("offers a dialogue depth only while dialogue is on, and sends the choice", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<NewProjectForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/concept/i), "Two rivals argue on a rooftop.");
    await user.selectOptions(screen.getByLabelText("Dialogue depth"), "full");
    await user.click(screen.getByRole("button", { name: /create storyboard/i }));
    expect(onSubmit.mock.calls[0]![0].dialogueDepth).toBe("full");

    await user.click(screen.getByRole("checkbox", { name: "Dialogue" }));
    expect(screen.queryByLabelText("Dialogue depth")).not.toBeInTheDocument();
  });

  it("disables the button while submitting", () => {
    render(<NewProjectForm onSubmit={vi.fn()} submitting />);
    expect(screen.getByRole("button", { name: /creating/i })).toBeDisabled();
  });

  /**
   * The upload route is keyed by project id, so reference images cannot be sent
   * until the project exists. The form stages them and hands them over.
   */
  it("stages reference images and passes them alongside the values", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<NewProjectForm onSubmit={onSubmit} />);

    const file = new File(["x"], "set.png", { type: "image/png" });
    await user.upload(screen.getByLabelText(/reference images/i), file);
    await user.type(screen.getByLabelText(/concept/i), "A robot paints a sunset.");
    await user.click(screen.getByRole("button", { name: /create storyboard/i }));

    const references = onSubmit.mock.calls[0]![1];
    expect(references).toHaveLength(1);
    expect(references[0].name).toBe("set.png");
  });

  it("passes an empty list when no references were chosen", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<NewProjectForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/concept/i), "A robot paints a sunset.");
    await user.click(screen.getByRole("button", { name: /create storyboard/i }));

    expect(onSubmit.mock.calls[0]![1]).toEqual([]);
  });

  /**
   * The limit used to be knowable only by tripping it, and the screen then said
   * "Validation failed" without naming the field. A pasted treatment could be
   * refused with nothing on the page explaining why.
   */
  describe("concept length", () => {
    it("counts the concept against the limit", async () => {
      const user = userEvent.setup();
      render(<NewProjectForm onSubmit={vi.fn()} />);

      await user.type(screen.getByLabelText(/concept/i), "A robot.");
      expect(screen.getByTestId("concept-length")).toHaveTextContent(
        `8 / ${MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters`,
      );
    });

    it("refuses to submit an over-long concept and says so", () => {
      render(<NewProjectForm onSubmit={vi.fn()} />);

      fireEvent.change(screen.getByLabelText(/concept/i), {
        target: { value: "x".repeat(MAX_CONCEPT_CHARACTERS + 1) },
      });

      expect(screen.getByTestId("concept-length")).toHaveTextContent(/too long/i);
      expect(screen.getByRole("button", { name: /create storyboard/i })).toBeDisabled();
      expect(screen.getByRole("button", { name: /expand with ai/i })).toBeDisabled();
    });
  });

  /**
   * A blank concept used to disable the helper outright, so pictures alone
   * could never become a story. With images attached it now offers to write one.
   */
  describe("writing a concept from images", () => {
    it("offers it only once images are attached to a blank concept", async () => {
      const user = userEvent.setup();
      render(<NewProjectForm onSubmit={vi.fn()} />);

      expect(screen.getByRole("button", { name: /expand with ai/i })).toBeDisabled();

      await user.upload(
        screen.getByLabelText(/reference images/i),
        new File(["x"], "pier.png", { type: "image/png" }),
      );
      expect(screen.getByRole("button", { name: /write from images/i })).toBeEnabled();

      await user.type(screen.getByLabelText(/concept/i), "A pier at night.");
      expect(screen.getByRole("button", { name: /expand with ai/i })).toBeEnabled();
    });

    it("sends the images with a blank concept and says what the suggestion came from", async () => {
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
        url === "/api/concept/enhance"
          ? new Response(
              JSON.stringify({
                concept: "A story found in the pictures.",
                imagesRead: 1,
                imagesSupplied: 1,
                visionAvailable: true,
                fromImagesOnly: true,
              }),
              { status: 200 },
            )
          : new Response("{}", { status: 404 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      try {
        const user = userEvent.setup();
        render(<NewProjectForm onSubmit={vi.fn()} />);

        await user.upload(
          screen.getByLabelText(/reference images/i),
          new File(["x"], "pier.png", { type: "image/png" }),
        );
        await user.click(screen.getByRole("button", { name: /write from images/i }));

        const call = fetchMock.mock.calls.find(([url]) => url === "/api/concept/enhance")!;
        const body = call[1]!.body as FormData;
        expect(body.get("concept")).toBe("");
        expect(body.getAll("images")).toHaveLength(1);
        expect(await screen.findByTestId("concept-suggestion")).toHaveTextContent(
          "A story found in the pictures.",
        );
        expect(screen.getByTestId("concept-enhance-status")).toHaveTextContent(
          /from 1 reference image alone/,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  /**
   * "Use this" replaces the text in the box. What was typed before it goes with
   * the project, so a later check can tell the user's words from the model's.
   */
  describe("keeping the concept as typed", () => {
    function suggesting(...concepts: string[]) {
      const queue = [...concepts];
      vi.stubGlobal("fetch", vi.fn(async (url: string) =>
        url === "/api/concept/enhance"
          ? new Response(JSON.stringify({ concept: queue.shift() }), { status: 200 })
          : new Response("{}", { status: 404 })));
    }
    afterEach(() => vi.unstubAllGlobals());

    async function accept(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: /expand with ai/i }));
      await user.click(await screen.findByRole("button", { name: "Use this" }));
    }

    it("sends the first typed text however many suggestions were accepted", async () => {
      suggesting("A fuller version.", "An even fuller version.");
      const onSubmit = vi.fn();
      const user = userEvent.setup();
      render(<NewProjectForm onSubmit={onSubmit} />);

      await user.type(screen.getByLabelText(/concept/i), "A couple in a parked car.");
      await accept(user);
      await accept(user);
      await user.click(screen.getByRole("button", { name: /create storyboard/i }));

      const values = onSubmit.mock.calls[0]![0];
      expect(values.concept).toBe("An even fuller version.");
      expect(values.typedConcept).toBe("A couple in a parked car.");
    });

    it("treats a cleared box as starting again", async () => {
      suggesting("A fuller version.");
      const onSubmit = vi.fn();
      const user = userEvent.setup();
      render(<NewProjectForm onSubmit={onSubmit} />);

      const box = screen.getByLabelText(/concept/i);
      await user.type(box, "A couple in a parked car.");
      await accept(user);
      await user.clear(box);
      await user.type(box, "A lighthouse in a storm.");
      await user.click(screen.getByRole("button", { name: /create storyboard/i }));

      const values = onSubmit.mock.calls[0]![0];
      expect(values.concept).toBe("A lighthouse in a storm.");
      expect(values.typedConcept).toBeUndefined();
    });
  });
});
