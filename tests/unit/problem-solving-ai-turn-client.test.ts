import { describe, expect, it, vi } from "vitest";

import {
  AI_TURN_IN_PROGRESS_MESSAGE,
  AI_TURN_STILL_WORKING_MESSAGE,
  AI_TURN_UNCERTAIN_COMPLETION_MESSAGE,
  retainProblemSolvingTurnKey,
} from "@/platform/ai/ai-turn-messages";
import {
  invokeProblemSolvingTurnAction,
  isProblemSolvingTurnPending,
  waitForProblemSolvingTurn,
  normalizeProblemSolvingTurnFailure,
  shouldRetainProblemSolvingTurnKey,
} from "@/lib/problem-solving/problem-solving-ai-turn-client";

describe("problem-solving-ai-turn-client", () => {
  it("maps Next.js transport failures to uncertain completion copy", () => {
    expect(
      normalizeProblemSolvingTurnFailure(
        "An unexpected response was received from the server.",
      ),
    ).toBe(AI_TURN_UNCERTAIN_COMPLETION_MESSAGE);
    expect(
      shouldRetainProblemSolvingTurnKey(
        "An unexpected response was received from the server.",
      ),
    ).toBe(true);
  });

  it("reconciles after a transport failure when a turn key is retained", async () => {
    const reconcile = vi.fn().mockResolvedValue({
      ok: true as const,
      data: { sessionId: "s1", runId: "r1", pendingProposalCount: 2 },
    });
    const invoke = vi
      .fn()
      .mockRejectedValue(
        new Error("An unexpected response was received from the server."),
      );

    const result = await invokeProblemSolvingTurnAction({
      invoke,
      reconcile,
    });

    expect(reconcile).toHaveBeenCalledOnce();
    expect(result.data).toMatchObject({ pendingProposalCount: 2 });
  });

  it("returns mapped errors from server-action error fields", async () => {
    const result = await invokeProblemSolvingTurnAction({
      invoke: async () => ({
        error: "An unexpected response was received from the server.",
      }),
    });
    expect(result.error).toBe(AI_TURN_UNCERTAIN_COMPLETION_MESSAGE);
  });

  describe("waiting for an in-flight turn", () => {
    function fakeClock() {
      let t = 0;
      return {
        now: () => t,
        sleep: vi.fn(async (ms: number) => {
          t += ms;
        }),
      };
    }

    it("treats in-progress errors and states as pending", () => {
      expect(
        isProblemSolvingTurnPending({ error: AI_TURN_IN_PROGRESS_MESSAGE }),
      ).toBe(true);
      expect(
        isProblemSolvingTurnPending({
          error:
            "Lean AI is still finishing this stage draft. Wait a moment, then retry.",
        }),
      ).toBe(true);
      expect(
        isProblemSolvingTurnPending({
          ok: true,
          data: { state: "in_progress" },
        }),
      ).toBe(true);
      expect(
        isProblemSolvingTurnPending({ ok: true, data: { state: "completed" } }),
      ).toBe(false);
      expect(
        isProblemSolvingTurnPending({
          error: "Lean AI could not finish this turn.",
        }),
      ).toBe(false);
    });

    it("keeps re-collecting a stage draft that the server reports as still running", async () => {
      const clock = fakeClock();
      const invoke = vi
        .fn()
        .mockResolvedValue({ error: AI_TURN_IN_PROGRESS_MESSAGE });
      const reconcile = vi
        .fn()
        .mockResolvedValueOnce({ error: AI_TURN_IN_PROGRESS_MESSAGE })
        .mockResolvedValueOnce({ error: AI_TURN_IN_PROGRESS_MESSAGE })
        .mockResolvedValueOnce({
          ok: true as const,
          data: { sessionId: "s1", runId: "r1", pendingProposalCount: 6 },
        });

      const result = await invokeProblemSolvingTurnAction({
        invoke,
        reconcile,
        wait: { now: clock.now, sleep: clock.sleep },
      });

      expect(invoke).toHaveBeenCalledOnce();
      expect(reconcile).toHaveBeenCalledTimes(3);
      expect(result.data).toMatchObject({ pendingProposalCount: 6 });
    });

    it("polls after a transport failure until the in-flight chat turn completes", async () => {
      const clock = fakeClock();
      const invoke = vi
        .fn()
        .mockRejectedValue(
          new Error("An unexpected response was received from the server."),
        );
      const reconcile = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true as const,
          data: { state: "in_progress" },
        })
        .mockResolvedValueOnce({
          ok: true as const,
          data: { state: "in_progress" },
        })
        .mockResolvedValueOnce({
          ok: true as const,
          data: { state: "completed", envelope: { message: "5 Why chain" } },
        });

      const result = await invokeProblemSolvingTurnAction({
        invoke,
        reconcile,
        wait: { now: clock.now, sleep: clock.sleep },
      });

      expect(invoke).toHaveBeenCalledOnce();
      expect(reconcile).toHaveBeenCalledTimes(3);
      expect(result.data).toMatchObject({ state: "completed" });
    });

    it("stops at the cap with a calm message that keeps the turn key", async () => {
      const clock = fakeClock();
      const reconcile = vi
        .fn()
        .mockResolvedValue({ error: AI_TURN_IN_PROGRESS_MESSAGE });

      const result = await invokeProblemSolvingTurnAction({
        invoke: async () => ({ error: AI_TURN_IN_PROGRESS_MESSAGE }),
        reconcile,
        wait: { now: clock.now, sleep: clock.sleep, capMs: 75_000 },
      });

      expect(result.error).toBe(AI_TURN_STILL_WORKING_MESSAGE);
      expect(retainProblemSolvingTurnKey(result.error!)).toBe(true);
      expect(clock.now()).toBeLessThanOrEqual(75_000);
      expect(clock.now()).toBeGreaterThan(60_000);
      expect(reconcile.mock.calls.length).toBeLessThan(25);
    });

    it("returns a settled failure without further polling", async () => {
      const clock = fakeClock();
      const reconcile = vi
        .fn()
        .mockResolvedValueOnce({ error: AI_TURN_IN_PROGRESS_MESSAGE })
        .mockResolvedValueOnce({
          error: "Lean AI could not finish this turn.",
        });

      const result = await waitForProblemSolvingTurn(reconcile, {
        now: clock.now,
        sleep: clock.sleep,
      });

      expect(reconcile).toHaveBeenCalledTimes(2);
      expect(result.error).toBe("Lean AI could not finish this turn.");
    });

    it("keeps waiting through a transient re-collect failure and can check immediately", async () => {
      const clock = fakeClock();
      const reconcile = vi
        .fn()
        .mockRejectedValueOnce(new Error("Failed to fetch"))
        .mockResolvedValueOnce({
          ok: true as const,
          data: { state: "completed" },
        });

      const result = await waitForProblemSolvingTurn(reconcile, {
        now: clock.now,
        sleep: clock.sleep,
        checkImmediately: true,
      });

      expect(result.data).toMatchObject({ state: "completed" });
      expect(clock.sleep).toHaveBeenCalledTimes(1);
    });

    it("does not poll when no reconcile is supplied", async () => {
      const result = await invokeProblemSolvingTurnAction({
        invoke: async () => ({ error: AI_TURN_IN_PROGRESS_MESSAGE }),
      });
      expect(result.error).toBe(AI_TURN_IN_PROGRESS_MESSAGE);
    });
  });
});
