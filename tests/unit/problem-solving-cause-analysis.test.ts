import { describe, expect, it, vi } from "vitest";

import { createSourceAllowlist } from "@/platform/ai/source-allowlist";
import { ProblemSolvingProposalBuffer } from "@/platform/ai/tools/proposal-tool-buffer";
import {
  CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION,
  formatCauseAnalysisSnapshot,
  loadCaseCauseAnalysis,
  orderedCauseChainNodes,
  type CauseAnalysisNodeRecord,
} from "@/platform/ai/tools/problem-solving-cause-analysis";
import { executeProblemSolvingTool } from "@/platform/ai/tools/problem-solving-executors";

const CASE_ID = "f85d3ecc-9033-4ae2-9abd-c358e236502b";
const CHAIN_ID = "148c4352-c9d2-4656-92a1-7610160b5144";
const FISHBONE_ID = "bfb0d4cc-a439-4af8-8bad-8b482d97bf1b";
const WHY_1 = "af2a9375-0a07-4d25-ba19-1864e555cc11";
const WHY_2 = "49d22e6a-93bb-4ad0-92e2-940658508ebd";

const analyses = [
  {
    id: FISHBONE_ID,
    analysis_type: "fishbone",
    title: "Fishbone analysis",
    created_at: "2026-11-30T14:49:01.493Z",
  },
  {
    id: CHAIN_ID,
    analysis_type: "five_whys",
    title: "Changeover dough waste — preliminary why chain",
    created_at: "2026-11-30T14:59:05.577Z",
  },
];

const nodes = [
  {
    id: "node-people-1",
    analysis_id: FISHBONE_ID,
    parent_node_id: null,
    category: "people",
    label: "Handover between shifts is informal",
    sort_order: 0,
    linked_hypothesis_id: null,
  },
  {
    id: WHY_1,
    analysis_id: CHAIN_ID,
    parent_node_id: null,
    category: null,
    label: "Why is usable dough discarded during changeover?",
    sort_order: 0,
    linked_hypothesis_id: null,
  },
  {
    id: WHY_2,
    analysis_id: CHAIN_ID,
    parent_node_id: WHY_1,
    category: null,
    label: "A significant quantity of dough remains in the hopper.",
    sort_order: 1,
    linked_hypothesis_id: null,
  },
];

type QueryState = {
  eq: Record<string, unknown>;
  in: Record<string, unknown[]>;
};

function createTableClient(input: {
  analyses?: unknown[];
  nodes?: unknown[];
  rpcImpl?: ReturnType<typeof vi.fn>;
  analysisError?: { message: string } | null;
}) {
  const rpc =
    input.rpcImpl ?? vi.fn().mockResolvedValue({ data: {}, error: null });
  const from = vi.fn((table: string) => {
    const state: QueryState = { eq: {}, in: {} };
    const result = async () => {
      if (table === "problem_solving_analyses") {
        if (input.analysisError) {
          return { data: null, error: input.analysisError };
        }
        const caseId = state.eq.problem_solving_case_id;
        const rows = (input.analyses ?? []).filter((row) => {
          if (caseId == null) return true;
          return (row as { problem_solving_case_id?: string })
            .problem_solving_case_id
            ? (row as { problem_solving_case_id: string })
                .problem_solving_case_id === caseId
            : true;
        });
        return { data: rows, error: null };
      }
      if (table === "problem_solving_analysis_nodes") {
        const ids = state.in.analysis_id;
        const rows = (input.nodes ?? []).filter((row) =>
          ids
            ? ids.includes((row as { analysis_id: string }).analysis_id)
            : true,
        );
        return { data: rows, error: null };
      }
      throw new Error(`unexpected table ${table}`);
    };
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => {
        state.eq[column] = value;
        return chain;
      },
      in: (column: string, value: unknown[]) => {
        state.in[column] = value;
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      then: (
        resolve: (value: { data: unknown; error: unknown }) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => result().then(resolve, reject),
    };
    return chain;
  });

  return { from, rpc };
}

function toolContext(supabase: { from: unknown; rpc: unknown }) {
  return {
    supabase: supabase as never,
    caseId: CASE_ID,
    allowlist: createSourceAllowlist(),
    proposalBuffer: new ProblemSolvingProposalBuffer(),
  };
}

describe("loadCaseCauseAnalysis", () => {
  it("reads analyses and nodes from case-scoped tables, not get_problem_solving_detail", async () => {
    const supabase = createTableClient({
      analyses: analyses.map((row) => ({
        ...row,
        problem_solving_case_id: CASE_ID,
      })),
      nodes,
    });
    supabase.rpc.mockResolvedValue({
      data: { analyses: [], analysis_nodes: [] },
      error: null,
    });

    const loaded = await loadCaseCauseAnalysis(supabase as never, CASE_ID);

    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(supabase.from).toHaveBeenCalledWith("problem_solving_analyses");
    expect(supabase.from).toHaveBeenCalledWith(
      "problem_solving_analysis_nodes",
    );
    expect(loaded.analyses).toHaveLength(2);
    expect(loaded.analysis_nodes).toHaveLength(3);
    expect(loaded.analyses.map((row) => row.analysis_type)).toEqual([
      "fishbone",
      "five_whys",
    ]);
  });

  it("returns no nodes when the case has no analyses", async () => {
    const supabase = createTableClient({ analyses: [], nodes });
    const loaded = await loadCaseCauseAnalysis(supabase as never, CASE_ID);
    expect(loaded).toEqual({ analyses: [], analysis_nodes: [] });
    expect(supabase.from).toHaveBeenCalledTimes(1);
    expect(supabase.from).toHaveBeenCalledWith("problem_solving_analyses");
  });

  it("scopes nodes to analysis ids from the case", async () => {
    const supabase = createTableClient({
      analyses: [analyses[1]],
      nodes: [
        ...nodes,
        {
          id: "other-node",
          analysis_id: "other-analysis",
          parent_node_id: null,
          category: null,
          label: "Should be excluded",
          sort_order: 0,
          linked_hypothesis_id: null,
        },
      ],
    });
    const loaded = await loadCaseCauseAnalysis(supabase as never, CASE_ID);
    expect(loaded.analysis_nodes.map((row) => row.id)).toEqual([WHY_1, WHY_2]);
  });
});

describe("orderedCauseChainNodes", () => {
  it("walks parent pointers from the first root", () => {
    const chain = orderedCauseChainNodes(
      CHAIN_ID,
      nodes as CauseAnalysisNodeRecord[],
    );
    expect(chain.map((node) => node.id)).toEqual([WHY_1, WHY_2]);
  });
});

describe("formatCauseAnalysisSnapshot", () => {
  it("renders five why steps and fishbone causes compactly", () => {
    const snapshot = formatCauseAnalysisSnapshot(analyses, nodes);
    expect(snapshot).toContain(
      "Authorised cause analysis already saved on this case",
    );
    expect(snapshot).toContain(CAUSE_ANALYSIS_DO_NOT_REPEAT_INSTRUCTION);
    expect(snapshot).toContain(
      "[five_whys] Changeover dough waste — preliminary why chain",
    );
    expect(snapshot).toContain(
      "Why 1: Why is usable dough discarded during changeover?",
    );
    expect(snapshot).toContain(
      "Why 2: A significant quantity of dough remains in the hopper.",
    );
    expect(snapshot).toContain("[fishbone] Fishbone analysis");
    expect(snapshot).toContain("people: Handover between shifts is informal");
  });

  it("returns null when nothing is saved", () => {
    expect(formatCauseAnalysisSnapshot([], [])).toBeNull();
  });
});

describe("get_cause_analysis tool", () => {
  it("returns saved chains even when get_problem_solving_detail has no analyses", async () => {
    const supabase = createTableClient({
      analyses: analyses.map((row) => ({
        ...row,
        problem_solving_case_id: CASE_ID,
      })),
      nodes,
    });
    supabase.rpc.mockResolvedValue({
      data: { title: "Dough waste", analyses: [], analysis_nodes: [] },
      error: null,
    });

    const result = await executeProblemSolvingTool(
      toolContext(supabase),
      "get_cause_analysis",
      {},
    );

    expect(result.status).toBe("succeeded");
    expect(supabase.rpc).not.toHaveBeenCalled();
    const metadata = result.resultMetadata as {
      analyses: Array<{ id: string; analysis_type: string }>;
      analysis_nodes: Array<{ id: string; label: string }>;
    };
    expect(metadata.analyses).toHaveLength(2);
    expect(
      metadata.analyses.some((row) => row.analysis_type === "five_whys"),
    ).toBe(true);
    expect(metadata.analysis_nodes.map((row) => row.id)).toEqual([
      "node-people-1",
      WHY_1,
      WHY_2,
    ]);
    expect(result.sourceRefsAdded).toEqual([
      { problem_solving_case_id: CASE_ID },
    ]);
  });
});
