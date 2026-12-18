import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiFacilitatorPanel } from "@/components/problem-solving/ai/ai-facilitator-panel";
import { AI_TURN_STILL_WORKING_MESSAGE } from "@/platform/ai/ai-turn-messages";

const { session, send, reconcile } = vi.hoisted(() => ({
  session: vi.fn(),
  send: vi.fn(),
  reconcile: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/app/(platform)/platform/problem-solving/ai/actions", () => ({
  createProblemSolvingAiSession: session,
  sendProblemSolvingAiMessage: send,
  reconcileProblemSolvingAiTurn: reconcile,
}));

function openPanel() {
  const panel = render(
    <AiFacilitatorPanel
      caseId="case-1"
      canUseAi
      providerAvailable
      caseStatus="active"
      pendingProposals={[]}
      onPendingProposalsChange={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByTestId("lean-ai-input"), {
    target: { value: "Facilitate a 5 Why analysis" },
  });
  fireEvent.click(screen.getByTestId("lean-ai-send"));
  return panel;
}

describe("facilitator re-collect lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    session.mockResolvedValue({ ok: true, data: { sessionId: "session-1" } });
    reconcile.mockResolvedValue({ ok: true, data: { state: "in_progress" } });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("stops polling an in-flight reconcile when the panel unmounts", async () => {
    send.mockResolvedValue({ ok: true, data: { state: "in_progress" } });
    reconcile.mockReturnValue(new Promise(() => {}));
    const panel = openPanel();
    await act(async () => vi.advanceTimersByTimeAsync(1_500));
    expect(reconcile).toHaveBeenCalledOnce();

    panel.unmount();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(send).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledOnce();
  });

  it("keeps the original 75s budget and Retry checks only the original key", async () => {
    send.mockImplementation(
      () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Failed to fetch")), 60_000),
        ),
    );
    openPanel();

    // First recovery starts when the action disconnects, 60s after Send.
    await act(async () => vi.advanceTimersByTimeAsync(75_000));
    expect(screen.getByText(AI_TURN_STILL_WORKING_MESSAGE)).toBeInTheDocument();
    const checksBeforeRetry = reconcile.mock.calls.length;
    expect(checksBeforeRetry).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("lean-ai-retry-turn"));
    await act(async () => vi.advanceTimersByTimeAsync(75_000));
    expect(reconcile).toHaveBeenCalledTimes(checksBeforeRetry + 1);
    expect(send).toHaveBeenCalledOnce();
    expect(
      reconcile.mock.calls.every(
        ([request]) =>
          request.idempotencyKey === send.mock.calls[0]?.[0].idempotencyKey,
      ),
    ).toBe(true);
  });
});
