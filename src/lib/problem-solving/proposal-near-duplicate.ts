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

/** An existing 5 Why chain with its steps in chain order. */
export type ExistingWhyChain = {
  analysisId: string;
  title: string;
  steps: string[];
};

export type PendingCauseAnnotation = {
  stale: boolean;
  staleReason: "analysis_changed" | "near_duplicate" | null;
};

const JACCARD_THRESHOLD = 0.65;
const PREFIX_TOKEN_COUNT = 8;
const PREFIX_JACCARD_THRESHOLD = 0.8;
/**
 * Prefix (shared-stem) matches only count as duplicates when the first sentences
 * add fewer than this many new content words. A next why that restates the same
 * symptom but names a new mechanism ("…because the SOP has no recovery step") is
 * a genuinely new step, not a rewording.
 */
const PREFIX_NOVEL_CONTENT_LIMIT = 3;

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "because",
  "by",
  "can",
  "could",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "its",
  "may",
  "might",
  "not",
  "of",
  "on",
  "or",
  "so",
  "that",
  "the",
  "there",
  "this",
  "to",
  "was",
  "were",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
]);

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

function novelContentTokenCount(source: string[], against: string[]): number {
  const againstSet = new Set(against);
  const novel = new Set(
    source.filter(
      (token) =>
        token.length > 2 && !STOPWORDS.has(token) && !againstSet.has(token),
    ),
  );
  return novel.size;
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
  const sentenceA = tokens(firstSentence(left));
  const sentenceB = tokens(firstSentence(right));
  const sentenceNovelty = Math.max(
    novelContentTokenCount(sentenceA, sentenceB),
    novelContentTokenCount(sentenceB, sentenceA),
  );
  if (sentenceNovelty >= PREFIX_NOVEL_CONTENT_LIMIT) {
    return false;
  }
  const prefixA = sentenceA.slice(0, PREFIX_TOKEN_COUNT);
  const prefixB = sentenceB.slice(0, PREFIX_TOKEN_COUNT);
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

type ChainNodeLike = {
  id?: string;
  analysis_id: string;
  label: string;
  parent_node_id?: string | null;
  sort_order?: number;
};

/** Orders one chain's nodes root → leaf (falls back to sort_order). */
export function orderWhyChainNodes<T extends ChainNodeLike>(
  analysisId: string,
  nodes: T[],
): T[] {
  const forAnalysis = nodes
    .filter((node) => node.analysis_id === analysisId)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const hasIds = forAnalysis.every((node) => typeof node.id === "string");
  if (!hasIds) return forAnalysis;
  const root = forAnalysis.find((node) => !node.parent_node_id);
  const chain: T[] = [];
  const seen = new Set<string>();
  let cursor: T | undefined = root;
  while (cursor && cursor.id && !seen.has(cursor.id)) {
    chain.push(cursor);
    seen.add(cursor.id);
    const parentId: string = cursor.id;
    cursor = forAnalysis.find((node) => node.parent_node_id === parentId);
  }
  return chain.length > 0 ? chain : forAnalysis;
}

export function existingWhyChainsFromCauseAnalysis(
  analyses: Array<{ id: string; analysis_type: string; title?: string }>,
  nodes: ChainNodeLike[],
): ExistingWhyChain[] {
  return analyses
    .filter((analysis) => analysis.analysis_type === "five_whys")
    .map((analysis) => ({
      analysisId: analysis.id,
      title: analysis.title?.trim() ?? "",
      steps: orderWhyChainNodes(analysis.id, nodes)
        .map((node) => node.label.trim())
        .filter(Boolean),
    }));
}

function extendsAnalysisId(payload: Record<string, unknown>): string | null {
  const value = payload.extends_analysis_id;
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

/**
 * A new 5 Why draft that restates an existing chain's steps (in order) and then
 * adds new whys is really a continuation. Rewrite it as an extension of that
 * chain carrying only the new steps, instead of dropping the whole draft
 * (the #455 reviewer's first-step concern). Returns null when no rewrite applies.
 */
export function rewriteChainProposalAsExtension<
  T extends { proposal_type: string; payload: Record<string, unknown> },
>(proposal: T, chains: ExistingWhyChain[]): T | null {
  if (proposal.proposal_type !== "five_why_chain") return null;
  if (extendsAnalysisId(proposal.payload)) return null;
  const rawSteps = Array.isArray(proposal.payload.steps)
    ? (proposal.payload.steps as unknown[])
    : [];
  const labels = chainSteps(proposal.payload);
  if (labels.length === 0 || labels.length !== rawSteps.length) return null;
  for (const chain of chains) {
    if (chain.steps.length === 0) continue;
    let matched = 0;
    while (
      matched < chain.steps.length &&
      matched < labels.length &&
      isNearDuplicateText(labels[matched] ?? "", chain.steps[matched] ?? "")
    ) {
      matched += 1;
    }
    // Must restate the whole existing chain, then continue past its last why.
    if (matched === 0 || matched !== chain.steps.length) continue;
    if (matched >= labels.length) continue;
    const payload: Record<string, unknown> = {
      ...proposal.payload,
      extends_analysis_id: chain.analysisId,
      steps: rawSteps.slice(matched),
    };
    delete payload.title;
    return { ...proposal, payload };
  }
  return null;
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
  if (extendsAnalysisId(proposal.payload)) {
    // Extension: only the new steps matter. Each must add something that is not
    // already a why step on the case (or in another pending draft).
    if (steps.length === 0) return true;
    const againstSteps = [
      ...existing.filter((item) => item.kind === "five_why_step"),
      ...otherProposals
        .filter((item) => item.proposal_type === "five_why_chain")
        .flatMap((item) =>
          chainSteps(item.payload).map((text) => ({
            kind: "five_why_step" as const,
            text,
          })),
        ),
    ];
    return steps.every((step) =>
      againstSteps.some((item) => isNearDuplicateText(step, item.text)),
    );
  }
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
  existingChains?: ExistingWhyChain[];
}): { kept: T[]; dropped: T[]; rewritten: number } {
  const kept: T[] = [];
  const dropped: T[] = [];
  let rewritten = 0;
  for (const incoming of input.incoming) {
    if (!isCauseProposalType(incoming.proposal_type)) {
      kept.push(incoming);
      continue;
    }
    const extension = input.existingChains
      ? rewriteChainProposalAsExtension(incoming, input.existingChains)
      : null;
    if (extension) rewritten += 1;
    const proposal = extension ?? incoming;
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
  return { kept, dropped, rewritten };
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

/** Tells the user when a draft was held back so the filter is never silent. */
export function nearDuplicateDropNote(droppedCount: number): string | null {
  if (droppedCount <= 0) return null;
  return droppedCount === 1
    ? "_I held back one draft because it only restated an item already on the case._"
    : `_I held back ${droppedCount} drafts because they only restated items already on the case._`;
}
