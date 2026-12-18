import type {
  LeanAiAdaptiveCard,
  RecordApproval,
} from "@/components/leanai/cards/types";
import type { LeanAiAssistantView } from "@/modules/leanai-context/assistant/types";
import { setupReadinessPrerequisiteKeys } from "@/modules/leanai-context/prerequisite-graph";
import {
  SETUP_READINESS_KEYS,
  type SetupReadinessKey,
} from "@/modules/leanai-context/types";
import type { CoachEnvelope } from "@/platform/ai/types";

const setupLabels: Record<SetupReadinessKey, string> = {
  organisation: "Organisation profile",
  sites: "Sites and structure",
  people: "People and job functions",
  maturity: "Lean maturity",
  suggestions: "Suggestions",
  five_s: "5S",
  gemba: "Gemba",
  training: "Training",
  skills: "Skills",
  recognition: "Recognition",
  lean_ai: "LeanAI",
};

const statuses: Record<string, string> = {
  not_started: "Not started",
  incomplete: "In progress",
  blocked: "Blocked",
};

export function setupStatusCard(
  items: LeanAiAssistantView["remainingSetup"],
): LeanAiAdaptiveCard {
  type Item = (typeof items)[number];
  const known = new Map(items.map((item) => [item.key, item]));
  const ordered: Item[] = [];
  const visited = new Set<string>();
  function visit(key: SetupReadinessKey) {
    if (visited.has(key)) return;
    visited.add(key);
    for (const prerequisite of setupReadinessPrerequisiteKeys(key)) {
      visit(prerequisite);
    }
    const item = known.get(key);
    if (item && item.status !== "ready") ordered.push(item);
  }
  SETUP_READINESS_KEYS.forEach(visit);
  const first = ordered.find((item) => item.status !== "blocked");
  return {
    id: "setup-readiness",
    kind: "status",
    title: "Site setup readiness",
    description:
      first?.reason ??
      (ordered.length
        ? "These steps are waiting on prerequisites."
        : "No outstanding setup steps are visible to you here."),
    metrics: ordered.slice(0, 3).map((item) => ({
      label: setupLabels[item.key as SetupReadinessKey],
      value: statuses[item.status] ?? "Needs review",
    })),
  };
}

export function workspaceReplyCards(
  id: string,
  envelope: CoachEnvelope,
  approval?: RecordApproval,
  sessionId?: string | null,
): LeanAiAdaptiveCard[] {
  const cards: LeanAiAdaptiveCard[] = [];
  if (envelope.record_proposal && approval && sessionId) {
    const { preview, ...credentials } = approval;
    cards.push({
      id: `${id}-record-proposal`,
      kind: "proposal",
      title: preview.title,
      target: preview.target,
      rows: preview.changes,
      note: "Nothing is saved until you click Approve & Create.",
      ...(preview.note ? { why: preview.note } : {}),
      approval: {
        ...credentials,
        proposal: envelope.record_proposal,
        sessionId,
      },
    });
  } else if (envelope.proposal && !envelope.record_proposal) {
    const { title, target, rows, why } = envelope.proposal;
    cards.push({
      id: `${id}-proposal`,
      kind: "proposal",
      title,
      target,
      rows: rows.map(({ label, value, before }) =>
        before === undefined
          ? { label, value }
          : { label, before, after: value },
      ),
      why,
      note: "Draft only. Approval here does not change a record.",
    });
  }
  if (envelope.suggested_next_step) {
    cards.push({
      id: `${id}-next`,
      kind: "status",
      title: "Suggested next step",
      link: {
        label: envelope.suggested_next_step.label,
        href: envelope.suggested_next_step.route,
      },
    });
  }
  if (envelope.question_card) {
    cards.push({
      id: `${id}-questions`,
      kind: "questions",
      questions: envelope.question_card.questions,
    });
    return cards;
  }
  const followUps = [...new Set(envelope.follow_up_prompts ?? [])]
    .filter(
      (label) =>
        !/\?\s*$/u.test(label) &&
        !/^(?:which|what|who|when|where|how|why|do|does|can|could|should|would|is|are)\b/iu.test(
          label.trim(),
        ),
    )
    .slice(0, 3);
  if (followUps.length) {
    cards.push({
      id: `${id}-follow-up`,
      kind: "choice",
      prompt: "What would you like to do next?",
      options: followUps.map((label, index) => ({ id: String(index), label })),
      allowCustom: true,
      allowSkip: true,
    });
  }
  return cards;
}
