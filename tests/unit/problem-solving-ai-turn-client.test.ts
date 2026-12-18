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
  PROBLEM_SOLVING_TURN_WAIT_ABORTED,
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

    it("counts a second wait from the original send, not from when it starts", async () => {
      const clock = fakeClock();
      const reconcile = vi
        .fn()
        .mockResolvedValue({ error: AI_TURN_IN_PROGRESS_MESSAGE });

      // Original send at t=0; the second wait begins at t=60s.
      await clock.sleep(60_000);
      const result = await waitForProblemSolvingTurn(reconcile, {
        now: clock.now,
        sleep: clock.sleep,
        startedAt: 0,
        capMs: 75_000,
        checkImmediately: true,
      });

      expect(result.error).toBe(AI_TURN_STILL_WORKING_MESSAGE);
      expect(clock.now()).toBeLessThanOrEqual(75_000);
      // Immediate check always runs, then only the time left before the cap.
      expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(reconcile.mock.calls.length).toBeLessThan(6);
    });

    it("runs the immediate check even when the cap has already passed", async () => {
      const clock = fakeClock();
      await clock.sleep(80_000);
      const reconcile = vi.fn().mockResolvedValue({
        ok: true as const,
        data: { state: "completed" },
      });

      const result = await waitForProblemSolvingTurn(reconcile, {
        now: clock.now,
        sleep: clock.sleep,
        startedAt: 0,
        checkImmediately: true,
      });

      expect(reconcile).toHaveBeenCalledOnce();
      expect(result.data).toMatchObject({ state: "completed" });
    });

    it("stops polling once aborted (e.g. on unmount)", async () => {
      const clock = fakeClock();
      const controller = new AbortController();
      const reconcile = vi.fn(async () => {
        controller.abort();
        return { error: AI_TURN_IN_PROGRESS_MESSAGE };
      });

      const result = await waitForProblemSolvingTurn(reconcile, {
        now: clock.now,
        sleep: clock.sleep,
        signal: controller.signal,
      });

      expect(result.error).toBe(PROBLEM_SOLVING_TURN_WAIT_ABORTED);
      expect(reconcile).toHaveBeenCalledOnce();
    });

    it("an aborted wait does not check at all and real sleeps end early", async () => {
      const controller = new AbortController();
      const reconcile = vi.fn();
      const pending = waitForProblemSolvingTurn(reconcile, {
        signal: controller.signal,
        delaysMs: [60_000],
      });
      controller.abort();
      const result = await pending;

      expect(result.error).toBe(PROBLEM_SOLVING_TURN_WAIT_ABORTED);
      expect(reconcile).not.toHaveBeenCalled();
    });

    it("ends a hung re-collect at the original deadline", async () => {
      vi.useFakeTimers();
      try {
        const startedAt = Date.now();
        await vi.advanceTimersByTimeAsync(70_000);
        const reconcile = vi.fn(() => new Promise<never>(() => {}));
        const result = waitForProblemSolvingTurn(reconcile, {
          startedAt,
          checkImmediately: true,
        });
        await vi.advanceTimersByTimeAsync(5_000);
        expect((await result).error).toBe(AI_TURN_STILL_WORKING_MESSAGE);
        expect(reconcile).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not begin a transport recovery check after unmount", async () => {
      const controller = new AbortController();
      const reconcile = vi.fn();
      const result = await invokeProblemSolvingTurnAction({
        invoke: async () => {
          controller.abort();
          throw new Error("Failed to fetch");
        },
        reconcile,
        wait: { signal: controller.signal },
      });
      expect(result.error).toBe(PROBLEM_SOLVING_TURN_WAIT_ABORTED);
      expect(reconcile).not.toHaveBeenCalled();
    });

    it("does not poll when no reconcile is supplied", async () => {
      const result = await invokeProblemSolvingTurnAction({
        invoke: async () => ({ error: AI_TURN_IN_PROGRESS_MESSAGE }),
      });
      expect(result.error).toBe(AI_TURN_IN_PROGRESS_MESSAGE);
    });
  });
});
