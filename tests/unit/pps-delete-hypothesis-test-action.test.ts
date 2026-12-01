import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: vi.fn(async () => ({ ok: true })),
}));

const rpcMock = vi.fn();

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    rpc: rpcMock,
  })),
}));

describe("deleteHypothesisTest server action", () => {
  beforeEach(() => {
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({ data: true, error: null });
  });

  it("calls delete_hypothesis_test with target_test_id", async () => {
    const { deleteHypothesisTest } =
      await import("@/app/(platform)/platform/problem-solving/actions");

    const result = await deleteHypothesisTest({
      testId: "test-id-408",
      caseId: "case-id-408",
    });

    expect(result.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith("delete_hypothesis_test", {
      target_test_id: "test-id-408",
    });
  });

  it("surfaces the database reason when the RPC returns a plain error object", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        code: "55000",
        message: "only pending hypothesis tests can be deleted",
        details: null,
        hint: null,
      },
    });
    const { deleteHypothesisTest } =
      await import("@/app/(platform)/platform/problem-solving/actions");

    const result = await deleteHypothesisTest({
      testId: "test-id-408",
      caseId: "case-id-408",
    });

    expect(result.ok).toBeUndefined();
    expect(result.error).toBe(
      "Only pending tests can be deleted. This test already has a result.",
    );
  });
});

describe("hypothesisTestDeleteErrorMessage", () => {
  it("maps known delete_hypothesis_test failures to actionable text", async () => {
    const { hypothesisTestDeleteErrorMessage } =
      await import("@/lib/problem-solving/hypothesis-test-delete-error");

    expect(
      hypothesisTestDeleteErrorMessage({
        code: "55000",
        message:
          "hypothesis test has linked evidence or LeanAI source references and cannot be deleted",
      }),
    ).toMatch(/linked evidence or is cited by LeanAI/);
    expect(
      hypothesisTestDeleteErrorMessage({
        code: "55000",
        message: "cannot delete tests for a hypothesis in terminal state",
      }),
    ).toMatch(/verified, rejected or superseded/);
    expect(
      hypothesisTestDeleteErrorMessage({
        code: "P0001",
        message: "case is closed; hypothesis cannot be changed",
      }),
    ).toMatch(/case is closed/);
    expect(
      hypothesisTestDeleteErrorMessage({
        code: "42501",
        message: "hypothesis test deletion is not authorised",
      }),
    ).toMatch(/permission/);
    expect(
      hypothesisTestDeleteErrorMessage(
        new Error('relation "public.secret_table" does not exist'),
      ),
    ).toBe("Hypothesis test delete failed");
    expect(hypothesisTestDeleteErrorMessage(undefined)).toBe(
      "Hypothesis test delete failed",
    );
  });
});

describe("deleteHypothesisTest unknown failures", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it("shows the generic message and logs the database detail server-side", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "unexpected internal failure" },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deleteHypothesisTest } =
      await import("@/app/(platform)/platform/problem-solving/actions");

    const result = await deleteHypothesisTest({
      testId: "test-id-408",
      caseId: "case-id-408",
    });

    expect(result.error).toBe("Hypothesis test delete failed");
    expect(errorSpy).toHaveBeenCalledWith(
      "[problem-solving] delete_hypothesis_test failed",
      expect.objectContaining({
        code: "XX000",
        message: "unexpected internal failure",
      }),
    );
    errorSpy.mockRestore();
  });
});
