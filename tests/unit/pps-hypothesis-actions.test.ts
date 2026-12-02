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
  completeHypothesisTest,
  createHypothesisTest,
  updateHypothesisStatus,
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

  it("uses a fallback when the RPC supplies no message", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: "55000" } });
    expect(
      await updateHypothesisStatus("hypothesis-1", "case-1", "supported"),
    ).toEqual({ error: "Hypothesis status update failed" });
  });
});
