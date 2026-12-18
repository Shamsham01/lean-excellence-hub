import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  AI_TURN_CONTINUATION_RESERVE_MS,
  AI_TURN_FINALIZE_BUFFER_MS,
  AI_TURN_WALL_CLOCK_USER_MESSAGE,
  createAiRunDeadline,
  resolveAiTurnWallClockMs,
  runWithinAiTurnBudget,
  turnWallClockExceededError,
} from "@/platform/ai/run-deadline";
import { AI_PROVIDER_ERROR_CODES } from "@/platform/ai/providers/errors";

describe("ai run wall-clock deadline", () => {
  it("caps each provider call by remaining wall-clock budget", () => {
    vi.useFakeTimers();
    const deadline = createAiRunDeadline(10_000);
    expect(
      deadline.providerTimeoutMs(45_000, "openai", "gpt-test", { hopIndex: 0 }),
    ).toBe(7_500);
    vi.advanceTimersByTime(6_000);
    expect(
      deadline.providerTimeoutMs(45_000, "openai", "gpt-test", { hopIndex: 0 }),
    ).toBe(1_500);
    vi.useRealTimers();
  });

  it("gives the first hop the full turn budget minus finalize buffer", () => {
    const deadline = createAiRunDeadline(45_000);
    const firstHopTimeout = deadline.providerTimeoutMs(
      45_000,
      "openai",
      "gpt-test",
      { hopIndex: 0 },
    );
    expect(firstHopTimeout).toBeGreaterThanOrEqual(41_000);
    expect(firstHopTimeout).toBeGreaterThanOrEqual(
      45_000 - AI_TURN_FINALIZE_BUFFER_MS - 1,
    );
    expect(firstHopTimeout).toBeLessThanOrEqual(
      45_000 - AI_TURN_FINALIZE_BUFFER_MS,
    );
  });

  it("gives a post-tool hop the full remaining budget minus finalize buffer", () => {
    vi.useFakeTimers();
    const deadline = createAiRunDeadline(45_000);
    vi.advanceTimersByTime(5_000);
    const laterHopTimeout = deadline.providerTimeoutMs(
      45_000,
      "openai",
      "gpt-test",
      { hopIndex: 1 },
    );
    expect(laterHopTimeout).toBe(45_000 - 5_000 - AI_TURN_FINALIZE_BUFFER_MS);
    vi.useRealTimers();
  });

  it("reserves continuation budget only when a caller opts in", () => {
    const deadline = createAiRunDeadline(45_000);
    const laterHopTimeout = deadline.providerTimeoutMs(
      45_000,
      "openai",
      "gpt-test",
      { hopIndex: 1, reserveContinuation: true },
    );
    const expectedLaterHop =
      45_000 - AI_TURN_FINALIZE_BUFFER_MS - AI_TURN_CONTINUATION_RESERVE_MS;
    expect(laterHopTimeout).toBeGreaterThanOrEqual(expectedLaterHop - 1);
    expect(laterHopTimeout).toBeLessThanOrEqual(expectedLaterHop);
    expect(
      deadline.providerTimeoutMs(45_000, "openai", "gpt-test", {
        hopIndex: 0,
        reserveContinuation: true,
      }),
    ).toBeGreaterThanOrEqual(45_000 - AI_TURN_FINALIZE_BUFFER_MS - 1);
  });

  it("allows a 30s first-hop provider call inside a fresh 45s turn", async () => {
    vi.useFakeTimers();
    const deadline = createAiRunDeadline(45_000);
    const timeoutMs = deadline.providerTimeoutMs(45_000, "openai", "gpt-test", {
      hopIndex: 0,
    });
    expect(timeoutMs).toBeGreaterThanOrEqual(30_000);

    let resolved = false;
    const work = runWithinAiTurnBudget(
      deadline,
      "openai",
      "gpt-test",
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            resolved = true;
            resolve();
          }, 30_000);
        }),
    );

    await vi.advanceTimersByTimeAsync(30_000);
    await work;
    expect(resolved).toBe(true);
    vi.useRealTimers();
  });

  it("throws a typed timeout when the budget is exhausted", () => {
    vi.useFakeTimers();
    const deadline = createAiRunDeadline(10_000);
    vi.advanceTimersByTime(2_000);
    expect(() =>
      deadline.assertWithinBudget("openai", "gpt-test"),
    ).not.toThrow();
    vi.advanceTimersByTime(8_500);
    expect(() => deadline.assertWithinBudget("openai", "gpt-test")).toThrow(
      AI_TURN_WALL_CLOCK_USER_MESSAGE,
    );
    vi.useRealTimers();
  });

  it("uses a production-safe default wall clock", () => {
    expect(resolveAiTurnWallClockMs(undefined)).toBe(45_000);
    expect(resolveAiTurnWallClockMs(55_000)).toBe(55_000);
  });

  it("aborts slow work that exceeds the remaining budget", async () => {
    vi.useFakeTimers();
    const deadline = createAiRunDeadline(2_000);
    const work = runWithinAiTurnBudget(
      deadline,
      "openai",
      "gpt-test",
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("late"), 3_000);
        }),
    );
    const expectation = expect(work).rejects.toThrow(
      AI_TURN_WALL_CLOCK_USER_MESSAGE,
    );
    await vi.advanceTimersByTimeAsync(3_000);
    await expectation;
    vi.useRealTimers();
  });

  it("maps wall-clock exhaustion to provider timeout category", () => {
    const error = turnWallClockExceededError("openai", "gpt-test");
    expect(error.code).toBe(AI_PROVIDER_ERROR_CODES.RESPONSE_TIMEOUT);
    expect(error.message).toBe(AI_TURN_WALL_CLOCK_USER_MESSAGE);
    expect(error.diagnostics.abortedByTurnDeadline).toBe(true);
  });
});
