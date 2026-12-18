import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LeanAiCardRenderer } from "@/components/leanai/cards";

afterEach(cleanup);

describe("LeanAI adaptive cards", () => {
  it("locks pending actions and settles the choice on success", async () => {
    let resolve!: () => void;
    const action = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    render(
      <LeanAiCardRenderer
        onAction={action}
        card={{
          id: "choice",
          kind: "choice",
          prompt: "Select a route",
          options: [{ id: "standard", label: "Standard", recommended: true }],
          allowSkip: true,
        }}
      />,
    );
    const option = screen.getByRole("button", { name: "Standard Recommended" });
    fireEvent.click(option);
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith({
      type: "choose",
      optionId: "standard",
    });
    await act(async () => resolve());
    expect(screen.getByRole("status")).toHaveTextContent("Answered");
  });

  it("submits trimmed custom input via the form", async () => {
    const action = vi.fn();
    render(
      <LeanAiCardRenderer
        onAction={action}
        card={{
          id: "custom",
          kind: "choice",
          prompt: "What matters?",
          options: [],
          allowCustom: true,
        }}
      />,
    );
    fireEvent.change(screen.getByLabelText("Your answer"), {
      target: { value: "   Reduce waste   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit answer" }));
    expect(action).toHaveBeenCalledWith({
      type: "custom",
      text: "Reduce waste",
    });
    await screen.findByText("Answered");
  });

  it("walks through answer options and a custom answer without sending the prompts", async () => {
    const action = vi.fn();
    render(
      <LeanAiCardRenderer
        onAction={action}
        card={{
          id: "questions",
          kind: "questions",
          questions: [
            {
              id: "q1",
              prompt: "Which category?",
              field_key: "category_id",
              options: [{ label: "Safety", value: "unrendered-id" }],
              allow_custom: false,
            },
            {
              id: "q2",
              prompt: "What have you noticed?",
              field_key: "problem_or_opportunity",
              options: [],
              allow_custom: true,
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("Step 1 of 2")).toBeVisible();
    expect(screen.queryByText("unrendered-id")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Safety" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(screen.getByLabelText("Your answer"), {
      target: { value: "Trip hazard" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Safety" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByLabelText("Your answer")).toHaveValue("Trip hazard");
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(action).toHaveBeenCalledExactlyOnceWith({
      type: "answer-questions",
      answers: [{ text: "Safety", optionIndex: 0 }, { text: "Trip hazard" }],
    });
    await screen.findByText("Answered");
  });

  it("renders proposal diffs and restores actions after failure", async () => {
    const action = vi
      .fn()
      .mockRejectedValueOnce(new Error("failed"))
      .mockResolvedValueOnce(undefined);
    render(
      <LeanAiCardRenderer
        onAction={action}
        card={{
          id: "proposal",
          kind: "proposal",
          title: "Proposed change",
          target: "Example",
          rows: [{ label: "Frequency", before: "Monthly", after: "Weekly" }],
        }}
      />,
    );
    expect(screen.getByText("After: Weekly")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    fireEvent.click(screen.getByRole("button", { name: "Request tweak" }));
    expect(action).toHaveBeenLastCalledWith({ type: "request-tweak" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled(),
    );
  });

  it("lets keyboard users decline a proposal and shows its settled state", async () => {
    const onAction = vi.fn();
    render(
      <LeanAiCardRenderer
        onAction={onAction}
        card={{
          id: "decline",
          kind: "proposal",
          title: "Example draft",
          target: "Form",
          rows: [{ label: "Name", value: "Line 1" }],
        }}
      />,
    );
    const decline = screen.getByRole("button", { name: "Decline" });
    decline.focus();
    expect(decline).toHaveFocus();
    expect(decline).toHaveAttribute("type", "button");
    // A native button delivers keyboard activation as a click with detail 0.
    fireEvent.click(decline, { detail: 0 });
    expect(await screen.findByText("Declined")).toBeVisible();
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ type: "decline" });
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
  });

  it("renders metrics but refuses non-app links", () => {
    render(
      <LeanAiCardRenderer
        onAction={vi.fn()}
        card={{
          id: "status",
          kind: "status",
          title: "Ready",
          metrics: [{ label: "Tasks", value: 2 }],
          link: { label: "Open", href: "javascript:alert(1)" },
        }}
      />,
    );
    expect(screen.getByText("Tasks")).toBeVisible();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
