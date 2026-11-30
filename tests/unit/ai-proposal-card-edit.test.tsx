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
