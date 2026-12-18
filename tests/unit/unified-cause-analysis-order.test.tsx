import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/app/(platform)/platform/problem-solving/actions", () => ({
  addFishboneCause: vi.fn(),
  createManualCauseHypothesis: vi.fn(),
  deleteAnalysis: vi.fn(),
  promoteFishboneCauseToHypothesis: vi.fn(),
  removeFishboneCause: vi.fn(),
  startWhyChainFromFishboneCause: vi.fn(),
  updateFishboneCause: vi.fn(),
  startWhyChain: vi.fn(),
  addWhyStep: vi.fn(),
  updateWhyStep: vi.fn(),
  removeWhyStep: vi.fn(),
  markWhyAsRootCauseCandidate: vi.fn(),
}));

import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
  ProblemSolvingCaseDetail,
} from "@/lib/problem-solving/types";

describe("UnifiedCauseAnalysis layout", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders Fishbone above the 5 Why chains and offers Ask why on a cause", async () => {
    const { UnifiedCauseAnalysis } =
      await import("@/components/problem-solving/guided/unified-cause-analysis");
    const detail = {
      id: "case-1",
      status: "active",
      hypotheses: [],
    } as unknown as ProblemSolvingCaseDetail;
    const analyses: ProblemSolvingAnalysis[] = [
      {
        id: "fb-1",
        analysis_type: "fishbone",
        title: "Fishbone",
        status: "active",
        created_at: "2026-11-30T14:00:00Z",
        created_by_membership_id: "member-1",
      },
      {
        id: "why-1",
        analysis_type: "five_whys",
        title: "Preliminary why chain",
        status: "active",
        created_at: "2026-11-30T14:10:00Z",
        created_by_membership_id: "member-1",
      },
    ];
    const analysisNodes: ProblemSolvingAnalysisNode[] = [
      {
        id: "cause-1",
        analysis_id: "fb-1",
        label: "No standard scrap weigh-off",
        category: "method",
        parent_node_id: null,
        sort_order: 0,
        linked_hypothesis_id: null,
        created_at: "2026-11-30T14:00:00Z",
      },
      {
        id: "why-node-1",
        analysis_id: "why-1",
        label: "Why is dough wasted?",
        parent_node_id: null,
        sort_order: 0,
        linked_hypothesis_id: null,
        created_at: "2026-11-30T14:10:00Z",
      },
    ];
    render(
      <UnifiedCauseAnalysis
        caseId="case-1"
        detail={detail}
        analyses={analyses}
        analysisNodes={analysisNodes}
        hypothesisTests={[]}
        canContribute
        canManage
        canVerifyCause
        canEditCaseDefinition
        membershipNameById={{}}
      />,
    );

    const fishbone = screen.getByText("Fishbone (6M)");
    const whyTitle = screen.getByText("Preliminary why chain");
    expect(
      fishbone.compareDocumentPosition(whyTitle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", {
        name: "Actions for No standard scrap weigh-off",
      }),
    );
    expect(await screen.findByTestId("pps-fishbone-ask-why")).toHaveTextContent(
      "Ask why on this cause",
    );
  });
});
