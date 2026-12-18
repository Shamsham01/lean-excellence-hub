import { describe, expect, it, vi } from "vitest";

const { rpcMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn().mockResolvedValue(true),
}));

const { acceptAiProposal } = await import("@/platform/ai/proposals/acceptance");

function createProposalChain(row: Record<string, unknown>) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }),
  };
}

describe("acceptAiProposal case-level outcomes", () => {
  it("passes problem_solving_case_id when accepting target_condition", async () => {
    rpcMock.mockImplementation(
      async (name: string, args: Record<string, unknown>) => {
        if (name === "update_problem_solving_target_condition") {
          return { error: null };
        }
        if (name === "record_ai_proposal_accepted") {
          expect(args.target_problem_solving_case_id).toBe("case-1");
          expect(args.target_ai_proposal_id).toBe("prop-1");
          return { error: null };
        }
        return { error: null };
      },
    );

    const fromMock = vi.fn(() =>
      createProposalChain({
        id: "prop-1",
        status: "pending",
        proposal_type: "target_condition",
        problem_solving_case_id: "case-1",
        ai_session_id: "sess-1",
        ai_run_id: "run-1",
      }),
    );

    const supabase = { from: fromMock, rpc: rpcMock } as never;

    await acceptAiProposal(supabase, "prop-1", {
      statement: "Film tracks true after each splice.",
    });

    expect(rpcMock).toHaveBeenCalledWith(
      "record_ai_proposal_accepted",
      expect.objectContaining({
        target_problem_solving_case_id: "case-1",
      }),
    );
  });
});

describe("acceptAiProposal hypothesis test planning", () => {
  const hypothesisId = "00000000-0000-4000-8000-000000000001";
  const firstTest = {
    test_question: "Does the seal move as the housing heats up?",
    expected_result: "Seal alignment changes by at least 2 mm.",
    method: "Measurement / data",
  };
  const combined = {
    statement: "Thermal expansion shifts seal alignment.",
    first_test: firstTest,
  };

  function proposalClient(
    type: string,
    payload: Record<string, unknown>,
    rpc: ReturnType<typeof vi.fn>,
  ) {
    const from = vi.fn((table: string) =>
      table === "ai_proposals"
        ? createProposalChain({
            id: "prop-1",
            proposal_type: type,
            status: "pending",
            problem_solving_case_id: "case-1",
            payload_json: payload,
          })
        : { select: () => ({ eq: async () => ({ data: [], error: null }) }) },
    );
    return { from, rpc } as never;
  }

  it("accepts a hypothesis and its first test through one transaction RPC", async () => {
    const rpc = vi.fn(async (name: string) =>
      name === "get_problem_solving_detail"
        ? { data: { hypotheses: [] }, error: null }
        : { data: hypothesisId, error: null },
    );
    expect(
      await acceptAiProposal(
        proposalClient("hypothesis", combined, rpc),
        "prop-1",
        combined,
      ),
    ).toEqual({ resultId: hypothesisId, resultType: "hypothesis" });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "get_problem_solving_detail",
      "accept_ai_hypothesis_with_first_test",
    ]);
    expect(rpc).toHaveBeenLastCalledWith(
      "accept_ai_hypothesis_with_first_test",
      {
        target_ai_proposal_id: "prop-1",
        target_statement: combined.statement,
        target_test_question: firstTest.test_question,
        target_expected_result: firstTest.expected_result,
        target_method: firstTest.method,
      },
    );
  });

  it("reports the second-pending guard from accepting a standalone draft", async () => {
    const { formatProposalAcceptanceError } =
      await import("@/platform/ai/proposals/contracts");
    const error = {
      code: "55000",
      message: "a pending test already exists for this hypothesis",
    };
    const rpc = vi.fn(async (name: string) =>
      name === "get_problem_solving_detail"
        ? {
            data: {
              hypotheses: [
                {
                  id: hypothesisId,
                  status: "testing",
                  statement: "Seal moves",
                  evidence_links: [],
                },
              ],
            },
            error: null,
          }
        : { data: null, error },
    );
    const payload = { hypothesis_id: hypothesisId, ...firstTest };
    const result = acceptAiProposal(
      proposalClient("hypothesis_test", payload, rpc),
      "prop-1",
      payload,
    );
    await expect(result).rejects.toEqual(error);
    expect(formatProposalAcceptanceError(error)).toBe(error.message);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "get_problem_solving_detail",
      "create_hypothesis_test",
    ]);
  });
});
