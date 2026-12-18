import { describe, expect, it } from "vitest";

import {
  fiveWhyAnalyses,
  isLeanAiManualFallbackError,
  orderedWhyChainNodes,
} from "@/lib/problem-solving/five-why-chain";
import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
} from "@/lib/problem-solving/types";

function analysis(
  overrides: Partial<ProblemSolvingAnalysis> &
    Pick<ProblemSolvingAnalysis, "id" | "analysis_type">,
): ProblemSolvingAnalysis {
  return {
    title: overrides.title ?? overrides.id,
    status: "active",
    created_at: overrides.created_at ?? "2026-11-30T14:00:00Z",
    created_by_membership_id: "member-1",
    ...overrides,
  };
}

function node(
  overrides: Partial<ProblemSolvingAnalysisNode> &
    Pick<ProblemSolvingAnalysisNode, "id" | "analysis_id">,
): ProblemSolvingAnalysisNode {
  return {
    parent_node_id: null,
    label: overrides.label ?? overrides.id,
    sort_order: overrides.sort_order ?? 0,
    created_at: "2026-11-30T14:00:00Z",
    ...overrides,
  } as ProblemSolvingAnalysisNode;
}

describe("fiveWhyAnalyses", () => {
  it("returns every five_whys analysis in created order and ignores other types", () => {
    const rows = fiveWhyAnalyses([
      analysis({
        id: "later",
        analysis_type: "five_whys",
        created_at: "2026-11-30T15:00:00Z",
      }),
      analysis({ id: "bone", analysis_type: "fishbone" }),
      analysis({
        id: "earlier",
        analysis_type: "five_whys",
        created_at: "2026-11-30T14:00:00Z",
      }),
    ]);
    expect(rows.map((item) => item.id)).toEqual(["earlier", "later"]);
  });
});

describe("orderedWhyChainNodes", () => {
  it("walks parent links from the first root so later Why steps stay in chain order", () => {
    const chain = orderedWhyChainNodes("a1", [
      node({
        id: "why-2",
        analysis_id: "a1",
        parent_node_id: "why-1",
        sort_order: 1,
        label: "Because changeover scrap is high",
      }),
      node({
        id: "why-1",
        analysis_id: "a1",
        sort_order: 0,
        label: "Why is dough wasted?",
      }),
      node({ id: "other", analysis_id: "a2", label: "Ignore" }),
    ]);
    expect(chain.map((item) => item.id)).toEqual(["why-1", "why-2"]);
  });
});

describe("isLeanAiManualFallbackError", () => {
  it("matches timeout and tool-limit copy so the stage can offer a manual path", () => {
    expect(
      isLeanAiManualFallbackError(
        "Lean AI took too long to finish this turn. Nothing was saved to your case.",
      ),
    ).toBe(true);
    expect(
      isLeanAiManualFallbackError(
        "I reached the tool limit for this turn. Please ask a narrower follow-up.",
      ),
    ).toBe(true);
    expect(
      isLeanAiManualFallbackError(
        "LeanAI timed out before the provider finished.",
      ),
    ).toBe(true);
    expect(
      isLeanAiManualFallbackError("Lean AI lost contact with the provider."),
    ).toBe(true);
    expect(isLeanAiManualFallbackError("Could not create AI session")).toBe(
      false,
    );
  });
});
