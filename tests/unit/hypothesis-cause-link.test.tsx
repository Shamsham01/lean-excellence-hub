import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildFishboneCauseOptions,
  categoryForLinkedCause,
  fishboneCauseOptionsForCategory,
  LINKED_CAUSE_LABEL_MAX,
  reconcileLinkedCause,
} from "@/lib/problem-solving/hypothesis-cause-link";
import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
  ProblemSolvingCaseDetail,
} from "@/lib/problem-solving/types";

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

const LONG =
  "Changeover procedure may lack a defined dough recovery step for the divider hopper and the moulder infeed conveyor";

const nodes = [
  {
    id: "c-method",
    category: "method",
    label: LONG,
    linked_hypothesis_id: null,
  },
  {
    id: "c-machine",
    category: "machine",
    label: "Hopper has no scraper",
    linked_hypothesis_id: null,
  },
  {
    id: "c-people",
    category: "people",
    label: "New starters on nights",
    linked_hypothesis_id: null,
  },
  {
    id: "c-promoted",
    category: "method",
    label: "Already promoted",
    linked_hypothesis_id: "h-1",
  },
];

describe("hypothesis linked-cause helpers", () => {
  const options = buildFishboneCauseOptions(nodes);

  it("skips promoted causes and truncates long labels", () => {
    expect(options.map((option) => option.id)).toEqual([
      "c-method",
      "c-machine",
      "c-people",
    ]);
    const method = options[0];
    expect(method?.label.length).toBeLessThanOrEqual(LINKED_CAUSE_LABEL_MAX);
    expect(method?.label.endsWith("…")).toBe(true);
    expect(method?.fullLabel).toBe(`Method: ${LONG}`);
  });

  it("filters causes to the selected category", () => {
    expect(
      fishboneCauseOptionsForCategory(options, "machine").map((o) => o.id),
    ).toEqual(["c-machine"]);
    expect(
      fishboneCauseOptionsForCategory(options, "man").map((o) => o.id),
    ).toEqual(["c-people"]);
    expect(fishboneCauseOptionsForCategory(options, "")).toHaveLength(3);
  });

  it("derives the category from a chosen cause", () => {
    expect(categoryForLinkedCause(options, "c-machine")).toBe("machine");
    expect(categoryForLinkedCause(options, "")).toBeNull();
  });

  it("clears a linked cause that no longer matches the category", () => {
    expect(reconcileLinkedCause(options, "method", "c-machine")).toBe("");
    expect(reconcileLinkedCause(options, "machine", "c-machine")).toBe(
      "c-machine",
    );
    expect(reconcileLinkedCause(options, "", "c-machine")).toBe("c-machine");
  });
});

describe("Add hypothesis form", () => {
  afterEach(() => cleanup());

  async function renderForm() {
    const { UnifiedCauseAnalysis } =
      await import("@/components/problem-solving/guided/unified-cause-analysis");
    const analyses: ProblemSolvingAnalysis[] = [
      {
        id: "fb-1",
        analysis_type: "fishbone",
        title: "Fishbone",
        status: "active",
        created_at: "2026-11-30T14:00:00Z",
        created_by_membership_id: "member-1",
      },
    ];
    const analysisNodes = nodes.map((node, index) => ({
      ...node,
      analysis_id: "fb-1",
      parent_node_id: null,
      sort_order: index,
      created_at: "2026-11-30T14:00:00Z",
    })) as ProblemSolvingAnalysisNode[];
    render(
      <UnifiedCauseAnalysis
        caseId="case-1"
        detail={
          {
            id: "case-1",
            status: "active",
            hypotheses: [],
          } as unknown as ProblemSolvingCaseDetail
        }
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
    return {
      category: screen.getByTestId(
        "pps-manual-hypothesis-category",
      ) as HTMLSelectElement,
      cause: screen.getByTestId(
        "pps-manual-hypothesis-fishbone",
      ) as HTMLSelectElement,
    };
  }

  function optionValues(select: HTMLSelectElement): string[] {
    return Array.from(select.options).map((option) => option.value);
  }

  it("filters causes by category and keeps No linked cause", async () => {
    const { category, cause } = await renderForm();
    expect(optionValues(cause)).toEqual([
      "",
      "c-method",
      "c-machine",
      "c-people",
    ]);
    fireEvent.change(category, { target: { value: "machine" } });
    expect(optionValues(cause)).toEqual(["", "c-machine"]);
    expect(cause.options[0]?.textContent).toBe("No linked cause");
  });

  it("auto-sets the category from the cause and clears a mismatched cause", async () => {
    const { category, cause } = await renderForm();
    fireEvent.change(cause, { target: { value: "c-method" } });
    expect(category.value).toBe("method");
    expect(cause.value).toBe("c-method");
    expect(cause.title).toBe(`Method: ${LONG}`);
    fireEvent.change(category, { target: { value: "machine" } });
    expect(cause.value).toBe("");
  });
});

describe("Problem Solving row action touch targets", () => {
  afterEach(() => cleanup());

  it("uses 44px (min-h-11) targets with text-sm labels for fishbone actions", async () => {
    const { UnifiedCauseAnalysis } =
      await import("@/components/problem-solving/guided/unified-cause-analysis");
    render(
      <UnifiedCauseAnalysis
        caseId="case-1"
        detail={
          {
            id: "case-1",
            status: "active",
            hypotheses: [],
          } as unknown as ProblemSolvingCaseDetail
        }
        analyses={[
          {
            id: "fb-1",
            analysis_type: "fishbone",
            title: "Fishbone",
            status: "active",
            created_at: "2026-11-30T14:00:00Z",
            created_by_membership_id: "member-1",
          },
        ]}
        analysisNodes={
          [
            {
              id: "c-machine",
              analysis_id: "fb-1",
              category: "machine",
              label: "Hopper has no scraper",
              parent_node_id: null,
              sort_order: 0,
              linked_hypothesis_id: null,
              created_at: "2026-11-30T14:00:00Z",
            },
          ] as ProblemSolvingAnalysisNode[]
        }
        hypothesisTests={[]}
        canContribute
        canManage
        canVerifyCause
        canEditCaseDefinition
        membershipNameById={{}}
      />,
    );
    const trigger = screen.getByRole("button", {
      name: "Actions for Hopper has no scraper",
    });
    expect(trigger.className).toContain("size-11");
    expect(trigger.className).toContain("pointer-fine:size-9");
    const addCause = screen.getByTestId("pps-fishbone-add-submit-machine");
    expect(addCause.className).toContain("min-h-11");
    expect(addCause.className).toContain("text-sm");
    expect(screen.getByTestId("pps-fishbone-remove").className).toContain(
      "bg-destructive",
    );
  });
});
