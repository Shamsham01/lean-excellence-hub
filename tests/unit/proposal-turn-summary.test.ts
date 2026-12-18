import { describe, expect, it } from "vitest";

import {
  earlyStopEnvelope,
  proposalSummaryMessage,
} from "@/platform/ai/proposal-turn-summary";

describe("proposal turn summary", () => {
  it("keeps the fallback notice when no proposals were prepared", () => {
    const envelope = earlyStopEnvelope([], "I reached the tool limit.");
    expect(envelope.message).toBe("I reached the tool limit.");
    expect(envelope.proposals).toEqual([]);
  });

  it("summarises prepared proposals instead of the notice", () => {
    const envelope = earlyStopEnvelope(
      [
        { proposal_type: "hypothesis", explanation: "Heat moves the seal." },
        { proposal_type: "five_why_chain", explanation: "Chain to root." },
      ],
      "I reached the tool limit.",
    );
    expect(envelope.message).toContain("2 proposals for your review");
    expect(envelope.message).toContain("Heat moves the seal.");
    expect(envelope.message).not.toContain("tool limit");
    // Proposals are attached by the orchestrator from the buffer.
    expect(envelope.proposals).toEqual([]);
  });

  it("caps the list and clips long explanations", () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      proposal_type: "hypothesis",
      explanation: `${"x".repeat(300)} ${index}`,
    }));
    const message = proposalSummaryMessage(many);
    expect(message).toContain("…and 2 more.");
    expect(
      message.split("\n").filter((line) => line.startsWith("- ")),
    ).toHaveLength(7);
    expect(message).not.toContain("x".repeat(200));
  });
});
