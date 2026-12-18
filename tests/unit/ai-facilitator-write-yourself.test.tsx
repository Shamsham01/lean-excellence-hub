import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const createSessionMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/app/(platform)/platform/problem-solving/ai/actions", () => ({
  createProblemSolvingAiSession: (...args: unknown[]) =>
    createSessionMock(...args),
  sendProblemSolvingAiMessage: vi.fn(),
  reconcileProblemSolvingAiTurn: vi.fn(),
}));

vi.mock("@/lib/problem-solving/problem-solving-ai-turn-client", () => ({
  invokeProblemSolvingTurnAction: (...args: unknown[]) => invokeMock(...args),
}));

describe("AiFacilitatorPanel write-yourself fallback", () => {
  beforeEach(() => {
    createSessionMock.mockResolvedValue({
      ok: true,
      data: { sessionId: "session-1" },
    });
    invokeMock.mockResolvedValue({
      error:
        "Lean AI took too long to finish this turn. Nothing was saved to your case. Your message is still here — try a shorter question or retry in a moment.",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("keeps the typed text and offers Retry plus Write it yourself after a timeout", async () => {
    const onWriteYourself = vi.fn();
    const { AiFacilitatorPanel } =
      await import("@/components/problem-solving/ai/ai-facilitator-panel");

    render(
      <AiFacilitatorPanel
        caseId="case-1"
        caseTitle="Dough waste"
        caseStatus="active"
        canUseAi
        providerAvailable
        pendingProposals={[]}
        onPendingProposalsChange={vi.fn()}
        onWriteYourself={onWriteYourself}
      />,
    );

    const input = screen.getByTestId("lean-ai-input");
    fireEvent.change(input, {
      target: { value: "Complete the current 5 Why chain" },
    });
    fireEvent.click(screen.getByTestId("lean-ai-send"));

    expect(
      await screen.findByTestId("lean-ai-write-yourself"),
    ).toHaveTextContent("Write it yourself");
    expect(screen.getByTestId("lean-ai-retry-turn")).toBeInTheDocument();
    expect(screen.getByTestId("lean-ai-input")).toHaveValue(
      "Complete the current 5 Why chain",
    );
    expect(screen.getByTestId("lean-ai-send")).not.toBeDisabled();

    fireEvent.click(screen.getByTestId("lean-ai-write-yourself"));
    expect(onWriteYourself).toHaveBeenCalledWith(
      "Complete the current 5 Why chain",
    );
  });
});
