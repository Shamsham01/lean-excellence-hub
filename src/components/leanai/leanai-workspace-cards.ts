import type {
  LeanAiAdaptiveCard,
  RecordApproval,
} from "@/components/leanai/cards/types";
import type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "@/modules/leanai-context/workspace/site-setup-readiness-types";
import type { CoachEnvelope } from "@/platform/ai/types";

export function decisionApprovalLabel(type: string): string | undefined {
  switch (type) {
    case "benefit.submit_forecast":
      return "Approve & Submit Forecast";
    case "benefit.start_realisation":
      return "Approve & Start Realisation";
    case "benefit.mark_realised":
      return "Approve & Mark Realised";
    case "benefit.return_to_draft":
      return "Approve & Return Benefit to Draft";
    case "benefit.withdraw":
      return "Approve & Withdraw Benefit";
    case "benefit.cancel":
      return "Approve & Cancel Benefit";

    case "training.remove_session_participant":
      return "Approve & Remove Participant";
    case "training.add_session_participant":
      return "Approve & Add Participant";
    case "project.record_measurement":
      return "Approve & Record Measurement";
    case "project.add_metric":
      return "Approve & Add Measure";
    case "project.edit_charter":
      return "Approve & Update Charter";
    case "project.submit_charter":
      return "Approve & Submit Charter";
    case "project.approve":
      return "Approve & Approve Project";
    case "project.start":
      return "Approve & Start Project";
    case "project.return_to_draft":
      return "Approve & Return to Draft";
    case "project.hold":
      return "Approve & Put On Hold";
    case "project.resume":
      return "Approve & Resume Project";
    case "project.complete":
      return "Approve & Complete Project";
    case "project.cancel":
      return "Approve & Cancel Project";
    case "project.assign_team_member":
      return "Approve & Add Team Member";
    case "project.complete_phase":
      return "Approve & Complete Phase";
    case "maturity.start_maturity_assessment":
      return "Approve & Start Maturity Assessment";
    case "maturity.upsert_maturity_assessment_answer":
      return "Approve & Save Maturity Answer";
    case "maturity.upsert_maturity_assessment_note":
      return "Approve & Save Maturity Note";
    case "maturity.create_maturity_action":
      return "Approve & Create Maturity Action";
    case "maturity.complete_self_assessment":
      return "Approve & Complete Self-Assessment";
    case "maturity.submit_maturity_assessment":
      return "Approve & Submit Maturity Assessment";

    case "gemba.start_gemba_walk":
      return "Approve & Start Gemba Walk";
    case "gemba.upsert_gemba_walk_answer":
      return "Approve & Save Gemba Answer";
    case "gemba.create_gemba_observation":
      return "Approve & Record Gemba Observation";
    case "gemba.create_gemba_action":
      return "Approve & Create Gemba Action";
    case "gemba.complete_gemba_walk":
      return "Approve & Complete Gemba Walk";
    case "five_s.start_five_s_audit":
      return "Approve & Start 5S Audit";
    case "five_s.upsert_five_s_audit_answer":
      return "Approve & Save 5S Answer";
    case "five_s.create_five_s_finding":
      return "Approve & Record 5S Finding";
    case "five_s.create_five_s_action":
      return "Approve & Create 5S Action";
    case "five_s.complete_five_s_audit":
      return "Approve & Complete 5S Audit";
    case "problem_solving.update_problem_solving_problem_statement":
      return "Approve & Update Problem Statement";
    case "problem_solving.update_problem_solving_target_condition":
      return "Approve & Update Target Condition";
    case "problem_solving.upsert_problem_solving_sustain_plan":
      return "Approve & Save Sustain Plan";
    case "problem_solving.create_problem_solving_lessons_learned":
      return "Approve & Record Lessons Learned";
    case "problem_solving.close_problem_solving_case":
      return "Approve & Close Case";

    case "problem_solving.verify_cause_hypothesis":
      return "Approve & Verify Cause";
    case "problem_solving.reject_cause_hypothesis":
      return "Approve & Reject Cause";
    case "problem_solving.verify_current_condition_item":
      return "Approve & Verify Item";
    case "problem_solving.select_countermeasure":
      return "Approve & Select Countermeasure";
    case "problem_solving.reject_countermeasure":
      return "Approve & Reject Countermeasure";
    case "problem_solving.link_countermeasure_causes":
      return "Approve & Link Causes";
    default:
      return undefined;
  }
}

export function isCaseSustainLongAnswer(
  field: string | null | undefined,
): boolean {
  return [
    "problem_statement_update_value",
    "target_condition_update_value",
    "sustain_plan_standardised",
    "sustain_plan_monitoring",
    "lessons_learned_what_happened",
    "lessons_learned_what_learned",
    "case_sustain_closure_rationale",
    "five_s_audit_answer",
    "five_s_finding_observation",
    "maturity_answer",
    "maturity_note_text",
    "gemba_walk_answer",
    "gemba_observation_text",
    "gemba_walk_summary",
  ].includes(field ?? "");
}

const setupStatuses: Record<SiteSetupStep["status"], string> = {
  ready: "Ready",
  missing: "Missing",
  restricted: "Restricted",
  unavailable: "Unavailable",
};

export function siteSetupStatusCard(
  readiness: SiteSetupReadiness,
): Extract<LeanAiAdaptiveCard, { kind: "status" }> {
  const card = {
    id: "site-setup-readiness",
    kind: "status",
    title: "Site setup readiness",
  } as const;

  if ("unavailable" in readiness) {
    return {
      ...card,
      description: "Site setup readiness is currently unavailable.",
    };
  }
  if (readiness.mode === "all") {
    return { ...card, description: readiness.explanation };
  }

  const next = readiness.nextPrerequisite;
  const unchecked = readiness.steps.filter(
    (step) => step.status === "restricted" || step.status === "unavailable",
  );
  const restricted = unchecked.some((step) => step.status === "restricted");
  const uncheckedText = unchecked.length
    ? ` Could not verify: ${unchecked.map(({ label }) => label).join(", ")}.`
    : "";
  const description = next
    ? `Next prerequisite: ${next.label}. ${next.why}`
    : unchecked.length
      ? restricted
        ? "Some setup steps are restricted for your account."
        : "Some setup steps are currently unavailable."
      : readiness.checkedCount
        ? `All checked setup steps for ${readiness.siteName} are ready.`
        : "Setup status could not be checked for this site.";
  return {
    ...card,
    title: `Site setup readiness · ${readiness.siteName}`,
    description: description + uncheckedText,
    metrics: readiness.steps
      .filter((step) => step.status !== "ready")
      .slice(0, 4)
      .map((step) => ({
        label: `${step.label} (${step.scope})`,
        value: setupStatuses[step.status],
      })),
    ...(next && next.canOpenRoute !== false
      ? { link: { label: next.routeLabel, href: next.route } }
      : {}),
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
    const decisionButton = decisionApprovalLabel(envelope.record_proposal.type);
    cards.push({
      id: `${id}-record-proposal`,
      kind: "proposal",
      title: preview.title,
      target: preview.target,
      rows: preview.changes,
      note: decisionButton
        ? `Nothing is saved until you click ${decisionButton}.`
        : envelope.record_proposal.type === "schedule.create"
          ? "Nothing is saved until you click Approve & Schedule."
          : envelope.record_proposal.type ===
              "problem_solving.cancel_hypothesis_test"
            ? "Nothing is saved until you click Approve & Cancel Test."
            : envelope.record_proposal.type ===
                  "problem_solving.complete_hypothesis_test" ||
                envelope.record_proposal.type ===
                  "problem_solving.move_stage" ||
                envelope.record_proposal.type === "unit.update" ||
                envelope.record_proposal.type === "action.update" ||
                envelope.record_proposal.type === "schedule.update" ||
                envelope.record_proposal.type === "suggestion.review" ||
                envelope.record_proposal.type === "suggestion.implement" ||
                envelope.record_proposal.type ===
                  "problem_solving.activate_case"
              ? "Nothing is saved until you click Approve & Update."
              : "Nothing is saved until you click Approve & Create.",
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
