import { proposalTypeLabel } from "@/lib/problem-solving/proposal-display";
import type { FacilitatorEnvelope } from "@/platform/ai/types";

type SummarisableProposal = {
  proposal_type: string;
  explanation: string;
};

const MAX_LISTED = 6;
const MAX_EXPLANATION_CHARS = 180;

function clip(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/**
 * Deterministic reply when a turn stops early (tool limit or partial budget)
 * after Lean AI already prepared proposals. The proposals are merged into the
 * envelope later, so the message must describe them rather than tell the user
 * the turn failed.
 */
export function proposalSummaryMessage(
  proposals: readonly SummarisableProposal[],
): string {
  const count = proposals.length;
  const heading =
    count === 1
      ? "I've prepared 1 proposal for your review. Accept, edit or decline it below."
      : `I've prepared ${count} proposals for your review. Accept, edit or decline each one below.`;
  const lines = proposals
    .slice(0, MAX_LISTED)
    .map(
      (proposal) =>
        `- ${proposalTypeLabel(proposal.proposal_type)}: ${clip(proposal.explanation, MAX_EXPLANATION_CHARS)}`,
    );
  if (count > MAX_LISTED) {
    lines.push(`- …and ${count - MAX_LISTED} more.`);
  }
  return [heading, "", ...lines].join("\n");
}

/**
 * Envelope for an early-stopped turn: summarise buffered proposals when there
 * are any, otherwise fall back to the given notice. Proposals themselves are
 * attached by the caller (buffer drain), not duplicated here.
 */
export function earlyStopEnvelope(
  bufferedProposals: readonly SummarisableProposal[],
  fallbackMessage: string,
): FacilitatorEnvelope {
  return {
    message:
      bufferedProposals.length > 0
        ? proposalSummaryMessage(bufferedProposals)
        : fallbackMessage,
    observations: [],
    questions: [],
    warnings: [],
    source_refs: [],
    proposals: [],
  };
}
