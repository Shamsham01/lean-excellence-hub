import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: vi.fn(async () => ({ ok: true })),
}));

const rpcMock = vi.fn();

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ rpc: rpcMock })),
}));

import {
  cancelHypothesisTest,
  completeHypothesisTest,
  createHypothesisTest,
  discardHypothesis,
  updateHypothesisStatus,
  voidHypothesisTest,
} from "@/app/(platform)/platform/problem-solving/actions";

describe("hypothesis server actions", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it.each([
    {
      action: () =>
        updateHypothesisStatus("hypothesis-1", "case-1", "supported"),
      message: "only proposed or testing hypotheses can move to supported",
    },
    {
      action: () =>
        completeHypothesisTest({
          testId: "test-1",
          caseId: "case-1",
          actualResult: "Pressure stayed constant",
          conclusion: "supports",
        }),
      message: "hypothesis test is already completed",
    },
    {
      action: () =>
        createHypothesisTest({
          hypothesisId: "hypothesis-1",
          caseId: "case-1",
          testQuestion: "Does pressure stay constant?",
          expectedResult: "Pressure changes by less than 2 kPa",
          method: "Measurement / data",
        }),
      message: "case is closed; hypothesis cannot be changed",
    },
  ])("returns the RPC message: $message", async ({ action, message }) => {
    rpcMock.mockResolvedValue({
      data: null,
      error: { code: "55000", message },
    });
    expect(await action()).toEqual({ error: message });
  });

  it.each([
    ["cancel_hypothesis_test", "target_test_id", cancelHypothesisTest],
    ["void_hypothesis_test", "target_test_id", voidHypothesisTest],
    ["discard_hypothesis", "target_hypothesis_id", discardHypothesis],
  ] as const)(
    "validates the reason and calls %s",
    async (rpc, target, action) => {
      const input = {
        testId: "test-1",
        hypothesisId: "hypothesis-1",
        caseId: "case-1",
      };
      expect(await action({ ...input, reason: "  " })).toEqual({
        error: "A reason is required.",
      });
      expect(rpcMock).not.toHaveBeenCalled();
      const message = "case is closed; hypothesis cannot be changed";
      rpcMock.mockResolvedValueOnce({
        data: null,
        error: { code: "55000", message },
      });
      expect(await action({ ...input, reason: "  Duplicate work  " })).toEqual({
        error: message,
      });
      expect(rpcMock).toHaveBeenCalledWith(rpc, {
        [target]:
          target === "target_test_id" ? input.testId : input.hypothesisId,
        target_reason: "Duplicate work",
      });
      rpcMock.mockResolvedValueOnce({ data: true, error: null });
      expect(await action({ ...input, reason: "Duplicate work" })).toEqual({
        ok: true,
      });
    },
  );

  it("requires a falsifiable expected result before calling create_hypothesis_test", async () => {
    expect(
      await createHypothesisTest({
        caseId: "case-1",
        hypothesisId: "hypothesis-1",
        testQuestion: "Does the seal move?",
        expectedResult: "  ",
        method: "Direct observation",
      }),
    ).toEqual({ error: "Expected result is required." });
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("uses a fallback when the RPC supplies no message", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: "55000" } });
    expect(
      await updateHypothesisStatus("hypothesis-1", "case-1", "supported"),
    ).toEqual({ error: "Hypothesis status update failed" });
  });
});
