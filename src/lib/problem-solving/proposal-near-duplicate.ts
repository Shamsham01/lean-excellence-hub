export const CAUSE_PROPOSAL_TYPES = [
  "five_why_chain",
  "fishbone_cause",
] as const;

export type CauseProposalType = (typeof CAUSE_PROPOSAL_TYPES)[number];

export type CauseProposalLike = {
  proposal_type: string;
  payload: Record<string, unknown>;
};

export type ExistingCauseItem = {
  kind: "fishbone_cause" | "five_why_step" | "five_why_chain";
  text: string;
  category?: string | null;
};

export type PendingCauseAnnotation = {
  stale: boolean;
  staleReason: "analysis_changed" | "near_duplicate" | null;
};

const JACCARD_THRESHOLD = 0.65;
const PREFIX_TOKEN_COUNT = 8;
const PREFIX_JACCARD_THRESHOLD = 0.8;

export function isCauseProposalType(
  proposalType: string,
): proposalType is CauseProposalType {
  return (CAUSE_PROPOSAL_TYPES as readonly string[]).includes(proposalType);
}

export function normalizeComparableText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function tokens(value: string): string[] {
  const normalized = normalizeComparableText(value);
  return normalized.length === 0 ? [] : normalized.split(" ");
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function firstSentence(value: string): string {
  const trimmed = value.trim();
  const cut = trimmed.search(/[.?]/);
  return cut === -1 ? trimmed : trimmed.slice(0, cut);
}

export function isNearDuplicateText(left: string, right: string): boolean {
  const a = normalizeComparableText(left);
  const b = normalizeComparableText(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) {
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    if (shorter.length / longer.length >= 0.72) return true;
  }
  const tokensA = tokens(left);
  const tokensB = tokens(right);
  if (jaccard(tokensA, tokensB) >= JACCARD_THRESHOLD) return true;
  const prefixA = tokens(firstSentence(left)).slice(0, PREFIX_TOKEN_COUNT);
  const prefixB = tokens(firstSentence(right)).slice(0, PREFIX_TOKEN_COUNT);
  if (
    prefixA.length >= 4 &&
    prefixB.length >= 4 &&
    jaccard(prefixA, prefixB) >= PREFIX_JACCARD_THRESHOLD
  ) {
    return true;
  }
  const shorterPrefix = prefixA.length <= prefixB.length ? prefixA : prefixB;
  const longerPrefix = prefixA.length <= prefixB.length ? prefixB : prefixA;
  if (
    shorterPrefix.length >= 4 &&
    shorterPrefix.every((token) => longerPrefix.includes(token))
  ) {
    return true;
  }
  return false;
}

function chainSteps(payload: Record<string, unknown>): string[] {
  const steps = payload.steps;
  if (!Array.isArray(steps)) return [];
  return steps
    .map((step) =>
      step && typeof step === "object"
        ? String((step as { label?: unknown }).label ?? "").trim()
        : "",
    )
    .filter((label) => label.length > 0);
}

function chainComparableText(payload: Record<string, unknown>): string {
  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  return [title, ...chainSteps(payload)].filter(Boolean).join(" \n ");
}

export function existingItemsFromCauseAnalysis(
  analyses: Array<{ id: string; analysis_type: string; title?: string }>,
  nodes: Array<{
    analysis_id: string;
    label: string;
    category?: string | null;
    parent_node_id?: string | null;
    sort_order?: number;
  }>,
): ExistingCauseItem[] {
  const items: ExistingCauseItem[] = [];
  for (const analysis of analyses) {
    const branch = nodes
      .filter((node) => node.analysis_id === analysis.id)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    if (analysis.analysis_type === "five_whys") {
      if (analysis.title?.trim()) {
        items.push({
          kind: "five_why_chain",
          text: analysis.title.trim(),
        });
      }
      const joined = branch.map((node) => node.label).filter(Boolean);
      if (joined.length > 0) {
        items.push({
          kind: "five_why_chain",
          text: [analysis.title, ...joined].filter(Boolean).join(" \n "),
        });
      }
      for (const node of branch) {
        items.push({ kind: "five_why_step", text: node.label });
      }
      continue;
    }
    if (analysis.analysis_type === "fishbone") {
      for (const node of branch) {
        items.push({
          kind: "fishbone_cause",
          text: node.label,
          category: node.category ?? null,
        });
      }
    }
  }
  return items;
}

export function proposalConflictsWithExisting(
  proposal: CauseProposalLike,
  existing: ExistingCauseItem[],
  otherProposals: CauseProposalLike[] = [],
): boolean {
  if (!isCauseProposalType(proposal.proposal_type)) return false;
  if (proposal.proposal_type === "fishbone_cause") {
    const label =
      typeof proposal.payload.label === "string" ? proposal.payload.label : "";
    if (!label.trim()) return false;
    const category =
      typeof proposal.payload.category === "string"
        ? proposal.payload.category
        : null;
    const against = [
      ...existing.filter((item) => item.kind === "fishbone_cause"),
      ...otherProposals
        .filter((item) => item.proposal_type === "fishbone_cause")
        .map((item) => ({
          kind: "fishbone_cause" as const,
          text:
            typeof item.payload.label === "string" ? item.payload.label : "",
          category:
            typeof item.payload.category === "string"
              ? item.payload.category
              : null,
        })),
    ];
    return against.some(
      (item) =>
        item.text &&
        isNearDuplicateText(label, item.text) &&
        (category == null ||
          item.category == null ||
          category === item.category),
    );
  }

  const steps = chainSteps(proposal.payload);
  const firstStep = steps[0] ?? "";
  const whole = chainComparableText(proposal.payload);
  const againstChains = [
    ...existing.filter(
      (item) => item.kind === "five_why_chain" || item.kind === "five_why_step",
    ),
    ...otherProposals
      .filter((item) => item.proposal_type === "five_why_chain")
      .flatMap((item) => {
        const otherSteps = chainSteps(item.payload);
        return [
          {
            kind: "five_why_chain" as const,
            text: chainComparableText(item.payload),
          },
          ...otherSteps.map((text) => ({
            kind: "five_why_step" as const,
            text,
          })),
        ];
      }),
  ];
  if (
    whole &&
    againstChains.some((item) => isNearDuplicateText(whole, item.text))
  ) {
    return true;
  }
  if (
    firstStep &&
    againstChains.some((item) => isNearDuplicateText(firstStep, item.text))
  ) {
    return true;
  }
  return false;
}

export function filterNearDuplicateCauseProposals<
  T extends { proposal_type: string; payload: Record<string, unknown> },
>(input: {
  incoming: T[];
  existing: ExistingCauseItem[];
  pending: CauseProposalLike[];
}): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const proposal of input.incoming) {
    if (!isCauseProposalType(proposal.proposal_type)) {
      kept.push(proposal);
      continue;
    }
    const conflicts = proposalConflictsWithExisting(proposal, input.existing, [
      ...input.pending,
      ...kept,
    ]);
    if (conflicts) {
      dropped.push(proposal);
    } else {
      kept.push(proposal);
    }
  }
  return { kept, dropped };
}

export function latestCauseAnalysisMutationAt(
  analyses: Array<{ created_at?: string | null; updated_at?: string | null }>,
  nodes: Array<{ created_at?: string | null; updated_at?: string | null }>,
): string | null {
  const stamps = [...analyses, ...nodes]
    .flatMap((row) => [row.updated_at, row.created_at])
    .filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    )
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value));
  if (stamps.length === 0) return null;
  return new Date(Math.max(...stamps)).toISOString();
}

export function annotatePendingCauseProposal(
  proposal: {
    proposal_type: string;
    payload_json?: Record<string, unknown>;
    payload?: Record<string, unknown>;
    created_at?: string | null;
  },
  input: {
    existing: ExistingCauseItem[];
    latestMutationAt: string | null;
  },
): PendingCauseAnnotation {
  if (!isCauseProposalType(proposal.proposal_type)) {
    return { stale: false, staleReason: null };
  }
  const payload = proposal.payload ?? proposal.payload_json ?? {};
  if (
    proposalConflictsWithExisting(
      { proposal_type: proposal.proposal_type, payload },
      input.existing,
    )
  ) {
    return { stale: true, staleReason: "near_duplicate" };
  }
  if (
    input.latestMutationAt &&
    proposal.created_at &&
    Date.parse(proposal.created_at) < Date.parse(input.latestMutationAt)
  ) {
    return { stale: true, staleReason: "analysis_changed" };
  }
  return { stale: false, staleReason: null };
}

export function staleCauseProposalMessage(
  reason: PendingCauseAnnotation["staleReason"],
): string | null {
  if (reason === "near_duplicate") {
    return "This draft repeats or only rewords items already on the case.";
  }
  if (reason === "analysis_changed") {
    return "The analysis has changed since this draft was made.";
  }
  return null;
}

export const NEAR_DUPLICATE_ACCEPT_MESSAGE =
  "This draft repeats or only rewords an analysis already on the case. Reject it or edit it so it adds something new.";
