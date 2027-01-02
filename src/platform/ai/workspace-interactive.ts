import {
  GEMBA_OBSERVATION_TYPES,
  formatGembaObservationType,
} from "@/modules/operational/gemba-display";
import {
  CLOSURE_OUTCOMES,
  type ClosureOutcome,
} from "@/lib/problem-solving/closure";
import { CURRENT_CONDITION_CATEGORIES } from "@/lib/problem-solving/types";
import {
  FINANCIAL_TYPES,
  NON_FINANCIAL_TYPES,
  type FinancialType,
  type NonFinancialType,
} from "@/lib/benefits/classification";
import { WEEKDAY_OPTIONS } from "@/lib/schedule/recurrence";
import { CI_METHODOLOGY_STARTERS } from "@/modules/leanai-context/workspace/ci-methodology-starters";
import {
  PRIORITIES,
  SEVERITIES,
  type ProblemSolvingPriority,
  type ProblemSolvingSeverity,
} from "@/lib/problem-solving/status";
import {
  PROJECT_PRIORITIES,
  type ProjectPriority,
} from "@/lib/projects/status";
import {
  COMMON_UNIT_TYPES,
  type CommonUnitTypeValue,
} from "@/modules/organisation/unit-types";

export const WORKSPACE_UNIT_TYPES = COMMON_UNIT_TYPES.map(({ value }) => value);
export const WORKSPACE_UNIT_NAME_CAP = 80;
export const WORKSPACE_UNIT_BATCH_CAP = 5;
export const WORKSPACE_HIERARCHY_BATCH_CAP = 25;

export const WORKSPACE_DRAFT_QUESTION_FIELDS = [
  "problem_solving_unit_id",
  "problem_solving_owner_membership_id",
  "problem_solving_method_version_id",
  "problem_solving_priority",
  "problem_solving_severity",
  "project_unit_id",
  "project_owner_membership_id",
  "project_methodology_version_id",
  "project_priority",
] as const;

export const WORKSPACE_SCHEDULE_QUESTION_FIELDS = [
  "schedule_activity_kind",
  "schedule_activity",
  "schedule_unit",
  "schedule_frequency",
  "schedule_weekdays",
  "schedule_start_date",
  "schedule_time",
  "schedule_owner",
  "schedule_title",
  "schedule_target",
  "schedule_operation",
  "schedule_change",
] as const;
export const WORKSPACE_SCHEDULE_FREQUENCIES = [
  "once",
  "daily",
  "weekly",
  "biweekly",
  "monthly",
] as const;
export type WorkspaceScheduleDraft = {
  activity_kind: "five_s" | "gemba" | null;
  activity: string | null;
  unit: string | null;
  title: string | null;
  frequency: (typeof WORKSPACE_SCHEDULE_FREQUENCIES)[number] | null;
  interval: number | null;
  weekdays: string[] | null;
  monthly_day: number | null;
  start_date: string | null;
  local_time: string | null;
  all_day: boolean | null;
  end_date: string | null;
  owner: string | null;
  description: string | null;
};
export type WorkspaceScheduleProposal = {
  type: "schedule.create";
  suggestion: null;
  action: null;
  unit: null;
  setup: null;
  problem_solving_case: null;
  project: null;
  schedule: WorkspaceScheduleDraft;
  why: string;
};

export type WorkspaceScheduleUpdateDraft = WorkspaceScheduleDraft & {
  operation: "update" | "deactivate" | "reactivate" | null;
  target: string | null;
  target_unit: string | null;
  clear_end_date: boolean;
  clear_description: boolean;
};
export type WorkspaceScheduleUpdateProposal = Omit<
  WorkspaceScheduleProposal,
  "type" | "schedule"
> & {
  type: "schedule.update";
  schedule: WorkspaceScheduleUpdateDraft;
};

export const SUGGESTION_REVIEW_OPERATIONS = [
  "claim",
  "begin_review",
  "approve",
  "decline",
  "park",
  "request_more_information",
] as const;
export const SUGGESTION_REVIEW_LEVELS = ["low", "medium", "high"] as const;
export const SUGGESTION_REVIEW_QUESTION_FIELDS = [
  "suggestion_reference",
  "suggestion_review_operation",
  "suggestion_review_notes",
  "suggestion_employee_feedback",
  "suggestion_impact",
  "suggestion_effort",
] as const;
export type SuggestionReviewOperation =
  (typeof SUGGESTION_REVIEW_OPERATIONS)[number];
export type WorkspaceSuggestionReviewDraft = {
  operation: SuggestionReviewOperation | null;
  target: string | null;
  impact: (typeof SUGGESTION_REVIEW_LEVELS)[number] | null;
  effort: (typeof SUGGESTION_REVIEW_LEVELS)[number] | null;
  reviewer_notes: string | null;
  employee_feedback: string | null;
  implementation_recommendation: string | null;
};
export type WorkspaceSuggestionReviewProposal = Omit<
  WorkspaceScheduleProposal,
  "type" | "schedule"
> & {
  type: "suggestion.review";
  schedule: null;
  suggestion_review: WorkspaceSuggestionReviewDraft;
};

export const RECOGNITION_QUESTION_FIELDS = [
  "recognition_recipient",
  "recognition_type",
  "recognition_title",
  "recognition_message",
  "recognition_unit",
] as const;
export type WorkspaceRecognitionDraft = {
  recipient: string | null;
  recognition_type: string | null;
  title: string | null;
  message: string | null;
  unit: string | null;
};
export type WorkspaceRecognitionProposal = Omit<
  WorkspaceScheduleProposal,
  "type" | "schedule"
> & {
  type: "recognition.award";
  schedule: null;
  suggestion_review: null;
  recognition: WorkspaceRecognitionDraft;
};

export const SUGGESTION_IMPLEMENTATION_QUESTION_FIELDS = [
  "suggestion_implementation_summary",
  "suggestion_employee_outcome",
] as const;
export type WorkspaceSuggestionImplementationDraft = {
  target: string | null;
  implementation_summary: string | null;
  employee_outcome: string | null;
};
export type WorkspaceSuggestionImplementationProposal = Omit<
  WorkspaceRecognitionProposal,
  "type" | "recognition"
> & {
  type: "suggestion.implement";
  recognition: null;
  suggestion_implementation: WorkspaceSuggestionImplementationDraft;
};

export type WorkspaceSuggestionProjectProposal = Omit<
  WorkspaceSuggestionImplementationProposal,
  "type" | "suggestion_implementation"
> & {
  type: "suggestion.create_project";
  suggestion_implementation: null;
  suggestion_project: { target: string | null };
};

export type WorkspaceSuggestionActionProposal = Omit<
  WorkspaceSuggestionProjectProposal,
  "type" | "suggestion_project"
> & {
  type: "suggestion.create_action";
  suggestion_project: null;
  suggestion_action: {
    target: string | null;
    title: string | null;
    description: string | null;
    due_date: string | null;
  };
};

export type WorkspaceProjectBenefitProposal = Omit<
  WorkspaceSuggestionActionProposal,
  "type" | "suggestion_action"
> & {
  type: "project.create_benefit";
  suggestion_action: null;
  project_benefit: {
    target: string | null;
    benefit_class: "financial" | "non_financial" | null;
    benefit_type: FinancialType | NonFinancialType | null;
    title: string | null;
    description: string | null;
  };
};
export type WorkspaceProjectActionProposal = Omit<
  WorkspaceProjectBenefitProposal,
  "type" | "project_benefit"
> & {
  type: "project.create_action";
  project_benefit: null;
  project_action: {
    target: string | null;
    title: string | null;
    description: string | null;
    due_date: string | null;
  };
};
export type WorkspaceStandaloneBenefitProposal = Omit<
  WorkspaceProjectActionProposal,
  "type" | "project_action"
> & {
  type: "benefit.create_standalone";
  project_action: null;
  standalone_benefit: {
    title: string | null;
    description: string | null;
    benefit_class: "financial" | "non_financial" | null;
    benefit_type: FinancialType | NonFinancialType | null;
    unit: string | null;
  };
};
export type WorkspaceContainmentProposal = Omit<
  WorkspaceStandaloneBenefitProposal,
  "type" | "standalone_benefit"
> & {
  type: "problem_solving.create_containment";
  standalone_benefit: null;
  containment: {
    target: string | null;
    description: string | null;
    rationale: string | null;
  };
};
export type WorkspaceCurrentConditionItemProposal = Omit<
  WorkspaceContainmentProposal,
  "type" | "containment"
> & {
  type: "problem_solving.create_current_condition_item";
  containment: null;
  current_condition_item: {
    target: string | null;
    category: (typeof CURRENT_CONDITION_CATEGORIES)[number] | null;
    statement: string | null;
  };
};
export type WorkspaceHypothesisProposal = Omit<
  WorkspaceCurrentConditionItemProposal,
  "type" | "current_condition_item"
> & {
  type: "problem_solving.create_hypothesis";
  current_condition_item: null;
  hypothesis: {
    target: string | null;
    statement: string | null;
    category: string | null;
    rationale: string | null;
  };
};
export type WorkspaceCountermeasureProposal = Omit<
  WorkspaceHypothesisProposal,
  "type" | "hypothesis"
> & {
  type: "problem_solving.create_countermeasure";
  hypothesis: null;
  countermeasure: {
    target: string | null;
    title: string | null;
    description: string | null;
    rationale: string | null;
  };
};
export type WorkspaceCaseActivationProposal = Omit<
  WorkspaceCountermeasureProposal,
  "type" | "countermeasure"
> & {
  type: "problem_solving.activate_case";
  countermeasure: null;
  case_activation: {
    target: string | null;
    method: string | null;
  };
};
export type WorkspaceStageMoveProposal = Omit<
  WorkspaceCaseActivationProposal,
  "type" | "case_activation"
> & {
  type: "problem_solving.move_stage";
  case_activation: null;
  stage_move: { target: string | null; stage: string | null };
};
export type WorkspaceProblemSolvingActionProposal = Omit<
  WorkspaceStageMoveProposal,
  "type" | "stage_move"
> & {
  type: "problem_solving.create_action";
  stage_move: null;
  problem_solving_action: {
    target: string | null;
    context_role: "containment" | "countermeasure" | "sustainment" | null;
    linked_item: string | null;
    title: string | null;
    description: string | null;
    expected_result: string | null;
    priority: WorkspaceActionPriority | null;
    due_date: string | null;
    assignee: string | null;
  };
};
type WorkspaceHypothesisTestBase = Omit<
  WorkspaceProblemSolvingActionProposal,
  "type" | "problem_solving_action"
> & { problem_solving_action: null };

export type WorkspaceHypothesisTestCreateProposal =
  WorkspaceHypothesisTestBase & {
    type: "problem_solving.create_hypothesis_test";
    hypothesis_test_create: {
      target: string | null;
      hypothesis: string | null;
      test_question: string | null;
      expected_result: string | null;
      method: string | null;
      owner: string | null;
      planned_date: string | null;
    };
    hypothesis_test_complete?: null;
    hypothesis_test_cancel?: null;
  };
export type WorkspaceHypothesisTestCompleteProposal =
  WorkspaceHypothesisTestBase & {
    type: "problem_solving.complete_hypothesis_test";
    hypothesis_test_create?: null;
    hypothesis_test_complete: {
      target: string | null;
      hypothesis: string | null;
      test: string | null;
      actual_result: string | null;
      conclusion: "supports" | "refutes" | "inconclusive" | null;
    };
    hypothesis_test_cancel?: null;
  };
export type WorkspaceHypothesisTestCancelProposal =
  WorkspaceHypothesisTestBase & {
    type: "problem_solving.cancel_hypothesis_test";
    hypothesis_test_create?: null;
    hypothesis_test_complete?: null;
    hypothesis_test_cancel: {
      target: string | null;
      hypothesis: string | null;
      test: string | null;
      reason: string | null;
    };
  };
export type WorkspaceHypothesisTestProposal =
  | WorkspaceHypothesisTestCreateProposal
  | WorkspaceHypothesisTestCompleteProposal
  | WorkspaceHypothesisTestCancelProposal;

export function isWorkspaceHypothesisTestProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceHypothesisTestProposal {
  return (
    proposal.type === "problem_solving.create_hypothesis_test" ||
    proposal.type === "problem_solving.complete_hypothesis_test" ||
    proposal.type === "problem_solving.cancel_hypothesis_test"
  );
}

type WorkspaceCauseCountermeasureDecisionBase = WorkspaceHypothesisTestBase & {
  hypothesis_test_create?: null;
  hypothesis_test_complete?: null;
  hypothesis_test_cancel?: null;
};

export const WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES = [
  "problem_solving.verify_cause_hypothesis",
  "problem_solving.reject_cause_hypothesis",
  "problem_solving.verify_current_condition_item",
  "problem_solving.select_countermeasure",
  "problem_solving.reject_countermeasure",
  "problem_solving.link_countermeasure_causes",
] as const;
const CAUSE_COUNTERMEASURE_DECISION_KEYS = [
  "cause_verify",
  "cause_reject",
  "current_condition_verify",
  "countermeasure_select",
  "countermeasure_reject",
  "countermeasure_cause_links",
] as const;
type DecisionPayloads = {
  cause_verify: {
    target: string | null;
    hypothesis: string | null;
    rationale: string | null;
  };
  cause_reject: {
    target: string | null;
    hypothesis: string | null;
    rationale: string | null;
  };
  current_condition_verify: {
    target: string | null;
    item: string | null;
    rationale: string | null;
  };
  countermeasure_select: {
    target: string | null;
    countermeasure: string | null;
    rationale: string | null;
  };
  countermeasure_reject: {
    target: string | null;
    countermeasure: string | null;
    rationale: string | null;
  };
  countermeasure_cause_links: {
    target: string | null;
    countermeasure: string | null;
    causes: string[] | null;
  };
};
type DecisionProposal<
  Type extends (typeof WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES)[number],
  Key extends keyof DecisionPayloads,
> = WorkspaceCauseCountermeasureDecisionBase & { type: Type } & Pick<
    DecisionPayloads,
    Key
  > & { [K in Exclude<keyof DecisionPayloads, Key>]?: null };
export type WorkspaceCauseCountermeasureDecisionProposal =
  | DecisionProposal<"problem_solving.verify_cause_hypothesis", "cause_verify">
  | DecisionProposal<"problem_solving.reject_cause_hypothesis", "cause_reject">
  | DecisionProposal<
      "problem_solving.verify_current_condition_item",
      "current_condition_verify"
    >
  | DecisionProposal<
      "problem_solving.select_countermeasure",
      "countermeasure_select"
    >
  | DecisionProposal<
      "problem_solving.reject_countermeasure",
      "countermeasure_reject"
    >
  | DecisionProposal<
      "problem_solving.link_countermeasure_causes",
      "countermeasure_cause_links"
    >;
export function isWorkspaceCauseCountermeasureDecisionProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceCauseCountermeasureDecisionProposal {
  return WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES.some(
    (type) => proposal.type === type,
  );
}

export const WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES = [
  "problem_solving.update_problem_solving_problem_statement",
  "problem_solving.update_problem_solving_target_condition",
  "problem_solving.upsert_problem_solving_sustain_plan",
  "problem_solving.create_problem_solving_lessons_learned",
  "problem_solving.close_problem_solving_case",
] as const;
const CASE_SUSTAIN_CLOSURE_KEYS = [
  "problem_statement_update",
  "target_condition_update",
  "sustain_plan_upsert",
  "lessons_learned_create",
  "case_close",
] as const;
type CaseSustainClosurePayloads = {
  problem_statement_update: {
    target: string | null;
    problem_statement: string | null;
    edit_mode: "set" | "append" | "replace" | null;
    find_text: string | null;
  };
  target_condition_update: {
    target: string | null;
    target_condition: string | null;
    edit_mode: "set" | "append" | "replace" | null;
    find_text: string | null;
  };
  sustain_plan_upsert: {
    target: string | null;
    standardised: string | null;
    owner: string | null;
    monitoring: string | null;
    review_date: string | null;
  };
  lessons_learned_create: {
    target: string | null;
    what_happened: string | null;
    what_learned: string | null;
    standardise: string | null;
    apply_elsewhere: string | null;
    notes: string | null;
  };
  case_close: {
    target: string | null;
    closure_outcome: ClosureOutcome | null;
    rationale: string | null;
  };
};

type CaseSustainClosureBase = WorkspaceCauseCountermeasureDecisionBase & {
  [K in keyof DecisionPayloads]?: null;
};
type CaseSustainClosureProposal<
  Type extends (typeof WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES)[number],
  Key extends keyof CaseSustainClosurePayloads,
> = CaseSustainClosureBase & { type: Type } & Pick<
    CaseSustainClosurePayloads,
    Key
  > & { [K in Exclude<keyof CaseSustainClosurePayloads, Key>]?: null };

export type WorkspaceCaseSustainClosureProposal =
  | CaseSustainClosureProposal<
      "problem_solving.update_problem_solving_problem_statement",
      "problem_statement_update"
    >
  | CaseSustainClosureProposal<
      "problem_solving.update_problem_solving_target_condition",
      "target_condition_update"
    >
  | CaseSustainClosureProposal<
      "problem_solving.upsert_problem_solving_sustain_plan",
      "sustain_plan_upsert"
    >
  | CaseSustainClosureProposal<
      "problem_solving.create_problem_solving_lessons_learned",
      "lessons_learned_create"
    >
  | CaseSustainClosureProposal<
      "problem_solving.close_problem_solving_case",
      "case_close"
    >;

export function isWorkspaceCaseSustainClosureProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceCaseSustainClosureProposal {
  return WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES.some(
    (type) => proposal.type === type,
  );
}
export const WORKSPACE_FIVE_S_AUDIT_TYPES = [
  "five_s.start_five_s_audit",
  "five_s.upsert_five_s_audit_answer",
  "five_s.create_five_s_finding",
  "five_s.create_five_s_action",
  "five_s.complete_five_s_audit",
] as const;
const FIVE_S_AUDIT_KEYS = [
  "five_s_audit_start",
  "five_s_answer_upsert",
  "five_s_finding_create",
  "five_s_action_create",
  "five_s_audit_complete",
] as const;
type FiveSAuditPayloads = {
  five_s_audit_start: {
    standard: string | null;
    area: string | null;
    schedule: string | null;
  };
  five_s_answer_upsert: {
    target: string | null;
    question: string | null;
    answer: string | null;
    not_applicable: boolean | null;
  };
  five_s_finding_create: {
    target: string | null;
    observation: string | null;
    section: string | null;
    question: string | null;
    severity: string | null;
    priority: string | null;
    action_required: boolean | null;
  };
  five_s_action_create: {
    target: string | null;
    title: string | null;
    description: string | null;
    assignee: string | null;
    due_date: string | null;
    priority: "low" | "normal" | "high" | "urgent" | null;
    section: string | null;
    question: string | null;
    finding: string | null;
  };
  five_s_audit_complete: {
    target: string | null;
  };
};
type FiveSAuditBase = CaseSustainClosureBase & {
  [K in keyof CaseSustainClosurePayloads]?: null;
};
type FiveSAuditProposal<
  Type extends (typeof WORKSPACE_FIVE_S_AUDIT_TYPES)[number],
  Key extends keyof FiveSAuditPayloads,
> = FiveSAuditBase & { type: Type } & Pick<FiveSAuditPayloads, Key> & {
    [K in Exclude<keyof FiveSAuditPayloads, Key>]?: null;
  };
export type WorkspaceFiveSAuditProposal =
  | FiveSAuditProposal<"five_s.start_five_s_audit", "five_s_audit_start">
  | FiveSAuditProposal<
      "five_s.upsert_five_s_audit_answer",
      "five_s_answer_upsert"
    >
  | FiveSAuditProposal<"five_s.create_five_s_finding", "five_s_finding_create">
  | FiveSAuditProposal<"five_s.create_five_s_action", "five_s_action_create">
  | FiveSAuditProposal<"five_s.complete_five_s_audit", "five_s_audit_complete">;
export function isWorkspaceFiveSAuditProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceFiveSAuditProposal {
  return WORKSPACE_FIVE_S_AUDIT_TYPES.some((type) => proposal.type === type);
}
export const isFiveSAuditProposal = isWorkspaceFiveSAuditProposal;
export const WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS = [
  "five_s_audit_target",
  "five_s_audit_standard",
  "five_s_audit_area",
  "five_s_audit_schedule",
  "five_s_audit_question",
  "five_s_audit_answer",
  "five_s_finding_observation",
  "five_s_action_title",
  "five_s_action_assignee",
  "five_s_action_due_date",
  "five_s_action_link",
  "five_s_audit_action",
] as const;

export const WORKSPACE_GEMBA_WALK_TYPES = [
  "gemba.start_gemba_walk",
  "gemba.upsert_gemba_walk_answer",
  "gemba.create_gemba_observation",
  "gemba.create_gemba_action",
  "gemba.complete_gemba_walk",
] as const;
const GEMBA_WALK_KEYS = [
  "gemba_walk_start",
  "gemba_answer_upsert",
  "gemba_observation_create",
  "gemba_action_create",
  "gemba_walk_complete",
] as const;
type GembaWalkPayloads = {
  gemba_walk_start: {
    definition: string | null;
    area: string | null;
    schedule: string | null;
  };
  gemba_answer_upsert: {
    target: string | null;
    question: string | null;
    answer: string | null;
    not_applicable: boolean | null;
  };
  gemba_observation_create: {
    target: string | null;
    observation: string | null;
    section: string | null;
    question: string | null;
    severity: string | null;
    priority: string | null;
    observation_type: string | null;
  };
  gemba_action_create: {
    target: string | null;
    title: string | null;
    description: string | null;
    assignee: string | null;
    due_date: string | null;
    priority: "low" | "normal" | "high" | "urgent" | null;
    section: string | null;
    question: string | null;
    observation: string | null;
  };
  gemba_walk_complete: {
    target: string | null;
    summary: string | null;
  };
};
type GembaWalkBase = FiveSAuditBase & {
  [K in keyof FiveSAuditPayloads]?: null;
};
type GembaWalkProposal<
  Type extends (typeof WORKSPACE_GEMBA_WALK_TYPES)[number],
  Key extends keyof GembaWalkPayloads,
> = GembaWalkBase & { type: Type } & Pick<GembaWalkPayloads, Key> & {
    [K in Exclude<keyof GembaWalkPayloads, Key>]?: null;
  };
export type WorkspaceGembaWalkProposal =
  | GembaWalkProposal<"gemba.start_gemba_walk", "gemba_walk_start">
  | GembaWalkProposal<"gemba.upsert_gemba_walk_answer", "gemba_answer_upsert">
  | GembaWalkProposal<
      "gemba.create_gemba_observation",
      "gemba_observation_create"
    >
  | GembaWalkProposal<"gemba.create_gemba_action", "gemba_action_create">
  | GembaWalkProposal<"gemba.complete_gemba_walk", "gemba_walk_complete">;
export function isWorkspaceGembaWalkProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceGembaWalkProposal {
  return WORKSPACE_GEMBA_WALK_TYPES.some((type) => proposal.type === type);
}
export const isGembaWalkProposal = isWorkspaceGembaWalkProposal;
export const WORKSPACE_LEAN_MATURITY_TYPES = [
  "maturity.start_maturity_assessment",
  "maturity.upsert_maturity_assessment_answer",
  "maturity.upsert_maturity_assessment_note",
  "maturity.create_maturity_action",
  "maturity.complete_self_assessment",
  "maturity.submit_maturity_assessment",
] as const;
const MATURITY_KEYS = [
  "maturity_assessment_start",
  "maturity_answer_upsert",
  "maturity_note_upsert",
  "maturity_action_create",
  "maturity_self_complete",
  "maturity_formal_submit",
] as const;
export const WORKSPACE_MATURITY_QUESTION_FIELDS = [
  "maturity_target",
  "maturity_framework",
  "maturity_unit",
  "maturity_assessment_type",
  "maturity_question",
  "maturity_answer",
  "maturity_note_kind",
  "maturity_note_item",
  "maturity_note_text",
  "maturity_action_title",
  "maturity_action_link",
  "maturity_action_due_date",
  "maturity_confirmation",
  "maturity_action",
] as const;
type MaturityPayloads = {
  maturity_assessment_start: {
    framework: string | null;
    unit: string | null;
    assessment_type: string | null;
  };
  maturity_answer_upsert: {
    target: string | null;
    question: string | null;
    answer: string | null;
    not_applicable: boolean | null;
  };
  maturity_note_upsert: {
    target: string | null;
    note_kind: string | null;
    item: string | null;
    note: string | null;
  };
  maturity_action_create: {
    target: string | null;
    title: string | null;
    description: string | null;
    priority: string | null;
    due_date: string | null;
    pillar: string | null;
    criterion: string | null;
    question: string | null;
  };
  maturity_self_complete: { target: string | null };
  maturity_formal_submit: { target: string | null };
};
type MaturityProposal<
  T extends (typeof WORKSPACE_LEAN_MATURITY_TYPES)[number],
  K extends keyof MaturityPayloads,
> = GembaWalkBase & { [P in keyof GembaWalkPayloads]?: null } & {
  type: T;
} & Pick<MaturityPayloads, K> & {
    [P in Exclude<keyof MaturityPayloads, K>]?: null;
  };
export type WorkspaceLeanMaturityProposal =
  | MaturityProposal<
      "maturity.start_maturity_assessment",
      "maturity_assessment_start"
    >
  | MaturityProposal<
      "maturity.upsert_maturity_assessment_answer",
      "maturity_answer_upsert"
    >
  | MaturityProposal<
      "maturity.upsert_maturity_assessment_note",
      "maturity_note_upsert"
    >
  | MaturityProposal<
      "maturity.create_maturity_action",
      "maturity_action_create"
    >
  | MaturityProposal<
      "maturity.complete_self_assessment",
      "maturity_self_complete"
    >
  | MaturityProposal<
      "maturity.submit_maturity_assessment",
      "maturity_formal_submit"
    >;
const MATURITY_BASE_KEYS = [
  "suggestion",
  "action",
  "unit",
  "setup",
  "problem_solving_case",
  "project",
  "schedule",
  "suggestion_review",
  "recognition",
  "suggestion_implementation",
  "suggestion_project",
  "suggestion_action",
  "project_benefit",
  "project_action",
  "standalone_benefit",
  "containment",
  "current_condition_item",
  "hypothesis",
  "countermeasure",
  "case_activation",
  "stage_move",
  "problem_solving_action",
] as const;

const MATURITY_FIELDS = [
  ["framework", "unit", "assessment_type"],
  ["target", "question", "answer", "not_applicable"],
  ["target", "note_kind", "item", "note"],
  [
    "target",
    "title",
    "description",
    "priority",
    "due_date",
    "pillar",
    "criterion",
    "question",
  ],
  ["target"],
  ["target"],
] as const;
// Empty drafts let the server ask a grounded question even if the model
// returns a legacy start, a generic action or an unrelated card.
export function emptyMaturityProposal(type: string) {
  const i = WORKSPACE_LEAN_MATURITY_TYPES.findIndex((t) => t === type);
  if (i < 0) return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the assessment and proposed change before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...MATURITY_KEYS].map((k) => [k, null]),
    ),
    [MATURITY_KEYS[i]!]: Object.fromEntries(
      MATURITY_FIELDS[i]!.map((k) => [k, null]),
    ),
  });
}
export function isWorkspaceLeanMaturityProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceLeanMaturityProposal {
  return WORKSPACE_LEAN_MATURITY_TYPES.some((t) => t === p.type);
}
export const WORKSPACE_CI_PROJECT_BENEFIT_TYPES = [
  "project.assign_team_member",
  "project.complete_phase",
] as const;
const CI_PROJECT_BENEFIT_KEYS = [
  "project_team_member_assign",
  "project_phase_complete",
  "project_lifecycle",
  "benefit_lifecycle",
  "project_charter",
  "project_metric",
  "project_measurement",
  "training_participant",
] as const;
export const WORKSPACE_CI_PROJECT_BENEFIT_QUESTION_FIELDS = [
  "project_team_person",
  "project_team_role",
  "project_phase_reference",
  "project_status_target",
  "benefit_status_target",
  "project_benefit_confirmation",
  "project_lifecycle_action",
  "project_outcome_summary",
  "benefit_reference",
  "benefit_lifecycle_action",
  "project_charter_field",
  "project_charter_value",
  "project_metric_target",
  "project_metric_name",
  "project_metric_number",
  "project_metric_confirmation",
  "project_metric_unit",
  "training_participant_session",
  "training_participant_person",
  "training_participant_module",
  "project_measurement_target",
  "project_measurement_measure",
  "project_measurement_value",
] as const;
export const WORKSPACE_PROJECT_TEAM_ROLES = [
  "owner",
  "sponsor",
  "facilitator",
  "member",
] as const;
type CiProjectBenefitPayloads = {
  project_team_member_assign: {
    target: string | null;
    person: string | null;
    role: (typeof WORKSPACE_PROJECT_TEAM_ROLES)[number] | null;
  };
  project_phase_complete: {
    target: string | null;
    phase: string | null;
  };
};
type CiProjectBenefitProposal<
  T extends (typeof WORKSPACE_CI_PROJECT_BENEFIT_TYPES)[number],
  K extends keyof CiProjectBenefitPayloads,
> = GembaWalkBase & {
  [P in keyof GembaWalkPayloads | keyof MaturityPayloads]?: null;
} & {
  type: T;
} & Pick<CiProjectBenefitPayloads, K> & {
    [P in Exclude<keyof CiProjectBenefitPayloads, K>]?: null;
  };
export type WorkspaceCiProjectBenefitProposal =
  | CiProjectBenefitProposal<
      "project.assign_team_member",
      "project_team_member_assign"
    >
  | CiProjectBenefitProposal<
      "project.complete_phase",
      "project_phase_complete"
    >;
export const WORKSPACE_PROJECT_LIFECYCLE_ACTIONS = [
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
  "hold",
  "resume",
  "complete",
  "cancel",
] as const;
export const WORKSPACE_PROJECT_LIFECYCLE_TYPES = [
  "project.submit_charter",
  "project.approve",
  "project.start",
  "project.return_to_draft",
  "project.hold",
  "project.resume",
  "project.complete",
  "project.cancel",
] as const;
export type WorkspaceProjectLifecycleProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type: (typeof WORKSPACE_PROJECT_LIFECYCLE_TYPES)[number];
  project_lifecycle: {
    action: (typeof WORKSPACE_PROJECT_LIFECYCLE_ACTIONS)[number] | null;
    target: string | null;
    outcome_summary?: string | null;
    lessons_learned?: string | null;
    sustainment_summary?: string | null;
  };
};
export const WORKSPACE_BENEFIT_LIFECYCLE_ACTIONS = [
  "submit_forecast",
  "start_realisation",
  "mark_realised",
  "return_to_draft",
  "withdraw",
  "cancel",
] as const;
export const WORKSPACE_BENEFIT_LIFECYCLE_TYPES = [
  "benefit.submit_forecast",
  "benefit.start_realisation",
  "benefit.mark_realised",
  "benefit.return_to_draft",
  "benefit.withdraw",
  "benefit.cancel",
] as const;
export type WorkspaceBenefitLifecycleProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type: (typeof WORKSPACE_BENEFIT_LIFECYCLE_TYPES)[number];
  project_lifecycle?: null;
  benefit_lifecycle: {
    action: (typeof WORKSPACE_BENEFIT_LIFECYCLE_ACTIONS)[number] | null;
    target: string | null;
  };
};
export const WORKSPACE_PROJECT_CHARTER_FIELDS = [
  "title",
  "problem_statement",
  "objective",
  "expected_impact_summary",
  "scope_in",
  "scope_out",
  "baseline_summary",
  "target_summary",
  "constraints_risks",
  "sustainment_expectation",
  "priority",
] as const;
export type WorkspaceProjectCharterProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type: "project.edit_charter";
  project_lifecycle?: null;
  benefit_lifecycle?: null;
  project_charter: {
    field: (typeof WORKSPACE_PROJECT_CHARTER_FIELDS)[number] | null;
    target: string | null;
    value: string | null;
  };
};
export function isWorkspaceProjectCharterProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceProjectCharterProposal {
  return p.type === "project.edit_charter";
}
export function emptyProjectCharterProposal(type: string) {
  if (type !== "project.edit_charter") return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the charter field change before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    project_charter: { field: null, target: null, value: null },
  });
}
export type WorkspaceProjectMetricProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type: "project.add_metric";
  project_lifecycle?: null;
  benefit_lifecycle?: null;
  project_charter?: null;
  project_metric: {
    target: string | null;
    name: string | null;
    unit: string | null;
    baseline: string | null;
    target_value: string | null;
  };
};
export function isWorkspaceProjectMetricProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceProjectMetricProposal {
  return p.type === "project.add_metric";
}
export function emptyProjectMetricProposal(type: string) {
  if (type !== "project.add_metric") return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the success measure before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    project_metric: {
      target: null,
      name: null,
      unit: null,
      baseline: null,
      target_value: null,
    },
  });
}
export type WorkspaceProjectMeasurementProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type: "project.record_measurement";
  project_lifecycle?: null;
  benefit_lifecycle?: null;
  project_charter?: null;
  project_metric?: null;
  project_measurement: {
    target: string | null;
    measure: string | null;
    value: string | null;
    measured_on: string | null;
  };
};
export function isWorkspaceProjectMeasurementProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceProjectMeasurementProposal {
  return p.type === "project.record_measurement";
}
export function emptyProjectMeasurementProposal(type: string) {
  if (type !== "project.record_measurement") return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the measurement before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    project_measurement: {
      target: null,
      measure: null,
      value: null,
      measured_on: null,
    },
  });
}
export type WorkspaceTrainingParticipantProposal = GembaWalkBase & {
  [
    P in
      | keyof GembaWalkPayloads
      | keyof MaturityPayloads
      | keyof CiProjectBenefitPayloads
  ]?: null;
} & {
  type:
    "training.add_session_participant" | "training.remove_session_participant";
  project_lifecycle?: null;
  benefit_lifecycle?: null;
  project_charter?: null;
  project_metric?: null;
  project_measurement?: null;
  training_participant: { session: string | null; person: string | null };
};
export function isWorkspaceTrainingParticipantProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceTrainingParticipantProposal {
  return (
    p.type === "training.add_session_participant" ||
    p.type === "training.remove_session_participant"
  );
}
export function emptyTrainingParticipantProposal(
  type: WorkspaceTrainingParticipantProposal["type"] = "training.add_session_participant",
) {
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the participant before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    training_participant: { session: null, person: null },
  });
}
export function isWorkspaceBenefitLifecycleProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceBenefitLifecycleProposal {
  return WORKSPACE_BENEFIT_LIFECYCLE_TYPES.some((t) => t === p.type);
}
export function emptyBenefitLifecycleProposal(type: string) {
  const i = WORKSPACE_BENEFIT_LIFECYCLE_TYPES.findIndex((t) => t === type);
  if (i < 0) return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the Benefit lifecycle change before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    benefit_lifecycle: {
      action: WORKSPACE_BENEFIT_LIFECYCLE_ACTIONS[i],
      target: null,
    },
  });
}
export function isWorkspaceProjectLifecycleProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceProjectLifecycleProposal {
  return WORKSPACE_PROJECT_LIFECYCLE_TYPES.some((t) => t === p.type);
}
export function emptyProjectLifecycleProposal(type: string) {
  const i = WORKSPACE_PROJECT_LIFECYCLE_TYPES.findIndex((t) => t === type);
  if (i < 0) return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the project lifecycle change before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    project_lifecycle: {
      action: WORKSPACE_PROJECT_LIFECYCLE_ACTIONS[i],
      target: null,
    },
  });
}
export function isWorkspaceCiProjectBenefitProposal(
  p: WorkspaceRecordProposal,
): p is WorkspaceCiProjectBenefitProposal {
  return WORKSPACE_CI_PROJECT_BENEFIT_TYPES.some((t) => t === p.type);
}
const CI_PROJECT_BENEFIT_FIELDS = [
  ["target", "person", "role"],
  ["target", "phase"],
] as const;
export function emptyCiProjectBenefitProposal(type: string) {
  const i = WORKSPACE_CI_PROJECT_BENEFIT_TYPES.findIndex((t) => t === type);
  if (i < 0) return undefined;
  return parseWorkspaceRecordProposal({
    type,
    why: "Check the CI Project change before approving.",
    ...Object.fromEntries(
      [...MATURITY_BASE_KEYS, ...CI_PROJECT_BENEFIT_KEYS].map((k) => [k, null]),
    ),
    [CI_PROJECT_BENEFIT_KEYS[i]!]: Object.fromEntries(
      CI_PROJECT_BENEFIT_FIELDS[i]!.map((k) => [k, null]),
    ),
  });
}
export const WORKSPACE_GEMBA_WALK_QUESTION_FIELDS = [
  "gemba_walk_target",
  "gemba_walk_definition",
  "gemba_walk_area",
  "gemba_walk_schedule",
  "gemba_walk_question",
  "gemba_walk_answer",
  "gemba_observation_text",
  "gemba_observation_type",
  "gemba_walk_summary",
  "gemba_action_title",
  "gemba_action_assignee",
  "gemba_action_due_date",
  "gemba_action_link",
  "gemba_walk_action",
] as const;

export const WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS = [
  "problem_statement_update_value",
  "target_condition_update_value",
  "sustain_plan_standardised",
  "sustain_plan_owner",
  "sustain_plan_monitoring",
  "sustain_plan_review_date",
  "lessons_learned_what_happened",
  "lessons_learned_what_learned",
  "case_close_outcome",
  "case_sustain_closure_rationale",
  "case_sustain_closure_action",
] as const;

export const WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS = [
  "cause_decision_hypothesis",
  "cause_verify_rationale",
  "cause_reject_rationale",
  "current_condition_verify_item",
  "current_condition_verify_rationale",
  "countermeasure_decision_target",
  "countermeasure_select_rationale",
  "countermeasure_reject_rationale",
  "countermeasure_link_causes",
] as const;

export const WORKSPACE_HYPOTHESIS_TEST_QUESTION_FIELDS = [
  "hypothesis_test_hypothesis",
  "hypothesis_test_question",
  "hypothesis_test_expected_result",
  "hypothesis_test_method",
  "hypothesis_test_owner",
  "hypothesis_test_planned_date",
  "hypothesis_test_target",
  "hypothesis_test_actual_result",
  "hypothesis_test_conclusion",
  "hypothesis_test_cancel_reason",
] as const;
export const WORKSPACE_BENEFIT_QUESTION_FIELDS = [
  "project_reference",
  "benefit_class",
  "benefit_type",
] as const;

export const WORKSPACE_QUESTION_FIELDS = [
  ...WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS,
  ...WORKSPACE_MATURITY_QUESTION_FIELDS,
  ...WORKSPACE_CI_PROJECT_BENEFIT_QUESTION_FIELDS,
  ...WORKSPACE_GEMBA_WALK_QUESTION_FIELDS,
  ...WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS,
  ...WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS,
  ...WORKSPACE_HYPOTHESIS_TEST_QUESTION_FIELDS,
  "case_stage",
  "case_reference",
  "case_activation_method",
  "containment_description",
  "current_condition_category",
  "countermeasure_title",
  "ps_action_context",
  "ps_action_item",
  "current_condition_statement",
  "hypothesis_statement",
  ...WORKSPACE_BENEFIT_QUESTION_FIELDS,
  ...WORKSPACE_SCHEDULE_QUESTION_FIELDS,
  ...SUGGESTION_REVIEW_QUESTION_FIELDS,
  ...RECOGNITION_QUESTION_FIELDS,
  ...SUGGESTION_IMPLEMENTATION_QUESTION_FIELDS,
  ...WORKSPACE_DRAFT_QUESTION_FIELDS,
  "programme_version_id",
  "category_id",
  "problem_or_opportunity",
  "proposed_idea",
  "title",
  "expected_benefit_summary",
  "action_title",
  "action_description",
  "action_reference",
  "action_status",
  "action_assignee",
  "priority",
  "due_date",
  "assignee_membership_id",
  "unit_name",
  "unit_parent",
  "unit_type",
  "setup_category_names",
  "setup_programme_name",
  "setup_review_target_days",
  "setup_threshold",
  "setup_areas",
  "setup_invite_email",
  "setup_invite_name",
  "setup_invite_access",
  "setup_skills_pack",
  "setup_ci_methodology",
  "setup_maturity_assessment_type",
  "setup_maturity_framework",
  "setup_five_s_standard",
  "setup_gemba_definition",
  "setup_shopfloor_unit",
  "intent",
  "other",
] as const;

export const WORKSPACE_ACTION_PRIORITIES = [
  "low",
  "normal",
  "high",
  "urgent",
] as const;
export type WorkspaceActionPriority =
  (typeof WORKSPACE_ACTION_PRIORITIES)[number];

export type WorkspaceQuestion = {
  id: string;
  prompt: string;
  field_key: (typeof WORKSPACE_QUESTION_FIELDS)[number] | null;
  options: Array<{ label: string; value: string | null }>;
  allow_custom: boolean;
};

export type WorkspaceQuestionCard = { questions: WorkspaceQuestion[] };

export type WorkspaceSuggestionDraft = {
  programme_version_id: string;
  category_id: string;
  title: string | null;
  problem_or_opportunity: string;
  proposed_idea: string;
  expected_benefit_summary: string | null;
};

export type WorkspaceActionDraft = {
  title: string;
  description: string | null;
  priority: WorkspaceActionPriority;
  due_date: string | null;
  assignee_membership_id: string | null;
};

export const WORKSPACE_ACTION_UPDATE_STATUSES = [
  "open",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type WorkspaceActionUpdate = {
  action: string;
  status: (typeof WORKSPACE_ACTION_UPDATE_STATUSES)[number] | null;
  due_date: string | null;
  clear_due_date: boolean;
  priority: WorkspaceActionPriority | null;
  assignee: string | null;
};
export type WorkspaceActionUpdateProposal = {
  type: "action.update";
  suggestion: null;
  unit: null;
  setup?: null;
  action: { updates: WorkspaceActionUpdate[] };
  why: string;
};

export type WorkspaceUnitDraft = {
  units: Array<{
    name: string;
    unit_type: CommonUnitTypeValue;
    parent?: string;
  }>;
  parent: "active_site";
};

export type WorkspaceUnitProposal = {
  type: "unit.create";
  suggestion: null;
  action: null;
  unit: WorkspaceUnitDraft;
  setup?: null;
  why: string;
};

export type WorkspaceUnitUpdate = {
  name: string;
  unit_type: CommonUnitTypeValue | null;
  new_name: string | null;
  parent: string | null;
  current_parent: string | null;
};

export type WorkspaceUnitUpdateProposal = {
  type: "unit.update";
  suggestion: null;
  action: null;
  unit: { updates: WorkspaceUnitUpdate[] };
  setup?: null;
  why: string;
};

export const WORKSPACE_SETUP_6B_TYPES = [
  "people_invitation.send",
  "maturity_quick_start.publish",
  "skills_quick_start.draft",
  "training_quick_start.publish",
] as const;
export type WorkspaceSetup6BType = (typeof WORKSPACE_SETUP_6B_TYPES)[number];

export function isWorkspaceSetup6BType(
  type: WorkspaceSetupType,
): type is WorkspaceSetup6BType {
  return WORKSPACE_SETUP_6B_TYPES.some((candidate) => candidate === type);
}

export const WORKSPACE_SETUP_TYPES = [
  "suggestion_categories.create",
  "suggestion_programme.publish",
  "five_s_quick_start.publish",
  "gemba_quick_start.publish",
  "ci_methodology_starter.publish",
  "maturity_assessment.start",
  "five_s_audit.start",
  "gemba_walk.start",
  ...WORKSPACE_SETUP_6B_TYPES,
] as const;
export type WorkspaceSetupType = (typeof WORKSPACE_SETUP_TYPES)[number];

export type WorkspaceSetupDraft = {
  names: string[] | null;
  name: string | null;
  review_target_days: number | null;
  threshold_percent: number | null;
  areas: "all_site_areas" | string[] | null;
  email?: string | null;
  display_name?: string | null;
  access?: string | null;
  pack?: string | null;
};

export type WorkspaceSetupProposal = {
  type: WorkspaceSetupType;
  suggestion: null;
  action: null;
  unit: null;
  setup: WorkspaceSetupDraft;
  why: string;
};
export type SetupWorkspaceRecordProposal = WorkspaceSetupProposal;

export function isWorkspaceSetupProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceSetupProposal {
  return WORKSPACE_SETUP_TYPES.some((type) => type === proposal.type);
}

export type WorkspaceDraftProposal =
  | {
      type: "problem_solving_case.create";
      suggestion: null;
      action: null;
      unit: null;
      setup: null;
      project: null;
      why: string;
      problem_solving_case: {
        title: string;
        organisation_unit_id: string | null;
        owner_membership_id: string | null;
        problem_statement: string | null;
        priority: ProblemSolvingPriority | null;
        severity: ProblemSolvingSeverity | null;
        method_version_id: string | null;
      };
    }
  | {
      type: "project.create";
      suggestion: null;
      action: null;
      unit: null;
      setup: null;
      problem_solving_case: null;
      why: string;
      project: {
        title: string;
        unit_id: string | null;
        owner_membership_id: string | null;
        problem_statement: string | null;
        objective: string | null;
        expected_impact_summary: string | null;
        priority: ProjectPriority | null;
        methodology_version_id: string | null;
      };
    };

export function isWorkspaceDraftProposal(
  proposal: WorkspaceRecordProposal,
): proposal is WorkspaceDraftProposal {
  return (
    proposal.type === "problem_solving_case.create" ||
    proposal.type === "project.create"
  );
}

export type WorkspaceRecordProposal =
  | WorkspaceLeanMaturityProposal
  | WorkspaceCiProjectBenefitProposal
  | WorkspaceProjectLifecycleProposal
  | WorkspaceBenefitLifecycleProposal
  | WorkspaceProjectCharterProposal
  | WorkspaceProjectMetricProposal
  | WorkspaceProjectMeasurementProposal
  | WorkspaceTrainingParticipantProposal
  | WorkspaceGembaWalkProposal
  | WorkspaceFiveSAuditProposal
  | WorkspaceCaseSustainClosureProposal
  | WorkspaceCauseCountermeasureDecisionProposal
  | WorkspaceHypothesisTestProposal
  | WorkspaceHypothesisProposal
  | WorkspaceStageMoveProposal
  | WorkspaceProblemSolvingActionProposal
  | WorkspaceCountermeasureProposal
  | WorkspaceCaseActivationProposal
  | WorkspaceCurrentConditionItemProposal
  | WorkspaceContainmentProposal
  | WorkspaceStandaloneBenefitProposal
  | WorkspaceProjectActionProposal
  | WorkspaceProjectBenefitProposal
  | WorkspaceSuggestionActionProposal
  | WorkspaceSuggestionProjectProposal
  | WorkspaceSuggestionImplementationProposal
  | WorkspaceRecognitionProposal
  | WorkspaceSuggestionReviewProposal
  | WorkspaceScheduleProposal
  | WorkspaceScheduleUpdateProposal
  | WorkspaceDraftProposal
  | WorkspaceSetupProposal
  | WorkspaceUnitProposal
  | WorkspaceUnitUpdateProposal
  | WorkspaceActionUpdateProposal
  | {
      type: "suggestion.create";
      suggestion: WorkspaceSuggestionDraft;
      action: null;
      unit: null;
      setup?: null;
      why: string;
    }
  | {
      type: "action.create";
      suggestion: null;
      action: WorkspaceActionDraft;
      unit: null;
      setup?: null;
      why: string;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUGGESTION_KEYS = [
  "programme_version_id",
  "category_id",
  "title",
  "problem_or_opportunity",
  "proposed_idea",
  "expected_benefit_summary",
];
const ACTION_KEYS = [
  "title",
  "description",
  "priority",
  "due_date",
  "assignee_membership_id",
];

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function plainText(value: unknown, limit: number, truncate = false) {
  if (typeof value !== "string" || (!truncate && value.length > limit))
    return undefined;
  const text = value
    .replace(/\s+/gu, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  return text.slice(0, limit).trimEnd() || undefined;
}

function uuid(value: unknown) {
  return typeof value === "string" && UUID.test(value)
    ? value.toLowerCase()
    : undefined;
}

function isoDate(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith("0000")
  )
    return undefined;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : undefined;
}

export function parseWorkspaceQuestionCard(
  value: unknown,
): WorkspaceQuestionCard | undefined {
  const card = record(value);
  if (!card || !Array.isArray(card.questions)) return undefined;
  const questions: WorkspaceQuestion[] = [];
  const seen = new Set<string>();
  for (const entry of card.questions.slice(0, 20)) {
    const question = record(entry);
    if (!question) continue;
    const id = plainText(question.id, 24);
    const prompt = plainText(question.prompt, 160, true);
    const field = question.field_key;
    if (
      !id ||
      !/^[a-z0-9_-]+$/i.test(id) ||
      !prompt ||
      seen.has(id) ||
      (field !== null &&
        !WORKSPACE_QUESTION_FIELDS.some((key) => key === field)) ||
      !Array.isArray(question.options) ||
      typeof question.allow_custom !== "boolean"
    )
      continue;
    const options: WorkspaceQuestion["options"] = [];
    for (const entry of question.options.slice(0, 30)) {
      const option = record(entry);
      if (!option) continue;
      const maxOption =
        WORKSPACE_CI_PROJECT_BENEFIT_QUESTION_FIELDS.some(
          (key) => key === field,
        ) ||
        WORKSPACE_MATURITY_QUESTION_FIELDS.some((key) => key === field) ||
        WORKSPACE_GEMBA_WALK_QUESTION_FIELDS.some((key) => key === field) ||
        WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS.some((key) => key === field) ||
        WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS.some(
          (key) => key === field,
        ) ||
        WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS.some(
          (key) => key === field,
        ) ||
        (typeof field === "string" && field.startsWith("hypothesis_test_")) ||
        field === "suggestion_reference" ||
        field === "project_reference" ||
        field === "case_reference" ||
        field === "case_stage" ||
        field === "case_activation_method" ||
        field === "recognition_recipient"
          ? 160
          : typeof field === "string" &&
              (field.startsWith("schedule_") ||
                field.startsWith("recognition_"))
            ? 120
            : 80;
      const label = plainText(option.label, maxOption, true);
      const value =
        option.value === null ? null : plainText(option.value, maxOption);
      if (
        !label ||
        value === undefined ||
        options.some((item) => item.label === label)
      )
        continue;
      options.push({ label, value });
      if (options.length === (field === "project_charter_field" ? 11 : 6))
        break;
    }
    // Preserve catalog questions with zero options for server-side explanation.
    if (
      !options.length &&
      !question.allow_custom &&
      ![
        ...WORKSPACE_DRAFT_QUESTION_FIELDS,
        ...WORKSPACE_SCHEDULE_QUESTION_FIELDS,
        ...SUGGESTION_REVIEW_QUESTION_FIELDS,
        ...RECOGNITION_QUESTION_FIELDS,
        ...SUGGESTION_IMPLEMENTATION_QUESTION_FIELDS,
        ...WORKSPACE_BENEFIT_QUESTION_FIELDS,
        "programme_version_id",
        "category_id",
        "priority",
        "assignee_membership_id",
        "unit_type",
        "action_reference",
        "action_status",
        "action_assignee",
        "unit_parent",
        "setup_category_names",
        "setup_programme_name",
        "setup_review_target_days",
        "setup_threshold",
        "setup_areas",
        "setup_invite_email",
        "setup_invite_name",
        "setup_invite_access",
        "setup_skills_pack",
        "setup_ci_methodology",
        "setup_maturity_assessment_type",
        "setup_maturity_framework",
        "setup_five_s_standard",
        "setup_gemba_definition",
        "setup_shopfloor_unit",
      ].some((key) => key === field)
    )
      continue;
    questions.push({
      id,
      prompt,
      field_key: field as WorkspaceQuestion["field_key"],
      options,
      allow_custom: question.allow_custom,
    });
    seen.add(id);
    if (questions.length === 3) break;
  }
  return questions.length ? { questions } : undefined;
}

const SETUP_KEYS = [
  "names",
  "name",
  "review_target_days",
  "threshold_percent",
  "areas",
];

const SETUP_6B_KEYS = ["email", "display_name", "access", "pack"] as const;

function setupName(value: unknown, limit: number) {
  const text = plainText(value, limit);
  if (!text) return undefined;
  const identity = text.normalize("NFKC");
  return /[<>]/u.test(identity) ||
    /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(identity)
    ? undefined
    : text;
}

function setupNames(value: unknown, count: number, limit: number) {
  if (!Array.isArray(value) || value.length < 1 || value.length > count)
    return undefined;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const valueItem of value) {
    const name = setupName(valueItem, limit);
    if (!name) return undefined;
    const key = name.normalize("NFKC").toLowerCase();
    if (seen.has(key)) return undefined;
    seen.add(key);
    names.push(name);
  }
  return names;
}

function parseWorkspaceSetup(
  type: WorkspaceSetupType,
  value: unknown,
): WorkspaceSetupDraft | undefined {
  const draft = record(value);
  if (
    !draft ||
    !exactKeys(draft, [
      ...SETUP_KEYS,
      ...SETUP_6B_KEYS.filter((key) => Object.hasOwn(draft, key)),
    ])
  )
    return undefined;
  const setup: WorkspaceSetupDraft = {
    names: null,
    name: null,
    review_target_days: null,
    threshold_percent: null,
    areas: null,
  };
  const newer = { email: null, display_name: null, access: null, pack: null };
  if (isWorkspaceSetup6BType(type)) {
    if (SETUP_KEYS.some((key) => draft[key] !== null)) return undefined;
    const used =
      type === "people_invitation.send"
        ? ["email", "display_name", "access"]
        : type === "maturity_quick_start.publish"
          ? []
          : ["pack"];
    if (
      SETUP_6B_KEYS.some(
        (key) =>
          !used.includes(key) &&
          Object.hasOwn(draft, key) &&
          draft[key] !== null,
      )
    )
      return undefined;
    if (type === "people_invitation.send") {
      const email =
        typeof draft.email === "string" ? draft.email.trim().toLowerCase() : "";
      const access = setupName(draft.access, 120);
      const displayName =
        draft.display_name == null ? null : setupName(draft.display_name, 120);
      if (
        !email ||
        email.length > 254 ||
        !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email) ||
        /[\p{Cc}\p{Cf}]/u.test(email) ||
        !access ||
        displayName === undefined
      )
        return undefined;
      return { ...setup, ...newer, email, display_name: displayName, access };
    }
    const pack = draft.pack ?? null;
    const allowed =
      type === "skills_quick_start.draft"
        ? ["leh-general-manufacturing-skills", "leh-food-production-skills"]
        : type === "training_quick_start.publish"
          ? ["leh-manufacturing-training-starter"]
          : [];
    if (pack !== null && (typeof pack !== "string" || !allowed.includes(pack)))
      return undefined;
    return { ...setup, ...newer, pack };
  }
  if (
    SETUP_6B_KEYS.some(
      (key) => Object.hasOwn(draft, key) && draft[key] !== null,
    )
  )
    return undefined;
  if (type === "five_s_audit.start" || type === "gemba_walk.start") {
    if (
      SETUP_KEYS.some(
        (key) => key !== "name" && key !== "areas" && draft[key] !== null,
      )
    )
      return undefined;
    const name = draft.name === null ? null : setupName(draft.name, 200);
    const areas = draft.areas === null ? null : setupNames(draft.areas, 1, 120);
    if (
      name === undefined ||
      areas === undefined ||
      (typeof draft.name === "string" && /[\p{Cc}\p{Cf}]/u.test(draft.name)) ||
      (Array.isArray(draft.areas) &&
        draft.areas.some(
          (v) => typeof v === "string" && /[\p{Cc}\p{Cf}]/u.test(v),
        ))
    )
      return undefined;
    return { ...setup, name, areas };
  }
  if (type === "maturity_assessment.start") {
    if (
      SETUP_KEYS.some(
        (key) => key !== "name" && key !== "names" && draft[key] !== null,
      ) ||
      (draft.name !== "self" && draft.name !== "formal")
    )
      return undefined;
    const names = draft.names === null ? null : setupNames(draft.names, 1, 200);
    if (names === undefined) return undefined;
    return { ...setup, name: draft.name, names };
  }
  if (type === "ci_methodology_starter.publish") {
    if (SETUP_KEYS.some((key) => key !== "name" && draft[key] !== null))
      return undefined;
    const starter = CI_METHODOLOGY_STARTERS.find(
      ({ code }) => code === draft.name,
    );
    return starter ? { ...setup, name: starter.code } : undefined;
  }
  if (type === "suggestion_categories.create") {
    if (SETUP_KEYS.some((key) => key !== "names" && draft[key] !== null))
      return undefined;
    const names = setupNames(draft.names, 5, 120);
    return names ? { ...setup, names } : undefined;
  }
  if (type === "suggestion_programme.publish") {
    if (
      draft.names !== null ||
      draft.threshold_percent !== null ||
      draft.areas !== null
    )
      return undefined;
    const name = setupName(draft.name, 160);
    const days = draft.review_target_days;
    if (
      !name ||
      (days !== null &&
        (typeof days !== "number" ||
          !Number.isInteger(days) ||
          days < 1 ||
          days > 365))
    )
      return undefined;
    return { ...setup, name, review_target_days: days };
  }
  if (
    draft.names !== null ||
    draft.name !== null ||
    draft.review_target_days !== null
  )
    return undefined;
  const threshold = draft.threshold_percent;
  if (
    threshold !== null &&
    (type !== "five_s_quick_start.publish" ||
      typeof threshold !== "number" ||
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 100 ||
      Number(threshold.toFixed(2)) !== threshold)
  )
    return undefined;
  const areas =
    draft.areas === null || draft.areas === "all_site_areas"
      ? draft.areas
      : setupNames(draft.areas, 20, 80);
  if (areas === undefined) return undefined;
  return { ...setup, threshold_percent: threshold, areas };
}

export function parseWorkspaceRecordProposal(
  value: unknown,
): WorkspaceRecordProposal | undefined {
  const proposal = record(value);
  if (
    !proposal ||
    !exactKeys(proposal, [
      "type",
      "suggestion",
      "action",
      "unit",
      "why",
      ...CI_PROJECT_BENEFIT_KEYS.filter((k) => Object.hasOwn(proposal, k)),
      ...MATURITY_KEYS.filter((k) => Object.hasOwn(proposal, k)),
      ...GEMBA_WALK_KEYS.filter((k) => Object.hasOwn(proposal, k)),
      ...FIVE_S_AUDIT_KEYS.filter((k) => Object.hasOwn(proposal, k)),
      ...CASE_SUSTAIN_CLOSURE_KEYS.filter((k) => Object.hasOwn(proposal, k)),
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS.filter((k) =>
        Object.hasOwn(proposal, k),
      ),
      ...[
        "hypothesis_test_create",
        "hypothesis_test_complete",
        "hypothesis_test_cancel",
      ].filter((k) => Object.hasOwn(proposal, k)),
      ...(Object.hasOwn(proposal, "stage_move") ? ["stage_move"] : []),
      ...(Object.hasOwn(proposal, "hypothesis") ? ["hypothesis"] : []),
      ...(Object.hasOwn(proposal, "case_activation")
        ? ["case_activation"]
        : []),
      ...(Object.hasOwn(proposal, "problem_solving_action")
        ? ["problem_solving_action"]
        : []),
      ...(Object.hasOwn(proposal, "countermeasure") ? ["countermeasure"] : []),
      ...(Object.hasOwn(proposal, "current_condition_item")
        ? ["current_condition_item"]
        : []),
      ...(Object.hasOwn(proposal, "containment") ? ["containment"] : []),
      ...(Object.hasOwn(proposal, "standalone_benefit")
        ? ["standalone_benefit"]
        : []),
      ...(Object.hasOwn(proposal, "project_action") ? ["project_action"] : []),
      ...(Object.hasOwn(proposal, "project_benefit")
        ? ["project_benefit"]
        : []),
      ...(Object.hasOwn(proposal, "suggestion_action")
        ? ["suggestion_action"]
        : []),
      ...(Object.hasOwn(proposal, "suggestion_project")
        ? ["suggestion_project"]
        : []),
      ...(Object.hasOwn(proposal, "suggestion_implementation")
        ? ["suggestion_implementation"]
        : []),
      ...(Object.hasOwn(proposal, "recognition") ? ["recognition"] : []),
      ...(Object.hasOwn(proposal, "suggestion_review")
        ? ["suggestion_review"]
        : []),
      ...(Object.hasOwn(proposal, "schedule") ? ["schedule"] : []),
      ...(Object.hasOwn(proposal, "setup") ? ["setup"] : []),
      ...(Object.hasOwn(proposal, "problem_solving_case")
        ? ["problem_solving_case"]
        : []),
      ...(Object.hasOwn(proposal, "project") ? ["project"] : []),
    ])
  )
    return undefined;
  const why = plainText(proposal.why, 600);
  if (!why) return undefined;
  const testKeys = [
    "hypothesis_test_create",
    "hypothesis_test_complete",
    "hypothesis_test_cancel",
  ] as const;
  const testTypes = [
    "problem_solving.create_hypothesis_test",
    "problem_solving.complete_hypothesis_test",
    "problem_solving.cancel_hypothesis_test",
  ] as const;
  const ciProjectBenefitIndex = WORKSPACE_CI_PROJECT_BENEFIT_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  const lifecycleIndex = WORKSPACE_PROJECT_LIFECYCLE_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  const benefitLifecycleIndex = WORKSPACE_BENEFIT_LIFECYCLE_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  const trainingParticipant =
    proposal.type === "training.add_session_participant" ||
    proposal.type === "training.remove_session_participant";
  if (
    ciProjectBenefitIndex >= 0 ||
    lifecycleIndex >= 0 ||
    benefitLifecycleIndex >= 0 ||
    proposal.type === "project.edit_charter" ||
    proposal.type === "project.add_metric" ||
    proposal.type === "project.record_measurement" ||
    trainingParticipant
  ) {
    const selectedKey = trainingParticipant
      ? "training_participant"
      : proposal.type === "project.record_measurement"
        ? "project_measurement"
        : proposal.type === "project.add_metric"
          ? "project_metric"
          : proposal.type === "project.edit_charter"
            ? "project_charter"
            : benefitLifecycleIndex >= 0
              ? "benefit_lifecycle"
              : lifecycleIndex >= 0
                ? "project_lifecycle"
                : CI_PROJECT_BENEFIT_KEYS[ciProjectBenefitIndex]!;
    const baseKeys = MATURITY_BASE_KEYS;
    const nullableKeys = [
      ...testKeys,
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS,
      ...CASE_SUSTAIN_CLOSURE_KEYS,
      ...FIVE_S_AUDIT_KEYS,
      ...GEMBA_WALK_KEYS,
      ...MATURITY_KEYS,
      ...CI_PROJECT_BENEFIT_KEYS,
    ];
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      nullableKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    const fields = trainingParticipant
      ? ["session", "person"]
      : proposal.type === "project.record_measurement"
        ? ["target", "measure", "value", "measured_on"]
        : proposal.type === "project.add_metric"
          ? ["target", "name", "unit", "baseline", "target_value"]
          : proposal.type === "project.edit_charter"
            ? ["field", "target", "value"]
            : lifecycleIndex >= 0 || benefitLifecycleIndex >= 0
              ? ["action", "target"]
              : CI_PROJECT_BENEFIT_FIELDS[ciProjectBenefitIndex]!;
    const completionFields = [
      "outcome_summary",
      "lessons_learned",
      "sustainment_summary",
    ] as const;
    if (
      !d ||
      !exactKeys(
        d,
        lifecycleIndex >= 0
          ? [...fields, ...completionFields.filter((k) => Object.hasOwn(d, k))]
          : fields,
      )
    )
      return undefined;
    if (
      lifecycleIndex >= 0 &&
      proposal.type !== "project.complete" &&
      completionFields.some((k) => Object.hasOwn(d, k) && d[k] !== null)
    )
      return undefined;
    const parsed: Record<string, string | null> = {};
    if (proposal.type === "project.complete") {
      for (const key of completionFields) {
        const value = d[key];
        if (value == null) parsed[key] = null;
        else if (
          typeof value !== "string" ||
          value.length > 8000 ||
          !value.trim()
        )
          return undefined;
        else parsed[key] = value;
      }
    }
    for (const field of fields) {
      const v = d[field];
      if (v === null) {
        parsed[field] = null;
        continue;
      }
      if (
        (selectedKey === "project_metric" && field !== "target") ||
        (selectedKey === "project_measurement" &&
          ["value", "measured_on"].includes(field))
      ) {
        // The planner validates grounded values and explains invalid or missing
        // input. Keep model text intact to avoid turning an error into an
        // unintended value (for example, converting a decimal to a number).
        if (typeof v !== "string" || v.length > 36000) return undefined;
        parsed[field] = v;
        continue;
      }
      if (field === "value" && selectedKey === "project_charter") {
        if (typeof v !== "string" || v.length > 8000 || !v.trim())
          return undefined;
        parsed[field] = v;
        continue;
      }
      if (
        typeof v !== "string" ||
        !v.trim() ||
        v.trim().length > 1024 ||
        /[<>]/u.test(v) ||
        /[\p{Cc}\p{Cf}]/u.test(v) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) ||
        (field === "field" &&
          !WORKSPACE_PROJECT_CHARTER_FIELDS.some((f) => f === v)) ||
        (field === "role" &&
          !WORKSPACE_PROJECT_TEAM_ROLES.some((r) => r === v)) ||
        (field === "action" &&
          v !==
            (benefitLifecycleIndex >= 0
              ? WORKSPACE_BENEFIT_LIFECYCLE_ACTIONS[benefitLifecycleIndex]
              : WORKSPACE_PROJECT_LIFECYCLE_ACTIONS[lifecycleIndex]))
      )
        return undefined;
      parsed[field] = v.trim();
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        nullableKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: trainingParticipant
        ? proposal.type
        : proposal.type === "project.record_measurement"
          ? "project.record_measurement"
          : proposal.type === "project.add_metric"
            ? "project.add_metric"
            : proposal.type === "project.edit_charter"
              ? "project.edit_charter"
              : benefitLifecycleIndex >= 0
                ? WORKSPACE_BENEFIT_LIFECYCLE_TYPES[benefitLifecycleIndex]
                : lifecycleIndex >= 0
                  ? WORKSPACE_PROJECT_LIFECYCLE_TYPES[lifecycleIndex]
                  : WORKSPACE_CI_PROJECT_BENEFIT_TYPES[ciProjectBenefitIndex],
      [selectedKey]: parsed,
      why,
    } as
      | WorkspaceCiProjectBenefitProposal
      | WorkspaceProjectLifecycleProposal
      | WorkspaceBenefitLifecycleProposal
      | WorkspaceProjectCharterProposal
      | WorkspaceProjectMetricProposal
      | WorkspaceProjectMeasurementProposal
      | WorkspaceTrainingParticipantProposal;
  }
  if (
    CI_PROJECT_BENEFIT_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const maturityIndex = WORKSPACE_LEAN_MATURITY_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  if (maturityIndex >= 0) {
    const selectedKey = MATURITY_KEYS[maturityIndex]!;
    const baseKeys = MATURITY_BASE_KEYS;
    const nullableKeys = [
      ...testKeys,
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS,
      ...CASE_SUSTAIN_CLOSURE_KEYS,
      ...FIVE_S_AUDIT_KEYS,
      ...GEMBA_WALK_KEYS,
      ...MATURITY_KEYS,
    ];
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      nullableKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    const fields = MATURITY_FIELDS[maturityIndex]!;
    if (!d || !exactKeys(d, fields)) return undefined;
    const parsed: Record<string, string | boolean | null> = {};
    for (const field of fields) {
      const v = d[field];
      if (v === null) {
        parsed[field] = null;
        continue;
      }
      if (field === "not_applicable") {
        if (typeof v !== "boolean") return undefined;
        parsed[field] = v;
        continue;
      }
      if (typeof v !== "string") return undefined;

      if (field === "assessment_type" && !["formal", "self"].includes(v))
        return undefined;
      if (field === "note_kind" && !["criterion", "question"].includes(v))
        return undefined;
      if (
        field === "priority" &&
        !WORKSPACE_ACTION_PRIORITIES.some((p) => p === v)
      )
        return undefined;
      if (field === "due_date" && !isoDate(v)) return undefined;
      const limit = ["answer", "note", "description"].includes(field)
        ? 4000
        : field === "title"
          ? 200
          : 1024;
      const text = v.trim();
      const optionalBlank = field === "description";
      if (
        /[<>]/u.test(v) ||
        /[\p{Cc}\p{Cf}]/u.test(v.replace(/[\t\r\n]/g, "")) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) ||
        text.length > limit ||
        (!text && !optionalBlank)
      )
        return undefined;
      parsed[field] = text || null;
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        nullableKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: WORKSPACE_LEAN_MATURITY_TYPES[maturityIndex],
      [selectedKey]: parsed,
      why,
    } as WorkspaceLeanMaturityProposal;
  }
  if (
    MATURITY_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const gembaIndex = WORKSPACE_GEMBA_WALK_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  if (gembaIndex >= 0) {
    const selectedKey = GEMBA_WALK_KEYS[gembaIndex]!;
    const baseKeys = [
      "suggestion",
      "action",
      "unit",
      "setup",
      "problem_solving_case",
      "project",
      "schedule",
      "suggestion_review",
      "recognition",
      "suggestion_implementation",
      "suggestion_project",
      "suggestion_action",
      "project_benefit",
      "project_action",
      "standalone_benefit",
      "containment",
      "current_condition_item",
      "hypothesis",
      "countermeasure",
      "case_activation",
      "stage_move",
      "problem_solving_action",
    ] as const;

    const nullableKeys = [
      ...testKeys,
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS,
      ...CASE_SUSTAIN_CLOSURE_KEYS,
      ...FIVE_S_AUDIT_KEYS,
      ...GEMBA_WALK_KEYS,
    ];
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      nullableKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    const fields = [
      ["definition", "area", "schedule"],
      ["target", "question", "answer", "not_applicable"],
      [
        "target",
        "observation",
        "section",
        "question",
        "severity",
        "priority",
        "observation_type",
      ],
      [
        "target",
        "title",
        "description",
        "assignee",
        "due_date",
        "priority",
        "section",
        "question",
        "observation",
      ],
      ["target", "summary"],
    ][gembaIndex]!;
    if (!d || !exactKeys(d, fields)) return undefined;
    const parsed: Record<string, string | boolean | null> = {};
    for (const field of fields) {
      const v = d[field];
      if (v === null) {
        parsed[field] = null;
        continue;
      }
      if (field === "not_applicable") {
        if (typeof v !== "boolean") return undefined;
        parsed[field] = v;
        continue;
      }
      if (typeof v !== "string") return undefined;
      if (field === "observation_type") {
        const known = GEMBA_OBSERVATION_TYPES.some(
          (kind) =>
            kind === v ||
            formatGembaObservationType(kind).toLowerCase() ===
              v.trim().toLowerCase(),
        );
        if (!known) return undefined;
      }
      if (field === "due_date") {
        const date = isoDate(v);
        if (!date) return undefined;
        parsed[field] = date;
        continue;
      }
      if (field === "priority" && selectedKey === "gemba_action_create") {
        if (!WORKSPACE_ACTION_PRIORITIES.some((p) => p === v)) return undefined;
        parsed[field] = v;
        continue;
      }
      const limit =
        field === "answer" || field === "description" || field === "summary"
          ? 4000
          : field === "observation" || field === "question"
            ? 2000
            : field === "title"
              ? 200
              : field === "severity" || field === "priority"
                ? 100
                : field === "target"
                  ? 512
                  : 160;
      const text = v.trim();
      const optionalBlank =
        field === "description" ||
        field === "summary" ||
        field === "severity" ||
        (field === "priority" && selectedKey === "gemba_observation_create");
      if (
        /[<>]/u.test(v) ||
        /[\p{Cc}\p{Cf}]/u.test(v.replace(/[\t\r\n]/g, "")) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) ||
        text.length > limit ||
        (!text && !optionalBlank)
      )
        return undefined;
      parsed[field] = text || null;
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        nullableKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: WORKSPACE_GEMBA_WALK_TYPES[gembaIndex],
      [selectedKey]: parsed,
      why,
    } as WorkspaceGembaWalkProposal;
  }
  if (
    GEMBA_WALK_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const fiveSIndex = WORKSPACE_FIVE_S_AUDIT_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  if (fiveSIndex >= 0) {
    const selectedKey = FIVE_S_AUDIT_KEYS[fiveSIndex]!;
    const baseKeys = [
      "suggestion",
      "action",
      "unit",
      "setup",
      "problem_solving_case",
      "project",
      "schedule",
      "suggestion_review",
      "recognition",
      "suggestion_implementation",
      "suggestion_project",
      "suggestion_action",
      "project_benefit",
      "project_action",
      "standalone_benefit",
      "containment",
      "current_condition_item",
      "hypothesis",
      "countermeasure",
      "case_activation",
      "stage_move",
      "problem_solving_action",
    ] as const;

    const nullableKeys = [
      ...testKeys,
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS,
      ...CASE_SUSTAIN_CLOSURE_KEYS,
      ...FIVE_S_AUDIT_KEYS,
    ];
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      nullableKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    const fields = [
      ["standard", "area", "schedule"],
      ["target", "question", "answer", "not_applicable"],
      [
        "target",
        "observation",
        "section",
        "question",
        "severity",
        "priority",
        "action_required",
      ],
      [
        "target",
        "title",
        "description",
        "assignee",
        "due_date",
        "priority",
        "section",
        "question",
        "finding",
      ],
      ["target"],
    ][fiveSIndex]!;
    if (!d || !exactKeys(d, fields)) return undefined;
    const parsed: Record<string, string | boolean | null> = {};
    for (const field of fields) {
      const v = d[field];
      if (v === null) {
        parsed[field] = null;
        continue;
      }
      if (field === "not_applicable" || field === "action_required") {
        if (typeof v !== "boolean") return undefined;
        parsed[field] = v;
        continue;
      }
      if (typeof v !== "string") return undefined;
      if (field === "due_date") {
        const date = isoDate(v);
        if (!date) return undefined;
        parsed[field] = date;
        continue;
      }
      if (field === "priority" && selectedKey === "five_s_action_create") {
        if (!WORKSPACE_ACTION_PRIORITIES.some((p) => p === v)) return undefined;
        parsed[field] = v;
        continue;
      }
      const limit =
        field === "answer" || field === "description"
          ? 4000
          : field === "observation" ||
              field === "question" ||
              field === "finding"
            ? 2000
            : field === "title"
              ? 200
              : field === "severity" || field === "priority"
                ? 100
                : 160;
      const text = v.trim();
      const optionalBlank =
        field === "description" ||
        field === "severity" ||
        (field === "priority" && selectedKey === "five_s_finding_create");
      if (
        /[<>]/u.test(v) ||
        /[\p{Cc}\p{Cf}]/u.test(v.replace(/[\t\r\n]/g, "")) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) ||
        text.length > limit ||
        (!text && !optionalBlank)
      )
        return undefined;
      parsed[field] = text || null;
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        nullableKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: WORKSPACE_FIVE_S_AUDIT_TYPES[fiveSIndex],
      [selectedKey]: parsed,
      why,
    } as WorkspaceFiveSAuditProposal;
  }
  if (
    FIVE_S_AUDIT_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const sustainIndex = WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  if (sustainIndex >= 0) {
    const selectedKey = CASE_SUSTAIN_CLOSURE_KEYS[sustainIndex]!;
    const baseKeys = [
      "suggestion",
      "action",
      "unit",
      "setup",
      "problem_solving_case",
      "project",
      "schedule",
      "suggestion_review",
      "recognition",
      "suggestion_implementation",
      "suggestion_project",
      "suggestion_action",
      "project_benefit",
      "project_action",
      "standalone_benefit",
      "containment",
      "current_condition_item",
      "hypothesis",
      "countermeasure",
      "case_activation",
      "stage_move",
      "problem_solving_action",
    ] as const;

    const nullableKeys = [
      ...testKeys,
      ...CAUSE_COUNTERMEASURE_DECISION_KEYS,
      ...CASE_SUSTAIN_CLOSURE_KEYS,
    ];
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      nullableKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    if (!d) return undefined;
    const fields = [
      ["target", "problem_statement", "edit_mode", "find_text"],
      ["target", "target_condition", "edit_mode", "find_text"],
      ["target", "standardised", "owner", "monitoring", "review_date"],
      [
        "target",
        "what_happened",
        "what_learned",
        "standardise",
        "apply_elsewhere",
        "notes",
      ],
      ["target", "closure_outcome", "rationale"],
    ][sustainIndex]!;
    if (!exactKeys(d, fields)) return undefined;
    const parsed: Record<string, string | null> = {};
    for (const field of fields) {
      const v = d[field];
      if (v === null) {
        parsed[field] = null;
        continue;
      }
      if (typeof v !== "string") return undefined;
      if (field === "edit_mode") {
        if (!["set", "append", "replace"].includes(v)) return undefined;
        parsed[field] = v;
        continue;
      }
      if (field === "closure_outcome") {
        if (!CLOSURE_OUTCOMES.some((o) => o === v)) return undefined;
        parsed[field] = v;
        continue;
      }
      if (field === "review_date") {
        const date = isoDate(v);
        if (!date) return undefined;
        parsed[field] = date;
        continue;
      }
      // Preserve user's text, including meaningful internal line breaks. Never
      // truncate a field or admit raw record IDs, markup or control characters.
      const limit = field === "target" || field === "owner" ? 160 : 4000;
      const text = v.trim();
      const optionalBlank =
        (selectedKey === "lessons_learned_create" &&
          ["standardise", "apply_elsewhere", "notes"].includes(field)) ||
        (selectedKey === "case_close" && field === "rationale");
      if (
        /[<>]/u.test(v) ||
        /[\p{Cc}\p{Cf}]/u.test(v.replace(/[\t\r\n]/g, "")) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) ||
        text.length > limit ||
        (!text && !optionalBlank)
      )
        return undefined;
      parsed[field] = text || null;
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        nullableKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: WORKSPACE_CASE_SUSTAIN_CLOSURE_TYPES[sustainIndex],
      [selectedKey]: parsed,
      why,
    } as WorkspaceCaseSustainClosureProposal;
  }
  if (
    CASE_SUSTAIN_CLOSURE_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const decisionIndex = WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES.findIndex(
    (type) => type === proposal.type,
  );
  if (decisionIndex >= 0) {
    const selectedKey = CAUSE_COUNTERMEASURE_DECISION_KEYS[decisionIndex]!;
    const baseKeys = [
      "suggestion",
      "action",
      "unit",
      "setup",
      "problem_solving_case",
      "project",
      "schedule",
      "suggestion_review",
      "recognition",
      "suggestion_implementation",
      "suggestion_project",
      "suggestion_action",
      "project_benefit",
      "project_action",
      "standalone_benefit",
      "containment",
      "current_condition_item",
      "hypothesis",
      "countermeasure",
      "case_activation",
      "stage_move",
      "problem_solving_action",
    ] as const;
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      [...testKeys, ...CAUSE_COUNTERMEASURE_DECISION_KEYS].some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    if (!d) return undefined;
    const selector =
      decisionIndex < 2
        ? "hypothesis"
        : decisionIndex === 2
          ? "item"
          : "countermeasure";
    const lastKey = decisionIndex === 5 ? "causes" : "rationale";
    if (!exactKeys(d, ["target", selector, lastKey])) return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) &&
            v.trim().length > 0 &&
            v.trim().length <= max
          ? v.trim()
          : undefined;
    const target = safe(d.target, 160);
    const recordSelector = safe(d[selector], 2000);
    if (target === undefined || recordSelector === undefined) return undefined;
    let extra: string | string[] | null;
    if (decisionIndex === 5) {
      if (d.causes === null) extra = null;
      else {
        if (
          !Array.isArray(d.causes) ||
          d.causes.length < 1 ||
          d.causes.length > 5
        )
          return undefined;
        const causes = d.causes.map((v) => safe(v, 2000));
        if (causes.some((v) => typeof v !== "string")) return undefined;
        const strings = causes as string[];
        if (
          new Set(
            strings.map((v) =>
              v.normalize("NFKC").toLowerCase().replace(/\s+/g, " "),
            ),
          ).size !== strings.length
        )
          return undefined;
        extra = strings;
      }
    } else {
      const rationale = safe(d.rationale, decisionIndex === 2 ? 2000 : 4000);
      if (rationale === undefined) return undefined;
      extra = rationale;
    }
    return {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        [...testKeys, ...CAUSE_COUNTERMEASURE_DECISION_KEYS]
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      type: WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_TYPES[decisionIndex],
      [selectedKey]: { target, [selector]: recordSelector, [lastKey]: extra },
      why,
    } as WorkspaceCauseCountermeasureDecisionProposal;
  }
  if (
    CAUSE_COUNTERMEASURE_DECISION_KEYS.some(
      (k) => Object.hasOwn(proposal, k) && proposal[k] !== null,
    )
  )
    return undefined;
  const testIndex = testTypes.findIndex((v) => v === proposal.type);
  if (testIndex >= 0) {
    const selectedKey = testKeys[testIndex]!;
    const baseKeys = [
      "suggestion",
      "action",
      "unit",
      "setup",
      "problem_solving_case",
      "project",
      "schedule",
      "suggestion_review",
      "recognition",
      "suggestion_implementation",
      "suggestion_project",
      "suggestion_action",
      "project_benefit",
      "project_action",
      "standalone_benefit",
      "containment",
      "current_condition_item",
      "hypothesis",
      "countermeasure",
      "case_activation",
      "stage_move",
      "problem_solving_action",
    ] as const;
    if (
      baseKeys.some((k) => proposal[k] !== null) ||
      testKeys.some(
        (k) =>
          k !== selectedKey &&
          Object.hasOwn(proposal, k) &&
          proposal[k] !== null,
      )
    )
      return undefined;
    const d = record(proposal[selectedKey]);
    if (!d) return undefined;
    const base = {
      ...Object.fromEntries(baseKeys.map((k) => [k, null])),
      ...Object.fromEntries(
        testKeys
          .filter((k) => k !== selectedKey && Object.hasOwn(proposal, k))
          .map((k) => [k, null]),
      ),
      why,
    };
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v) &&
            v.trim().length > 0 &&
            v.trim().length <= max
          ? v.trim()
          : undefined;
    const target = safe(d.target, 160);
    const hypothesis = safe(d.hypothesis, 2000);
    if (target === undefined || hypothesis === undefined) return undefined;
    if (testIndex === 0) {
      if (
        !exactKeys(d, [
          "target",
          "hypothesis",
          "test_question",
          "expected_result",
          "method",
          "owner",
          "planned_date",
        ])
      )
        return undefined;
      const test_question = safe(d.test_question, 2000);
      const expected_result = safe(d.expected_result, 2000);
      const method = safe(d.method, 4000);
      const owner = safe(d.owner, 160);
      const planned_date =
        d.planned_date === null ? null : isoDate(d.planned_date);
      if (
        test_question === undefined ||
        expected_result === undefined ||
        method === undefined ||
        owner === undefined ||
        planned_date === undefined
      )
        return undefined;
      return {
        ...base,
        type: testTypes[0],
        hypothesis_test_create: {
          target,
          hypothesis,
          test_question,
          expected_result,
          method,
          owner,
          planned_date,
        },
      } as WorkspaceHypothesisTestCreateProposal;
    }
    const test = safe(d.test, 2000);
    if (test === undefined) return undefined;
    if (testIndex === 1) {
      if (
        !exactKeys(d, [
          "target",
          "hypothesis",
          "test",
          "actual_result",
          "conclusion",
        ])
      )
        return undefined;
      const actual_result = safe(d.actual_result, 4000);
      const conclusion =
        d.conclusion === null
          ? null
          : (["supports", "refutes", "inconclusive"] as const).find(
              (v) => v === d.conclusion,
            );
      if (actual_result === undefined || conclusion === undefined)
        return undefined;
      return {
        ...base,
        type: testTypes[1],
        hypothesis_test_complete: {
          target,
          hypothesis,
          test,
          actual_result,
          conclusion,
        },
      } as WorkspaceHypothesisTestCompleteProposal;
    }
    if (!exactKeys(d, ["target", "hypothesis", "test", "reason"]))
      return undefined;
    const reason = safe(d.reason, 2000);
    if (reason === undefined) return undefined;
    return {
      ...base,
      type: testTypes[2],
      hypothesis_test_cancel: { target, hypothesis, test, reason },
    } as WorkspaceHypothesisTestCancelProposal;
  }
  if (testKeys.some((k) => Object.hasOwn(proposal, k) && proposal[k] !== null))
    return undefined;
  if (proposal.type === "problem_solving.create_action") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
        "hypothesis",
        "countermeasure",
        "case_activation",
        "stage_move",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.problem_solving_action);
    if (
      !d ||
      !exactKeys(d, [
        "target",
        "context_role",
        "linked_item",
        "title",
        "description",
        "expected_result",
        "priority",
        "due_date",
        "assignee",
      ])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      title = safe(d.title, 200),
      description = safe(d.description, 4000),
      expected_result = safe(d.expected_result, 2000),
      linked_item = safe(d.linked_item, 2000),
      assignee = safe(d.assignee, 160),
      context_role =
        d.context_role === null
          ? null
          : (["containment", "countermeasure", "sustainment"] as const).find(
              (v) => v === d.context_role,
            ),
      priority =
        d.priority === null
          ? null
          : WORKSPACE_ACTION_PRIORITIES.find((v) => v === d.priority),
      due_date = d.due_date === null ? null : isoDate(d.due_date);
    if (
      target === undefined ||
      title === undefined ||
      description === undefined ||
      expected_result === undefined ||
      linked_item === undefined ||
      assignee === undefined ||
      context_role === undefined ||
      priority === undefined ||
      due_date === undefined
    )
      return undefined;
    return {
      type: "problem_solving.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: null,
      problem_solving_action: {
        target,
        context_role,
        linked_item,
        title,
        description,
        expected_result,
        priority,
        due_date,
        assignee,
      },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "problem_solving_action") &&
    proposal.problem_solving_action !== null
  )
    return undefined;
  if (proposal.type === "problem_solving.move_stage") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
        "hypothesis",
        "countermeasure",
        "case_activation",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.stage_move);
    if (!d || !exactKeys(d, ["target", "stage"])) return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      stage = safe(d.stage, 160);
    if (target === undefined || stage === undefined) return undefined;
    return {
      type: "problem_solving.move_stage",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: null,
      stage_move: { target, stage },
      why,
    };
  }
  if (Object.hasOwn(proposal, "stage_move") && proposal.stage_move !== null)
    return undefined;
  if (proposal.type === "problem_solving.activate_case") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
        "hypothesis",
        "countermeasure",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.case_activation);
    if (!d || !exactKeys(d, ["target", "method"])) return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      method = safe(d.method, 160);
    if (target === undefined || method === undefined) return undefined;
    return {
      type: "problem_solving.activate_case",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: null,
      case_activation: { target, method },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "case_activation") &&
    proposal.case_activation !== null
  )
    return undefined;
  if (proposal.type === "problem_solving.create_countermeasure") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
        "hypothesis",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.countermeasure);
    if (!d || !exactKeys(d, ["target", "title", "description", "rationale"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      title = safe(d.title, 200),
      description = safe(d.description, 8000),
      rationale = safe(d.rationale, 4000);
    if (
      target === undefined ||
      title === undefined ||
      description === undefined ||
      rationale === undefined
    )
      return undefined;
    return {
      type: "problem_solving.create_countermeasure",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: null,
      countermeasure: { target, title, description, rationale },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "countermeasure") &&
    proposal.countermeasure !== null
  )
    return undefined;
  if (proposal.type === "problem_solving.create_hypothesis") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.hypothesis);
    if (!d || !exactKeys(d, ["target", "statement", "category", "rationale"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      statement = safe(d.statement, 2000),
      category = safe(d.category, 200),
      rationale = safe(d.rationale, 4000);
    if (
      target === undefined ||
      statement === undefined ||
      category === undefined ||
      rationale === undefined
    )
      return undefined;
    return {
      type: "problem_solving.create_hypothesis",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: null,
      hypothesis: { target, statement, category, rationale },
      why,
    };
  }
  if (Object.hasOwn(proposal, "hypothesis") && proposal.hypothesis !== null)
    return undefined;
  if (proposal.type === "problem_solving.create_current_condition_item") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.current_condition_item);
    if (!d || !exactKeys(d, ["target", "category", "statement"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      statement = safe(d.statement, 2000),
      category =
        d.category === null
          ? null
          : CURRENT_CONDITION_CATEGORIES.find((v) => v === d.category);
    if (
      target === undefined ||
      statement === undefined ||
      category === undefined
    )
      return undefined;
    return {
      type: "problem_solving.create_current_condition_item",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: null,
      current_condition_item: { target, category, statement },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "current_condition_item") &&
    proposal.current_condition_item !== null
  )
    return undefined;
  if (proposal.type === "problem_solving.create_containment") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.containment);
    if (!d || !exactKeys(d, ["target", "description", "rationale"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      description = safe(d.description, 2000),
      rationale = safe(d.rationale, 2000);
    if (
      target === undefined ||
      description === undefined ||
      rationale === undefined
    )
      return undefined;
    return {
      type: "problem_solving.create_containment",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: null,
      containment: { target, description, rationale },
      why,
    };
  }
  if (Object.hasOwn(proposal, "containment") && proposal.containment !== null)
    return undefined;
  if (proposal.type === "benefit.create_standalone") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.standalone_benefit);
    if (
      !d ||
      !exactKeys(d, [
        "unit",
        "benefit_class",
        "benefit_type",
        "title",
        "description",
      ])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const unit = safe(d.unit, 160),
      title = safe(d.title, 200),
      description = safe(d.description, 1000);
    const cls = d.benefit_class;
    if (cls !== null && cls !== "financial" && cls !== "non_financial")
      return undefined;
    const types =
      cls === "financial"
        ? FINANCIAL_TYPES
        : cls === "non_financial"
          ? NON_FINANCIAL_TYPES
          : [...FINANCIAL_TYPES, ...NON_FINANCIAL_TYPES];
    const benefit_type =
      d.benefit_type === null ? null : types.find((t) => t === d.benefit_type);
    if (
      unit === undefined ||
      title === undefined ||
      description === undefined ||
      benefit_type === undefined
    )
      return undefined;
    return {
      type: "benefit.create_standalone",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: null,
      standalone_benefit: {
        unit,
        benefit_class: cls,
        benefit_type,
        title,
        description,
      },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "standalone_benefit") &&
    proposal.standalone_benefit !== null
  )
    return undefined;
  if (proposal.type === "project.create_action") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.project_action);
    if (!d || !exactKeys(d, ["target", "title", "description", "due_date"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      title = safe(d.title, 200),
      description = safe(d.description, 500),
      due_date = d.due_date === null ? null : isoDate(d.due_date);
    if (
      target === undefined ||
      title === undefined ||
      description === undefined ||
      due_date === undefined
    )
      return undefined;
    return {
      type: "project.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: null,
      project_action: { target, title, description, due_date },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "project_action") &&
    proposal.project_action !== null
  )
    return undefined;
  if (proposal.type === "project.create_benefit") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.project_benefit);
    if (
      !d ||
      !exactKeys(d, [
        "target",
        "benefit_class",
        "benefit_type",
        "title",
        "description",
      ])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      title = safe(d.title, 200),
      description = safe(d.description, 1000);
    const cls = d.benefit_class;
    if (cls !== null && cls !== "financial" && cls !== "non_financial")
      return undefined;
    const types =
      cls === "financial"
        ? FINANCIAL_TYPES
        : cls === "non_financial"
          ? NON_FINANCIAL_TYPES
          : [...FINANCIAL_TYPES, ...NON_FINANCIAL_TYPES];
    const benefit_type =
      d.benefit_type === null ? null : types.find((t) => t === d.benefit_type);
    if (
      target === undefined ||
      title === undefined ||
      description === undefined ||
      benefit_type === undefined
    )
      return undefined;
    return {
      type: "project.create_benefit",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: null,
      project_benefit: {
        target,
        benefit_class: cls,
        benefit_type,
        title,
        description,
      },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "project_benefit") &&
    proposal.project_benefit !== null
  )
    return undefined;
  if (proposal.type === "suggestion.create_action") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.suggestion_action);
    if (!d || !exactKeys(d, ["target", "title", "description", "due_date"]))
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v.trim(), max)
          : undefined;
    const target = safe(d.target, 160),
      title = safe(d.title, 120),
      description = safe(d.description, 500),
      due_date = d.due_date === null ? null : isoDate(d.due_date);
    if (
      target === undefined ||
      title === undefined ||
      description === undefined ||
      due_date === undefined
    )
      return undefined;
    return {
      type: "suggestion.create_action",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: null,
      suggestion_action: { target, title, description, due_date },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "suggestion_action") &&
    proposal.suggestion_action !== null
  )
    return undefined;
  if (proposal.type === "suggestion.create_project") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.suggestion_project);
    if (!d || !exactKeys(d, ["target"])) return undefined;
    const target =
      d.target === null
        ? null
        : typeof d.target === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(d.target) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(d.target)
          ? plainText(d.target, 160)
          : undefined;
    if (target === undefined) return undefined;
    return {
      type: "suggestion.create_project",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: null,
      suggestion_project: { target },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "suggestion_project") &&
    proposal.suggestion_project !== null
  )
    return undefined;
  if (proposal.type === "suggestion.implement") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.suggestion_implementation);
    if (
      !d ||
      !exactKeys(d, ["target", "implementation_summary", "employee_outcome"])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v, max)
          : undefined;
    const target = safe(d.target, 160),
      implementation_summary = safe(d.implementation_summary, 500),
      employee_outcome = safe(d.employee_outcome, 500);
    if (
      target === undefined ||
      implementation_summary === undefined ||
      employee_outcome === undefined
    )
      return undefined;
    return {
      type: "suggestion.implement",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: null,
      suggestion_implementation: {
        target,
        implementation_summary,
        employee_outcome,
      },
      why,
    };
  }
  if (
    Object.hasOwn(proposal, "suggestion_implementation") &&
    proposal.suggestion_implementation !== null
  )
    return undefined;
  if (proposal.type === "recognition.award") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.recognition);
    if (
      !d ||
      !exactKeys(d, [
        "recipient",
        "recognition_type",
        "title",
        "message",
        "unit",
      ])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v, max)
          : undefined;
    const recipient = safe(d.recipient, 120),
      recognition_type = safe(d.recognition_type, 120),
      title = safe(d.title, 120),
      message = safe(d.message, 500),
      unit = safe(d.unit, 120);
    if (
      recipient === undefined ||
      recognition_type === undefined ||
      title === undefined ||
      message === undefined ||
      unit === undefined
    )
      return undefined;
    return {
      type: "recognition.award",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      suggestion_review: null,
      recognition: { recipient, recognition_type, title, message, unit },
      why,
    };
  }
  if (Object.hasOwn(proposal, "recognition") && proposal.recognition !== null)
    return undefined;
  if (proposal.type === "suggestion.review") {
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const d = record(proposal.suggestion_review);
    if (
      !d ||
      !exactKeys(d, [
        "operation",
        "target",
        "impact",
        "effort",
        "reviewer_notes",
        "employee_feedback",
        "implementation_recommendation",
      ])
    )
      return undefined;
    const safe = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(v)
          ? plainText(v, max)
          : undefined;
    const target = safe(d.target, 160),
      reviewer_notes = safe(d.reviewer_notes, 500),
      employee_feedback = safe(d.employee_feedback, 500),
      implementation_recommendation = safe(
        d.implementation_recommendation,
        500,
      );
    if (
      [
        target,
        reviewer_notes,
        employee_feedback,
        implementation_recommendation,
      ].some((v) => v === undefined)
    )
      return undefined;
    if (
      d.operation !== null &&
      !SUGGESTION_REVIEW_OPERATIONS.some((v) => v === d.operation)
    )
      return undefined;
    if (
      [d.impact, d.effort].some(
        (x) => x !== null && !SUGGESTION_REVIEW_LEVELS.some((v) => v === x),
      )
    )
      return undefined;
    if (
      (d.operation === "claim" || d.operation === "begin_review") &&
      [
        d.impact,
        d.effort,
        reviewer_notes,
        employee_feedback,
        implementation_recommendation,
      ].some((v) => v !== null)
    )
      return undefined;
    if (implementation_recommendation !== null && d.operation !== "approve")
      return undefined;
    return {
      type: "suggestion.review",
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: null,
      why,
      suggestion_review: {
        operation: d.operation as SuggestionReviewOperation | null,
        target: target!,
        impact: d.impact as WorkspaceSuggestionReviewDraft["impact"],
        effort: d.effort as WorkspaceSuggestionReviewDraft["effort"],
        reviewer_notes: reviewer_notes!,
        employee_feedback: employee_feedback!,
        implementation_recommendation: implementation_recommendation!,
      },
    };
  }
  if (
    Object.hasOwn(proposal, "suggestion_review") &&
    proposal.suggestion_review !== null
  )
    return undefined;
  if (
    proposal.type === "schedule.create" ||
    proposal.type === "schedule.update"
  ) {
    const updating = proposal.type === "schedule.update";
    if (
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
      ].some((k) => proposal[k] !== null)
    )
      return undefined;
    const schedule = record(proposal.schedule);
    if (
      !schedule ||
      !exactKeys(schedule, [
        "activity_kind",
        "activity",
        "unit",
        "title",
        "frequency",
        "interval",
        "weekdays",
        "monthly_day",
        "start_date",
        "local_time",
        "all_day",
        "end_date",
        "owner",
        "description",
        ...(updating
          ? [
              "operation",
              "target",
              "target_unit",
              "clear_end_date",
              "clear_description",
            ]
          : []),
      ])
    )
      return undefined;
    const safe = (v: unknown, limit: number) =>
      v === null
        ? null
        : typeof v === "string" &&
            !/[<>\p{Cc}\p{Cf}]/u.test(v) &&
            !/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(v)
          ? plainText(v, limit)
          : undefined;
    const activity_kind =
      schedule.activity_kind === null
        ? null
        : (["five_s", "gemba"] as const).find(
            (v) => v === schedule.activity_kind,
          );
    const frequency =
      schedule.frequency === null
        ? null
        : WORKSPACE_SCHEDULE_FREQUENCIES.find((v) => v === schedule.frequency);
    const activity = safe(schedule.activity, 120),
      unit = safe(schedule.unit, 120),
      title = safe(schedule.title, 160),
      owner = safe(schedule.owner, 120),
      description = safe(schedule.description, 500);
    const start_date =
      schedule.start_date === null ? null : isoDate(schedule.start_date);
    const end_date =
      schedule.end_date === null ? null : isoDate(schedule.end_date);
    const local_time =
      schedule.local_time === null
        ? null
        : typeof schedule.local_time === "string" &&
            /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(schedule.local_time)
          ? schedule.local_time
          : undefined;
    const int = (v: unknown, max: number) =>
      v === null
        ? null
        : typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max
          ? v
          : undefined;
    const interval = int(schedule.interval, 365),
      monthly_day = int(schedule.monthly_day, 31);
    const all_day = schedule.all_day;
    const weekdays =
      schedule.weekdays === null
        ? null
        : Array.isArray(schedule.weekdays) &&
            schedule.weekdays.length >= 1 &&
            schedule.weekdays.length <= 7 &&
            schedule.weekdays.every((v) =>
              WEEKDAY_OPTIONS.some((o) => o.value === v),
            ) &&
            new Set(schedule.weekdays).size === schedule.weekdays.length
          ? (schedule.weekdays as string[])
          : undefined;
    if (
      activity_kind === undefined ||
      frequency === undefined ||
      activity === undefined ||
      unit === undefined ||
      title === undefined ||
      owner === undefined ||
      description === undefined ||
      start_date === undefined ||
      end_date === undefined ||
      local_time === undefined ||
      interval === undefined ||
      monthly_day === undefined ||
      weekdays === undefined ||
      (all_day !== null && typeof all_day !== "boolean") ||
      (start_date && end_date && end_date < start_date) ||
      (all_day === true && local_time !== null) ||
      (frequency === "once" && interval !== null) ||
      (frequency === "biweekly" && interval !== null && interval !== 2) ||
      (weekdays !== null &&
        !(updating && frequency === null) &&
        frequency !== "weekly" &&
        frequency !== "biweekly") ||
      (monthly_day !== null &&
        frequency !== "monthly" &&
        !(updating && frequency === null))
    )
      return undefined;
    const parsed = {
      type: "schedule.create" as const,
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      problem_solving_case: null,
      project: null,
      schedule: {
        activity_kind,
        activity,
        unit,
        title,
        frequency,
        interval,
        weekdays,
        monthly_day,
        start_date,
        local_time,
        all_day,
        end_date,
        owner,
        description,
      },
      why,
    };
    if (!updating) return parsed;
    const operation =
      schedule.operation === null
        ? null
        : (["update", "deactivate", "reactivate"] as const).find(
            (v) => v === schedule.operation,
          );
    const target = safe(schedule.target, 160),
      target_unit = safe(schedule.target_unit, 120);
    const clear_end_date = schedule.clear_end_date,
      clear_description = schedule.clear_description;
    if (
      operation === undefined ||
      target === undefined ||
      target_unit === undefined ||
      typeof clear_end_date !== "boolean" ||
      typeof clear_description !== "boolean" ||
      (clear_end_date && end_date !== null) ||
      (clear_description && description !== null) ||
      ((operation === "deactivate" || operation === "reactivate") &&
        ([
          unit,
          title,
          frequency,
          interval,
          weekdays,
          monthly_day,
          start_date,
          local_time,
          all_day,
          end_date,
          owner,
          description,
        ].some((v) => v !== null) ||
          clear_end_date ||
          clear_description))
    )
      return undefined;
    return {
      ...parsed,
      type: "schedule.update",
      schedule: {
        ...parsed.schedule,
        operation,
        target,
        target_unit,
        clear_end_date,
        clear_description,
      },
    };
  }
  if (Object.hasOwn(proposal, "schedule") && proposal.schedule !== null)
    return undefined;
  if (
    proposal.type === "problem_solving_case.create" ||
    proposal.type === "project.create"
  ) {
    if (
      proposal.suggestion !== null ||
      proposal.action !== null ||
      proposal.unit !== null ||
      proposal.setup !== null
    )
      return undefined;
    const shared = {
      suggestion: null,
      action: null,
      unit: null,
      setup: null,
      why,
    };
    const nullableId = (v: unknown) => (v === null ? null : uuid(v));
    const narrative = (v: unknown) => (v === null ? null : setupName(v, 500));
    if (proposal.type === "problem_solving_case.create") {
      const d = record(proposal.problem_solving_case);
      if (
        proposal.project !== null ||
        !d ||
        !exactKeys(d, [
          "title",
          "organisation_unit_id",
          "owner_membership_id",
          "problem_statement",
          "priority",
          "severity",
          "method_version_id",
        ])
      )
        return undefined;
      const title = setupName(d.title, 120),
        organisation_unit_id = nullableId(d.organisation_unit_id),
        owner_membership_id = nullableId(d.owner_membership_id),
        problem_statement = narrative(d.problem_statement),
        method_version_id = nullableId(d.method_version_id);
      const priority =
        d.priority === null ? null : PRIORITIES.find((p) => p === d.priority);
      const severity =
        d.severity === null ? null : SEVERITIES.find((p) => p === d.severity);
      if (
        !title ||
        organisation_unit_id === undefined ||
        owner_membership_id === undefined ||
        problem_statement === undefined ||
        priority === undefined ||
        severity === undefined ||
        method_version_id === undefined
      )
        return undefined;
      return {
        ...shared,
        type: proposal.type,
        project: null,
        problem_solving_case: {
          title,
          organisation_unit_id,
          owner_membership_id,
          problem_statement,
          priority,
          severity,
          method_version_id,
        },
      };
    }
    const d = record(proposal.project);
    if (
      proposal.problem_solving_case !== null ||
      !d ||
      !exactKeys(d, [
        "title",
        "unit_id",
        "owner_membership_id",
        "problem_statement",
        "objective",
        "expected_impact_summary",
        "priority",
        "methodology_version_id",
      ])
    )
      return undefined;
    const title = setupName(d.title, 120),
      unit_id = nullableId(d.unit_id),
      owner_membership_id = nullableId(d.owner_membership_id),
      problem_statement = narrative(d.problem_statement),
      objective = narrative(d.objective),
      expected_impact_summary = narrative(d.expected_impact_summary),
      methodology_version_id = nullableId(d.methodology_version_id);
    const priority =
      d.priority === null
        ? null
        : PROJECT_PRIORITIES.find((p) => p === d.priority);
    if (
      !title ||
      unit_id === undefined ||
      owner_membership_id === undefined ||
      problem_statement === undefined ||
      objective === undefined ||
      expected_impact_summary === undefined ||
      priority === undefined ||
      methodology_version_id === undefined
    )
      return undefined;
    return {
      ...shared,
      type: proposal.type,
      problem_solving_case: null,
      project: {
        title,
        unit_id,
        owner_membership_id,
        problem_statement,
        objective,
        expected_impact_summary,
        priority,
        methodology_version_id,
      },
    };
  }
  if (
    (Object.hasOwn(proposal, "problem_solving_case") &&
      proposal.problem_solving_case !== null) ||
    (Object.hasOwn(proposal, "project") && proposal.project !== null)
  )
    return undefined;
  const setupType = WORKSPACE_SETUP_TYPES.find(
    (type) => type === proposal.type,
  );
  if (setupType) {
    if (
      proposal.suggestion !== null ||
      proposal.action !== null ||
      proposal.unit !== null
    )
      return undefined;
    const setup = parseWorkspaceSetup(setupType, proposal.setup);
    return setup
      ? {
          type: setupType,
          suggestion: null,
          action: null,
          unit: null,
          setup,
          why,
        }
      : undefined;
  }
  if (Object.hasOwn(proposal, "setup") && proposal.setup !== null)
    return undefined;
  if (proposal.type === "unit.update") {
    if (proposal.suggestion !== null || proposal.action !== null)
      return undefined;
    const draft = record(proposal.unit);
    if (
      !draft ||
      !exactKeys(draft, ["updates"]) ||
      !Array.isArray(draft.updates) ||
      draft.updates.length < 1 ||
      draft.updates.length > WORKSPACE_HIERARCHY_BATCH_CAP
    )
      return undefined;
    const text = (value: unknown) => {
      if (value === null) return null;
      if (
        typeof value !== "string" ||
        /[<>\p{Cc}\p{Cf}]/u.test(value) ||
        /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(value)
      )
        return undefined;
      return plainText(value, WORKSPACE_UNIT_NAME_CAP);
    };
    const key = (value: string) => value.trim().normalize("NFKC").toLowerCase();
    const seen = new Map<string, Set<string>>();
    const updates: WorkspaceUnitUpdate[] = [];
    for (const value of draft.updates) {
      const r = record(value);
      if (
        !r ||
        !exactKeys(r, [
          "name",
          "unit_type",
          "new_name",
          "parent",
          "current_parent",
        ])
      )
        return undefined;
      const name = text(r.name),
        new_name = text(r.new_name),
        parent = text(r.parent),
        current_parent = text(r.current_parent);
      const unit_type =
        r.unit_type === null
          ? null
          : WORKSPACE_UNIT_TYPES.find((t) => t === r.unit_type);
      if (
        !name ||
        new_name === undefined ||
        parent === undefined ||
        current_parent === undefined ||
        unit_type === undefined ||
        (unit_type === null && new_name === null && parent === null) ||
        (parent && key(parent) === key(name))
      )
        return undefined;
      const names = seen.get(key(name)) ?? new Set<string>();
      const parentKey = current_parent ? key(current_parent) : "";
      if (names.has(parentKey) || names.has("") || (!parentKey && names.size))
        return undefined;
      names.add(parentKey);
      seen.set(key(name), names);
      updates.push({ name, unit_type, new_name, parent, current_parent });
    }
    return {
      type: "unit.update",
      suggestion: null,
      action: null,
      unit: { updates },
      why,
    };
  }
  if (proposal.type === "unit.create") {
    if (proposal.suggestion !== null || proposal.action !== null)
      return undefined;
    const draft = record(proposal.unit);
    if (
      !draft ||
      !exactKeys(draft, ["units", "parent"]) ||
      draft.parent !== "active_site" ||
      !Array.isArray(draft.units) ||
      draft.units.length < 1 ||
      draft.units.length > WORKSPACE_HIERARCHY_BATCH_CAP
    )
      return undefined;

    const units: WorkspaceUnitDraft["units"] = [];
    const seen = new Set<string>();
    for (const entry of draft.units) {
      const row = record(entry);
      if (
        !row ||
        !(
          exactKeys(row, ["name", "unit_type"]) ||
          exactKeys(row, ["name", "unit_type", "parent"])
        )
      )
        return undefined;
      const parent =
        row.parent == null
          ? undefined
          : plainText(row.parent, WORKSPACE_UNIT_NAME_CAP);
      if (
        row.parent != null &&
        (!parent ||
          /[<>]/u.test(parent) ||
          /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(parent))
      )
        return undefined;
      const name = plainText(row.name, WORKSPACE_UNIT_NAME_CAP);
      const unit_type = WORKSPACE_UNIT_TYPES.find(
        (value) => value === row.unit_type,
      );
      if (
        !name ||
        !unit_type ||
        /[<>]/u.test(name) ||
        /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(name)
      )
        return undefined;
      const key = (value: string) => value.normalize("NFKC").toLowerCase();
      if (parent && key(parent) === key(name)) return undefined;
      const identity = JSON.stringify([key(parent ?? "site"), key(name)]);
      if (seen.has(identity)) return undefined;
      seen.add(identity);
      units.push({ name, unit_type, ...(parent ? { parent } : {}) });
    }
    if (
      !units.some(({ parent }) => parent !== undefined) &&
      units.length > WORKSPACE_UNIT_BATCH_CAP
    )
      return undefined;
    return {
      type: proposal.type,
      suggestion: null,
      action: null,
      unit: { units, parent: draft.parent },
      why,
    };
  }
  if (proposal.unit !== null) return undefined;
  if (proposal.type === "suggestion.create" && proposal.action === null) {
    const draft = record(proposal.suggestion);
    if (!draft || !exactKeys(draft, SUGGESTION_KEYS)) return undefined;
    const programme_version_id = uuid(draft.programme_version_id);
    const category_id = uuid(draft.category_id);
    const title = draft.title === null ? null : plainText(draft.title, 120);
    const problem_or_opportunity = plainText(draft.problem_or_opportunity, 500);
    const proposed_idea = plainText(draft.proposed_idea, 500);
    const expected_benefit_summary =
      draft.expected_benefit_summary === null
        ? null
        : plainText(draft.expected_benefit_summary, 500);
    if (
      !programme_version_id ||
      !category_id ||
      title === undefined ||
      !problem_or_opportunity ||
      !proposed_idea ||
      expected_benefit_summary === undefined
    )
      return undefined;
    return {
      type: proposal.type,
      action: null,
      unit: null,
      why,
      suggestion: {
        programme_version_id,
        category_id,
        title,
        problem_or_opportunity,
        proposed_idea,
        expected_benefit_summary,
      },
    };
  }
  if (proposal.type === "action.update" && proposal.suggestion === null) {
    const draft = record(proposal.action);
    if (
      !draft ||
      !exactKeys(draft, ["updates"]) ||
      !Array.isArray(draft.updates) ||
      draft.updates.length < 1 ||
      draft.updates.length > 5
    )
      return undefined;
    const safe = (value: unknown) => {
      if (value === null) return null;
      if (
        typeof value !== "string" ||
        /[<>\p{Cc}\p{Cf}]/u.test(value) ||
        /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(value)
      )
        return undefined;
      return plainText(value, 120);
    };
    const seen = new Set<string>();
    const updates: WorkspaceActionUpdate[] = [];
    for (const raw of draft.updates) {
      const r = record(raw);
      if (
        !r ||
        !exactKeys(r, [
          "action",
          "status",
          "due_date",
          "clear_due_date",
          "priority",
          "assignee",
        ])
      )
        return undefined;
      const action = safe(r.action),
        assignee = safe(r.assignee);
      const status =
        r.status === null
          ? null
          : WORKSPACE_ACTION_UPDATE_STATUSES.find((x) => x === r.status);
      const priority =
        r.priority === null
          ? null
          : WORKSPACE_ACTION_PRIORITIES.find((x) => x === r.priority);
      const due_date = r.due_date === null ? null : isoDate(r.due_date);
      const clear_due_date = r.clear_due_date;
      if (
        !action ||
        assignee === undefined ||
        status === undefined ||
        priority === undefined ||
        due_date === undefined ||
        typeof clear_due_date !== "boolean" ||
        (clear_due_date && due_date !== null) ||
        (status === null &&
          due_date === null &&
          !clear_due_date &&
          priority === null &&
          assignee === null)
      )
        return undefined;
      const k = action.normalize("NFKC").toLowerCase().trim();
      if (seen.has(k)) return undefined;
      seen.add(k);
      updates.push({
        action,
        status,
        due_date,
        clear_due_date,
        priority,
        assignee,
      });
    }
    return {
      type: "action.update",
      suggestion: null,
      unit: null,
      action: { updates },
      why,
    };
  }
  if (proposal.type === "action.create" && proposal.suggestion === null) {
    const draft = record(proposal.action);
    if (!draft || !exactKeys(draft, ACTION_KEYS)) return undefined;
    const title = plainText(draft.title, 120);
    const description =
      draft.description === null ? null : plainText(draft.description, 500);
    const priority = WORKSPACE_ACTION_PRIORITIES.find(
      (priority) => priority === draft.priority,
    );
    const due_date = draft.due_date === null ? null : isoDate(draft.due_date);
    const assignee_membership_id =
      draft.assignee_membership_id === null
        ? null
        : uuid(draft.assignee_membership_id);
    if (
      !title ||
      description === undefined ||
      !priority ||
      due_date === undefined ||
      assignee_membership_id === undefined
    )
      return undefined;
    return {
      type: proposal.type,
      suggestion: null,
      unit: null,
      why,
      action: {
        title,
        description,
        priority,
        due_date,
        assignee_membership_id,
      },
    };
  }
  return undefined;
}
