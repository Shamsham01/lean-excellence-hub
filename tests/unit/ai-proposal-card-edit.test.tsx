import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AiProposalCard } from "@/components/problem-solving/ai-proposal-card";

afterEach(cleanup);

describe("AiProposalCard inline Edit", () => {
  it("opens an editor on the card and accepts the edited payload", () => {
    const onAccept = vi.fn();
    render(
      <AiProposalCard
        proposal={{
          id: "prop-1",
          proposal_type: "fishbone_cause",
          payload_json: { label: "Draft cause", category: "method" },
          human_explanation: "Draft",
        }}
        onAccept={onAccept}
        onReject={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("ai-proposal-edit"));
    const label = screen.getByTestId("ai-proposal-edit-label");
    expect((label as HTMLTextAreaElement).value).toBe("Draft cause");
    fireEvent.change(label, { target: { value: "Edited cause" } });
    fireEvent.click(screen.getByTestId("ai-proposal-save-accept"));

    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onAccept.mock.calls[0]?.[0].payload_json).toEqual({
      label: "Edited cause",
      category: "method",
    });
  });

  it("shows every why of a chain draft in the preview", () => {
    render(
      <AiProposalCard
        proposal={{
          id: "prop-2",
          proposal_type: "five_why_chain",
          payload_json: {
            extends_analysis_id: "148c4352-c9d2-4656-92a1-7610160b5144",
            steps: [{ label: "First new why" }, { label: "Second new why" }],
          },
          human_explanation: "Draft",
        }}
        onAccept={vi.fn()}
        onReject={vi.fn()}
      />,
    );
    const card = screen.getByTestId("ai-proposal-card");
    expect(card.textContent).toContain("Continues an existing chain");
    expect(card.textContent).toContain("1. First new why");
    expect(card.textContent).toContain("2. Second new why");
  });

  it("keeps Cancel from accepting anything", () => {
    const onAccept = vi.fn();
    render(
      <AiProposalCard
        proposal={{
          id: "prop-3",
          proposal_type: "problem_statement",
          payload_json: { statement: "Draft statement" },
          human_explanation: "Draft",
        }}
        onAccept={onAccept}
        onReject={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("ai-proposal-edit"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(onAccept).not.toHaveBeenCalled();
    expect(screen.getByTestId("ai-proposal-accept")).toBeTruthy();
  });
});

describe("hypothesis and first test card", () => {
  const proposal = {
    id: "prop-4",
    proposal_type: "hypothesis",
    payload_json: {
      statement: "Heat shifts the seal.",
      first_test: {
        test_question: "Does the seal move after heat soak?",
        expected_result: "The seal moves by 2 mm.",
        method: "Measurement / data",
      },
    },
    human_explanation:
      "For Why 3. Check how far the seal moves during a heat soak.",
  };

  it("displays and edits the hypothesis and its first test on one card", () => {
    const onAccept = vi.fn();
    render(
      <AiProposalCard
        proposal={proposal}
        onAccept={onAccept}
        onReject={vi.fn()}
      />,
    );
    expect(screen.getByText("Hypothesis and first test")).toBeVisible();
    expect(screen.getByText(/The seal moves by 2 mm/)).toBeVisible();
    expect(screen.getByText(/For Why 3/)).toBeVisible();

    fireEvent.click(screen.getByTestId("ai-proposal-edit"));
    const expected = screen.getByRole("textbox", { name: /Expected result/ });
    fireEvent.change(expected, {
      target: { value: "The seal moves by 2.5 mm." },
    });
    fireEvent.click(screen.getByTestId("ai-proposal-save-accept"));
    expect(onAccept).toHaveBeenCalledWith(
      expect.objectContaining({
        payload_json: {
          ...proposal.payload_json,
          first_test: {
            ...proposal.payload_json.first_test,
            expected_result: "The seal moves by 2.5 mm.",
          },
        },
      }),
    );
  });

  it("links a covered card to the existing test and hides acceptance", () => {
    const onAccept = vi.fn();
    render(
      <AiProposalCard
        proposal={{
          ...proposal,
          coveredBy: {
            kind: "hypothesis-test",
            id: "test-1",
            text: "Existing hot run check?",
          },
        }}
        onAccept={onAccept}
        onReject={vi.fn()}
      />,
    );
    expect(screen.getByText(/Already covered by:/)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Existing hot run check?" }),
    ).toHaveAttribute("href", "#hypothesis-test-test-1");
    expect(
      screen.queryByRole("button", { name: "Accept" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
  });
});
