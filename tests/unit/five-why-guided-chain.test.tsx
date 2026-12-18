import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const startWhyChain = vi.fn();
const addWhyStep = vi.fn();
const updateWhyStep = vi.fn();
const removeWhyStep = vi.fn();
const deleteAnalysis = vi.fn();
const markWhyAsRootCauseCandidate = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/app/(platform)/platform/problem-solving/actions", () => ({
  startWhyChain: (...args: unknown[]) => startWhyChain(...args),
  addWhyStep: (...args: unknown[]) => addWhyStep(...args),
  updateWhyStep: (...args: unknown[]) => updateWhyStep(...args),
  removeWhyStep: (...args: unknown[]) => removeWhyStep(...args),
  deleteAnalysis: (...args: unknown[]) => deleteAnalysis(...args),
  markWhyAsRootCauseCandidate: (...args: unknown[]) =>
    markWhyAsRootCauseCandidate(...args),
}));

import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
} from "@/lib/problem-solving/types";

function analysis(
  id: string,
  title: string,
  createdAt: string,
): ProblemSolvingAnalysis {
  return {
    id,
    analysis_type: "five_whys",
    title,
    status: "active",
    created_at: createdAt,
    created_by_membership_id: "member-1",
  };
}

function node(
  overrides: Partial<ProblemSolvingAnalysisNode> &
    Pick<ProblemSolvingAnalysisNode, "id" | "analysis_id" | "label">,
): ProblemSolvingAnalysisNode {
  return {
    parent_node_id: null,
    sort_order: 0,
    created_at: "2026-11-30T14:00:00Z",
    ...overrides,
  } as ProblemSolvingAnalysisNode;
}

describe("FiveWhyGuidedChain", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders every five_whys chain and a start-another control", async () => {
    const { FiveWhyGuidedChain } =
      await import("@/components/problem-solving/guided/five-why-guided-chain");
    render(
      <FiveWhyGuidedChain
        caseId="case-1"
        canEdit
        analyses={[
          analysis("a1", "Preliminary why chain", "2026-11-30T14:00:00Z"),
          analysis("a2", "Second why chain", "2026-11-30T15:00:00Z"),
        ]}
        analysisNodes={[
          node({ id: "n1", analysis_id: "a1", label: "Why dough is wasted" }),
          node({
            id: "n2",
            analysis_id: "a2",
            label: "Why scrap is not weighed",
          }),
        ]}
      />,
    );

    expect(screen.getByText("Preliminary why chain")).toBeInTheDocument();
    expect(screen.getByText("Second why chain")).toBeInTheDocument();
    expect(screen.getByText("Why dough is wasted")).toBeInTheDocument();
    expect(screen.getByText("Why scrap is not weighed")).toBeInTheDocument();
    expect(screen.getByTestId("pps-five-why-start-another")).toHaveTextContent(
      "Start another why chain",
    );
    expect(screen.getAllByTestId("pps-five-why-chain")).toHaveLength(2);
    expect(screen.getAllByTestId("pps-five-why-remove-chain")).toHaveLength(2);
  });

  it("removes a whole why chain after confirmation", async () => {
    deleteAnalysis.mockResolvedValue({ ok: true });
    const { FiveWhyGuidedChain } =
      await import("@/components/problem-solving/guided/five-why-guided-chain");
    render(
      <FiveWhyGuidedChain
        caseId="case-1"
        canEdit
        analyses={[
          analysis("a1", "Preliminary why chain", "2026-11-30T14:00:00Z"),
        ]}
        analysisNodes={[
          node({ id: "n1", analysis_id: "a1", label: "Why dough is wasted" }),
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId("pps-five-why-remove-chain"));
    fireEvent.click(screen.getByTestId("pps-five-why-remove-chain-confirm"));
    await waitFor(() => {
      expect(deleteAnalysis).toHaveBeenCalledWith({
        caseId: "case-1",
        analysisId: "a1",
        analysisType: "five_whys",
      });
    });
  });

  it("starts a chain from the empty-state form and prefills after a write-yourself focus", async () => {
    startWhyChain.mockResolvedValue({ ok: true, id: "a1" });
    const { FiveWhyGuidedChain } =
      await import("@/components/problem-solving/guided/five-why-guided-chain");
    const { rerender } = render(
      <FiveWhyGuidedChain
        caseId="case-1"
        canEdit
        analyses={[]}
        analysisNodes={[]}
        focusToken={0}
        prefillWhy=""
      />,
    );
    expect(screen.getByTestId("pps-five-why-empty")).toBeInTheDocument();
    rerender(
      <FiveWhyGuidedChain
        caseId="case-1"
        canEdit
        analyses={[]}
        analysisNodes={[]}
        focusToken={1}
        prefillWhy="Why is changeover scrap high?"
      />,
    );
    expect(screen.getByTestId("pps-five-why-first-input")).toHaveValue(
      "Why is changeover scrap high?",
    );
    fireEvent.click(screen.getByTestId("pps-five-why-start-submit"));
    await waitFor(() => {
      expect(startWhyChain).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: "case-1",
          firstWhy: "Why is changeover scrap high?",
        }),
      );
    });
  });

  it("adds, edits, deletes the leaf, and marks it as a root-cause candidate", async () => {
    addWhyStep.mockResolvedValue({ ok: true, id: "n2" });
    updateWhyStep.mockResolvedValue({ ok: true });
    removeWhyStep.mockResolvedValue({ ok: true });
    markWhyAsRootCauseCandidate.mockResolvedValue({
      ok: true,
      id: "hypothesis-1",
    });
    const { FiveWhyGuidedChain } =
      await import("@/components/problem-solving/guided/five-why-guided-chain");
    render(
      <FiveWhyGuidedChain
        caseId="case-1"
        canEdit
        analyses={[
          analysis("a1", "Preliminary why chain", "2026-11-30T14:00:00Z"),
        ]}
        analysisNodes={[
          node({
            id: "n1",
            analysis_id: "a1",
            label: "Why dough is wasted",
            sort_order: 0,
          }),
        ]}
      />,
    );

    fireEvent.change(screen.getByTestId("pps-five-why-add-input"), {
      target: { value: "Because scrap is not weighed" },
    });
    fireEvent.click(screen.getByTestId("pps-five-why-add-submit"));
    await waitFor(() => {
      expect(addWhyStep).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: "case-1",
          analysisId: "a1",
          label: "Because scrap is not weighed",
          parentNodeId: "n1",
        }),
      );
    });

    fireEvent.click(screen.getByTestId("pps-five-why-edit"));
    fireEvent.change(screen.getByTestId("pps-five-why-edit-input"), {
      target: { value: "Why is dough wasted on changeover?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(updateWhyStep).toHaveBeenCalledWith({
        caseId: "case-1",
        nodeId: "n1",
        label: "Why is dough wasted on changeover?",
      });
    });

    fireEvent.click(screen.getByTestId("pps-five-why-mark-root"));
    await waitFor(() => {
      expect(markWhyAsRootCauseCandidate).toHaveBeenCalledWith({
        caseId: "case-1",
        nodeId: "n1",
      });
    });

    fireEvent.click(screen.getByTestId("pps-five-why-remove"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => {
      expect(removeWhyStep).toHaveBeenCalledWith({
        caseId: "case-1",
        nodeId: "n1",
      });
    });
  });
});
