import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: vi.fn(async () => ({ ok: true })),
}));

const rpcMock = vi.fn();
const assertEditMock = vi.fn();
const untypedFromMock = vi.fn();

vi.mock("@/lib/problem-solving/assert-can-edit-case-definition", () => ({
  assertCanEditCaseDefinition: (...args: unknown[]) => assertEditMock(...args),
}));

const callProblemSolvingRpcMock = vi.fn(async () => ({
  data: { id: "case-1", status: "active" },
  error: null,
}));

vi.mock("@/lib/problem-solving/supabase-untyped", () => ({
  untypedFrom: (...args: unknown[]) => untypedFromMock(...args),
  callProblemSolvingRpc: () => callProblemSolvingRpcMock(),
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    rpc: rpcMock,
  })),
}));

function nodeQueryChain(
  row: Record<string, unknown> | null,
  list?: Record<string, unknown>[],
) {
  const rows = list ?? (row ? [row] : []);
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data: row, error: null })),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn(async () => ({ data: rows, error: null })),
    then: (
      resolve: (value: { data: unknown; error: unknown }) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
  };
  return chain;
}

function analysisQueryChain(found: boolean, rows?: Record<string, unknown>[]) {
  const list =
    rows ?? (found ? [{ id: "analysis-1", analysis_type: "five_whys" }] : []);
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({
      data: list[0] ?? null,
      error: null,
    })),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn(async () => ({ data: list, error: null })),
    then: (
      resolve: (value: { data: unknown; error: unknown }) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise.resolve({ data: list, error: null }).then(resolve, reject),
  };
}

function mockCaseTables(node: Record<string, unknown> | null, found = true) {
  untypedFromMock.mockImplementation((_client, table: string) => {
    if (table === "problem_solving_analysis_nodes") {
      return nodeQueryChain(node);
    }
    return analysisQueryChain(found);
  });
}

describe("manual 5 Why server actions", () => {
  beforeEach(() => {
    rpcMock.mockReset();
    assertEditMock.mockReset();
    untypedFromMock.mockReset();
    callProblemSolvingRpcMock.mockReset();
    callProblemSolvingRpcMock.mockResolvedValue({
      data: { id: "case-1", status: "active" },
      error: null,
    });
    assertEditMock.mockResolvedValue({ ok: true });
  });

  it("startWhyChain creates a five_whys analysis and the first node", async () => {
    rpcMock
      .mockResolvedValueOnce({ data: "analysis-1", error: null })
      .mockResolvedValueOnce({ data: "node-1", error: null });
    const { startWhyChain } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await startWhyChain({
      caseId: "case-1",
      title: "Changeover dough waste",
      firstWhy: "Why is dough wasted on changeover?",
      mutationKey: "key-1",
    });
    expect(result).toEqual({ ok: true, id: "analysis-1" });
    expect(rpcMock).toHaveBeenNthCalledWith(1, "create_analysis", {
      target_problem_solving_case_id: "case-1",
      target_analysis_type: "five_whys",
      target_title: "Changeover dough waste",
    });
    expect(rpcMock).toHaveBeenNthCalledWith(2, "add_analysis_node", {
      target_analysis_id: "analysis-1",
      target_label: "Why is dough wasted on changeover?",
      target_sort_order: 0,
      target_mutation_key: "key-1",
    });
  });

  it("startWhyChain refuses closed cases before RPC", async () => {
    callProblemSolvingRpcMock.mockResolvedValueOnce({
      data: { id: "case-1", status: "closed" },
      error: null,
    });
    const { startWhyChain } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await startWhyChain({
      caseId: "case-1",
      title: "Closed",
      firstWhy: "Why?",
    });
    expect(result.error).toMatch(/closed/i);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("addWhyStep rejects a blank label before RPC", async () => {
    const { addWhyStep } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await addWhyStep({
      caseId: "case-1",
      analysisId: "analysis-1",
      label: "   ",
    });
    expect(result.error).toBe("A Why step is required.");
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("addWhyStep appends a child node under the current last Why", async () => {
    mockCaseTables(null, true);
    rpcMock.mockResolvedValueOnce({ data: "node-2", error: null });
    const { addWhyStep } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await addWhyStep({
      caseId: "case-1",
      analysisId: "analysis-1",
      label: "Because scrap is not weighed",
      parentNodeId: "node-1",
      mutationKey: "key-2",
    });
    expect(result).toEqual({ ok: true, id: "node-2" });
    expect(rpcMock).toHaveBeenCalledWith("add_analysis_node", {
      target_analysis_id: "analysis-1",
      target_label: "Because scrap is not weighed",
      target_parent_node_id: "node-1",
      target_mutation_key: "key-2",
    });
  });

  it("updateWhyStep updates the label on a five_whys node", async () => {
    mockCaseTables({
      id: "node-1",
      label: "Old why",
      category: null,
      linked_hypothesis_id: null,
      analysis_id: "analysis-1",
      parent_node_id: null,
      sort_order: 0,
    });
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    const { updateWhyStep } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await updateWhyStep({
      caseId: "case-1",
      nodeId: "node-1",
      label: "Updated why",
    });
    expect(result.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith("update_analysis_node", {
      target_node_id: "node-1",
      target_label: "Updated why",
    });
  });

  it("removeWhyStep maps child-exists errors to a clear message", async () => {
    mockCaseTables({
      id: "node-1",
      label: "First why",
      category: null,
      linked_hypothesis_id: null,
      analysis_id: "analysis-1",
      parent_node_id: null,
      sort_order: 0,
    });
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { message: "Remove child nodes first" },
    });
    const { removeWhyStep } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await removeWhyStep({
      caseId: "case-1",
      nodeId: "node-1",
    });
    expect(result.error).toBe(
      "Remove later Why steps before deleting this one.",
    );
  });

  it("markWhyAsRootCauseCandidate creates a hypothesis from the last Why text", async () => {
    mockCaseTables({
      id: "node-2",
      label: "Scrap is not weighed during changeover",
      category: null,
      linked_hypothesis_id: null,
      analysis_id: "analysis-1",
      parent_node_id: "node-1",
      sort_order: 1,
    });
    rpcMock.mockResolvedValueOnce({ data: "hypothesis-1", error: null });
    const { markWhyAsRootCauseCandidate } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await markWhyAsRootCauseCandidate({
      caseId: "case-1",
      nodeId: "node-2",
    });
    expect(result).toEqual({ ok: true, id: "hypothesis-1" });
    expect(rpcMock).toHaveBeenCalledWith("create_hypothesis", {
      target_problem_solving_case_id: "case-1",
      target_statement: "Scrap is not weighed during changeover",
    });
    expect(rpcMock).not.toHaveBeenCalledWith(
      "promote_analysis_node_to_hypothesis",
      expect.anything(),
    );
    expect(rpcMock).not.toHaveBeenCalledWith(
      "link_node_hypothesis",
      expect.anything(),
    );
  });

  function mockAskWhyTables(options?: {
    existingWhy?: { id: string; display_metadata: Record<string, unknown> };
  }) {
    const bone = {
      id: "bone-1",
      label: "No standard changeover scrap weigh-off",
      category: "method",
      linked_hypothesis_id: null,
      analysis_id: "fishbone-1",
    };
    untypedFromMock.mockImplementation((_client, table: string) => {
      if (table === "problem_solving_analysis_nodes") {
        if (options?.existingWhy) {
          return nodeQueryChain(bone, [
            bone,
            {
              id: "why-root",
              analysis_id: options.existingWhy.id,
              display_metadata: options.existingWhy.display_metadata,
            },
          ]);
        }
        return nodeQueryChain(bone);
      }
      // First analyses query is assertFishboneNodeInCase (maybeSingle).
      // Later queries are the five_whys lookup (limit/then).
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({
          data: { id: "fishbone-1", analysis_type: "fishbone" },
          error: null,
        })),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn(async () => ({
          data: options?.existingWhy
            ? [{ id: options.existingWhy.id, analysis_type: "five_whys" }]
            : [],
          error: null,
        })),
        then: (
          resolve: (value: { data: unknown; error: unknown }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) =>
          Promise.resolve({
            data: options?.existingWhy
              ? [{ id: options.existingWhy.id, analysis_type: "five_whys" }]
              : [],
            error: null,
          }).then(resolve, reject),
      };
    });
  }

  it("startWhyChainFromFishboneCause seeds a chain from the cause label", async () => {
    mockAskWhyTables();
    rpcMock
      .mockResolvedValueOnce({ data: "analysis-2", error: null })
      .mockResolvedValueOnce({ data: "node-1", error: null });
    const { startWhyChainFromFishboneCause } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await startWhyChainFromFishboneCause({
      caseId: "case-1",
      nodeId: "bone-1",
    });
    expect(result).toEqual({ ok: true, id: "analysis-2" });
    expect(rpcMock).toHaveBeenNthCalledWith(1, "create_analysis", {
      target_problem_solving_case_id: "case-1",
      target_analysis_type: "five_whys",
      target_title: "Ask why: No standard changeover scrap weigh-off",
    });
    expect(rpcMock).toHaveBeenNthCalledWith(2, "add_analysis_node", {
      target_analysis_id: "analysis-2",
      target_label: "No standard changeover scrap weigh-off",
      target_sort_order: 0,
      target_display_metadata: { fishbone_node_id: "bone-1" },
    });
  });

  it("startWhyChainFromFishboneCause returns the existing chain when the cause is already linked", async () => {
    mockAskWhyTables({
      existingWhy: {
        id: "why-existing",
        display_metadata: { fishbone_node_id: "bone-1" },
      },
    });
    const { startWhyChainFromFishboneCause } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await startWhyChainFromFishboneCause({
      caseId: "case-1",
      nodeId: "bone-1",
    });
    expect(result).toEqual({
      ok: true,
      id: "why-existing",
      alreadyExisted: true,
    });
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("deleteAnalysis removes a 5 Why chain", async () => {
    mockCaseTables(null, true);
    rpcMock.mockResolvedValueOnce({ data: true, error: null });
    const { deleteAnalysis } =
      await import("@/app/(platform)/platform/problem-solving/actions");
    const result = await deleteAnalysis({
      caseId: "case-1",
      analysisId: "analysis-1",
      analysisType: "five_whys",
    });
    expect(result).toEqual({ ok: true });
    expect(rpcMock).toHaveBeenCalledWith("delete_analysis", {
      target_analysis_id: "analysis-1",
    });
  });
});
