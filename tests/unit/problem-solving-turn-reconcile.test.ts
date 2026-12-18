import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/platform/ai/recover-problem-solving-ai-runs", () => ({
  recoverProblemSolvingAiRunsForCase: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/platform/ai/stale-ai-run-recovery", () => ({
  recoverStaleAiRunsForSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/platform/ai/ai-run-reconciliation", () => ({
  reconcileCompletedAiRunTurn: vi.fn(),
}));

import { AI_TURN_INTERRUPTED_BILLING_MESSAGE } from "@/platform/ai/ai-turn-messages";
import { reconcileProblemSolvingAiTurnByIdempotencyKey } from "@/platform/ai/problem-solving-turn-reconcile";
import { AI_STALE_RUN_AFTER_MS } from "@/platform/ai/run-deadline";
import { recoverStaleAiRunsForSession } from "@/platform/ai/stale-ai-run-recovery";

describe("reconcileProblemSolvingAiTurnByIdempotencyKey", () => {
  it("returns billing-safe copy when the run failed after provider dispatch", async () => {
    const supabase = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({
          data: {
            id: "run-1",
            status: "failed",
            ai_session_id: "session-1",
            error_category: "interrupted_unknown_billing",
            final_output: null,
          },
          error: null,
        }),
      })),
    };

    const result = await reconcileProblemSolvingAiTurnByIdempotencyKey(
      supabase as never,
      {
        caseId: "case-1",
        sessionId: "session-1",
        idempotencyKey: "idem-1",
      },
    );

    expect(result).toEqual({
      state: "failed",
      message: AI_TURN_INTERRUPTED_BILLING_MESSAGE,
      runId: "run-1",
    });
  });

  it("only settles stale runs past the 65s window while re-collecting", async () => {
    vi.mocked(recoverStaleAiRunsForSession).mockClear();
    const supabase = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({
          data: {
            id: "run-2",
            status: "running",
            ai_session_id: "session-1",
            error_category: null,
            final_output: null,
          },
          error: null,
        }),
      })),
    };

    const result = await reconcileProblemSolvingAiTurnByIdempotencyKey(
      supabase as never,
      {
        caseId: "case-1",
        sessionId: "session-1",
        idempotencyKey: "idem-2",
      },
    );

    expect(result.state).toBe("in_progress");
    expect(AI_STALE_RUN_AFTER_MS).toBe(65_000);
    expect(recoverStaleAiRunsForSession).toHaveBeenCalledTimes(1);
    expect(recoverStaleAiRunsForSession).toHaveBeenCalledWith(
      supabase,
      "session-1",
      AI_STALE_RUN_AFTER_MS,
    );
  });
});
