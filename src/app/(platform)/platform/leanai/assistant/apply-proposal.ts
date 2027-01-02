import {
  applyWorkspaceTrainingParticipant,
  validateTrainingParticipantReceipt,
  trainingParticipantCancelledSince,
  type TrainingParticipantPlan,
} from "./training-session-participant-plan";
import {
  applyWorkspaceCiProjectMeasurement,
  validateCiProjectMeasurementReceipt,
  type CiProjectMeasurementPlan,
} from "./ci-project-measurement-apply";
import { ciProjectMeasurementCancelledSince } from "./ci-project-measurement-plan";
import {
  applyWorkspaceCiProjectMetric,
  validateCiProjectMetricReceipt,
  ciProjectMetricCancelledSince,
  type CiProjectMetricPlan,
} from "./ci-project-metric-plan";
import {
  applyWorkspaceCiProjectCharter,
  validateCiProjectCharterReceipt,
  ciProjectCharterCancelledSince,
  type CiProjectCharterPlan,
} from "./ci-project-charter-plan";
import {
  applyWorkspaceBenefitLifecycle,
  validateBenefitLifecycleReceipt,
  benefitLifecycleCancelledSince,
  benefitLifecycleReplacementSince,
  type BenefitLifecyclePlan,
} from "./benefit-lifecycle-plan";
import {
  applyWorkspaceCiProjectLifecycle,
  validateCiProjectLifecycleReceipt,
  ciProjectLifecycleCancelledSince,
  type CiProjectLifecyclePlan,
} from "./ci-project-lifecycle-plan";
import {
  applyWorkspaceCiProjectBenefit,
  validateCiProjectBenefitReceipt,
  type CiProjectBenefitPlan,
} from "./ci-project-benefit-plan";
import {
  applyWorkspaceLeanMaturity,
  validateLeanMaturityReceipt,
  cancelledSince,
  type LeanMaturityPlan,
} from "./lean-maturity-plan";
import {
  applyWorkspaceGembaWalk,
  validateGembaWalkReceipt,
  type GembaWalkPlan,
} from "./gemba-walk-plan";
import {
  applyWorkspaceFiveSAudit,
  validateFiveSAuditReceipt,
  type FiveSAuditPlan,
} from "./five-s-audit-plan";
import {
  applyWorkspaceCaseSustainClosure,
  validateCaseSustainClosureReceipt,
  type CaseSustainClosurePlan,
} from "./case-sustain-closure-plan";
import {
  applyWorkspaceCauseCountermeasureDecision,
  validateCauseCountermeasureDecisionReceipt,
  type CauseCountermeasureDecisionPlan,
} from "./cause-countermeasure-decision-plan";
import {
  applyWorkspaceHypothesisTest,
  validateHypothesisTestReceipt,
  type HypothesisTestPlan,
} from "./hypothesis-test-plan";
import { applyWorkspaceStageMove, type StageMovePlan } from "./stage-move-plan";
import {
  applyWorkspaceHypothesis,
  type HypothesisPlan,
} from "./hypothesis-plan";
import {
  applyWorkspaceCaseActivation,
  type CaseActivationPlan,
} from "./case-activation-plan";
import {
  applyWorkspaceProblemSolvingAction,
  type ProblemSolvingActionPlan,
} from "./problem-solving-action-plan";
import {
  applyWorkspaceCountermeasure,
  type CountermeasurePlan,
} from "./countermeasure-plan";
import {
  applyWorkspaceCurrentConditionItem,
  type CurrentConditionItemPlan,
} from "./current-condition-item-plan";
import {
  applyWorkspaceContainment,
  type ContainmentPlan,
} from "./containment-plan";
import {
  applyWorkspaceStandaloneBenefit,
  type StandaloneBenefitPlan,
} from "./standalone-benefit-plan";
import {
  applyWorkspaceProjectAction,
  type ProjectActionPlan,
} from "./project-action-plan";
import {
  applyWorkspaceProjectBenefit,
  type ProjectBenefitPlan,
} from "./project-benefit-plan";
import {
  applyWorkspaceSuggestionAction,
  type SuggestionActionPlan,
} from "./suggestion-action-plan";
import {
  applyWorkspaceSuggestionProject,
  type SuggestionProjectPlan,
} from "./suggestion-project-plan";
import {
  applyWorkspaceSuggestionImplement,
  type SuggestionImplementPlan,
} from "./suggestion-implement-plan";
import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { mapActionMutationError } from "@/lib/actions/errors";
import { callActionRpc } from "@/lib/actions/supabase-untyped";
import { loadWorkspaceFormOptions } from "@/modules/leanai-context/workspace/form-options";
import { validateWorkspaceRecordProposal } from "@/modules/leanai-context/workspace/form-grounding";
import { issueWorkspaceRecordLinkToken } from "@/modules/leanai-context/workspace/workspace-record-link-token";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  isWorkspaceSetupProposal,
  isWorkspaceDraftProposal,
  isWorkspaceHypothesisTestProposal,
  isWorkspaceCauseCountermeasureDecisionProposal,
  isWorkspaceCaseSustainClosureProposal,
  isWorkspaceFiveSAuditProposal,
  isWorkspaceLeanMaturityProposal,
  isWorkspaceCiProjectBenefitProposal,
  isWorkspaceProjectLifecycleProposal,
  isWorkspaceProjectCharterProposal,
  isWorkspaceProjectMetricProposal,
  isWorkspaceProjectMeasurementProposal,
  isWorkspaceTrainingParticipantProposal,
  isWorkspaceBenefitLifecycleProposal,
  isWorkspaceGembaWalkProposal,
  type WorkspaceRecordProposal,
} from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";
import { validateOrganisationUnitCode } from "@/modules/organisation-setup/unit-code";

import { applyWorkspaceSetup } from "./apply-setup";
import type { SetupPlan } from "./setup-proposal";

import { prepareWorkspaceDraftProposal } from "./record-draft-proposal";
import {
  applyUnitHierarchy,
  type UnitHierarchyPlan,
} from "./hierarchy-unit-plan";
import {
  applyWorkspaceUnitUpdate,
  type UnitUpdatePlan,
  type UnitUpdateProgress,
} from "./unit-update-plan";
import {
  applyWorkspaceActionUpdate,
  type ActionUpdatePlan,
  type ActionUpdateProgress,
} from "./action-update-plan";
import {
  applyWorkspaceScheduleCreate,
  type ScheduleCreatePlan,
} from "./schedule-create-plan";
import {
  applyWorkspaceScheduleUpdate,
  type ScheduleUpdatePlan,
} from "./schedule-update-plan";
import {
  applyWorkspaceSuggestionReview,
  type SuggestionReviewPlan,
} from "./suggestion-review-plan";
import {
  applyWorkspaceRecognitionAward,
  type RecognitionAwardPlan,
} from "./recognition-award-plan";
import { createWorkspaceUnits } from "./unit-proposal";

export { prepareWorkspaceUnitProposal } from "./unit-proposal";

const uuid = z.string().uuid();
const TTL_MS = 30 * 60 * 1000;
const MAX_RECEIPTS = 512;

export type WorkspaceApprovalBinding = {
  proposal: WorkspaceRecordProposal;
  sessionId: string;
  turnId: string;
  proposalKey: string;
  organisationId: string;
  membershipId: string;
  siteUnitId: string | null;
  siteMode: string;
};

export type ApplyWorkspaceProposalInput = {
  proposal: unknown;
  sessionId: string;
  turnId: string;
  proposalKey: string;
  approvalToken: string;
  draftSuggestionId?: string;
  draftRetryToken?: string;
  unitRetryToken?: string;
  setupRetryToken?: string;
};

export type Created = {
  ok: true;
  recordType:
    | "problem_solving_problem_statement_update"
    | "problem_solving_target_condition_update"
    | "problem_solving_sustain_plan_upsert"
    | "problem_solving_lessons_learned_create"
    | "problem_solving_case_close"
    | "problem_solving_cause_verify"
    | "problem_solving_cause_reject"
    | "problem_solving_current_condition_verify"
    | "problem_solving_countermeasure_select"
    | "problem_solving_countermeasure_reject"
    | "problem_solving_countermeasure_cause_links"
    | "problem_solving_hypothesis_test_created"
    | "problem_solving_hypothesis_test_completed"
    | "problem_solving_hypothesis_test_cancelled"
    | "problem_solving_hypothesis"
    | "problem_solving_case_activation"
    | "problem_solving_stage_move"
    | "problem_solving_action"
    | "problem_solving_countermeasure"
    | "problem_solving_current_condition_item"
    | "problem_solving_containment"
    | "problem_solving_case"
    | "project"
    | "project_team_member_assigned"
    | "project_phase_completed"
    | "project_charter_submitted"
    | "project_charter_updated"
    | "project_metric_added"
    | "project_measurement_recorded"
    | "training_participant_added"
    | "training_participant_removed"
    | "project_approved"
    | "project_started"
    | "project_returned_to_draft"
    | "project_held"
    | "project_resumed"
    | "project_completed"
    | "project_cancelled"
    | "benefit"
    | "benefit_forecast_submitted"
    | "benefit_realisation_started"
    | "benefit_marked_realised"
    | "benefit_returned_to_draft"
    | "benefit_withdrawn"
    | "benefit_cancelled"
    | "ci_project_methodology"
    | "suggestion"
    | "recognition"
    | "action"
    | "schedule"
    | "unit"
    | "suggestion_categories"
    | "suggestion_programme"
    | "five_s_standard"
    | "gemba_definition"
    | "people_invitation"
    | "five_s_audit"
    | "five_s_audit_answer"
    | "five_s_audit_finding"
    | "five_s_audit_action"
    | "five_s_audit_completed"
    | "gemba_walk"
    | "gemba_walk_answer"
    | "gemba_walk_observation"
    | "gemba_walk_action"
    | "maturity_assessment_started"
    | "maturity_assessment_answer"
    | "maturity_assessment_note"
    | "maturity_assessment_action"
    | "maturity_self_assessment_completed"
    | "maturity_assessment_submitted"
    | "gemba_walk_completed"
    | "maturity_assessment"
    | "maturity_framework"
    | "skills_bundle"
    | "training_bundle";
  id: string;
  label: string;
  href: string;
  warning?: string;
  completionSummary?: string | null;
  suggestionImplemented?: true;
  suggestionReviewed?:
    | "claimed"
    | "review_started"
    | "approved"
    | "declined"
    | "parked"
    | "more_information_requested";
  scheduleUpdated?: "updated" | "deactivated" | "reactivated";
  unitUpdated?: true;
  actionUpdated?: true;
  multipleActions?: true;
  alreadyCreated?: true;
  workspaceRecordLinkToken?: string;
};

export type ApplyWorkspaceProposalResult =
  | Created
  | {
      ok: false;
      message: string;
      scopeChanged?: true;
      draftSuggestionId?: string;
      draftRetryToken?: string;
      unitRetryToken?: string;
      setupRetryToken?: string;
      assessmentHref?: string;
      shopfloorHref?: string;
      scheduleHref?: string;
      suggestionReviewHref?: string;
    };

function digest(
  binding: WorkspaceApprovalBinding,
  expiresAt: number,
  draftId?: string,
  unitPayload?: string,
): string | null {
  // Existing server-only key; used only as HMAC key material, never to make DB calls here.
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "leanai-workspace-approval/v1",
        draftId ?? null,
        expiresAt,
        binding.organisationId,
        binding.membershipId,
        binding.siteMode,
        binding.siteUnitId,
        binding.sessionId,
        binding.turnId,
        binding.proposalKey,
        binding.proposal,
        ...(unitPayload === undefined ? [] : [unitPayload]),
      ]),
    )
    .digest("hex");
}

export function signWorkspaceApproval(
  binding: WorkspaceApprovalBinding,
  options?: {
    unitCodes?: string[];
    unitPlan?: UnitHierarchyPlan;
    unitUpdatePlan?: UnitUpdatePlan;
    actionUpdatePlan?: ActionUpdatePlan;
    scheduleCreatePlan?: ScheduleCreatePlan;
    scheduleUpdatePlan?: ScheduleUpdatePlan;
    suggestionReviewPlan?: SuggestionReviewPlan;
    hypothesisPlan?: HypothesisPlan;
    hypothesisTestPlan?: HypothesisTestPlan;
    causeCountermeasureDecisionPlan?: CauseCountermeasureDecisionPlan;
    caseSustainClosurePlan?: CaseSustainClosurePlan;
    fiveSAuditPlan?: FiveSAuditPlan;
    leanMaturityPlan?: LeanMaturityPlan;
    ciProjectBenefitPlan?: CiProjectBenefitPlan;
    ciProjectLifecyclePlan?: CiProjectLifecyclePlan;
    ciProjectCharterPlan?: CiProjectCharterPlan;
    ciProjectMetricPlan?: CiProjectMetricPlan;
    ciProjectMeasurementPlan?: CiProjectMeasurementPlan;
    trainingParticipantPlan?: TrainingParticipantPlan;
    benefitLifecyclePlan?: BenefitLifecyclePlan;
    gembaWalkPlan?: GembaWalkPlan;
    caseActivationPlan?: CaseActivationPlan;
    stageMovePlan?: StageMovePlan;
    problemSolvingActionPlan?: ProblemSolvingActionPlan;
    countermeasurePlan?: CountermeasurePlan;
    currentConditionItemPlan?: CurrentConditionItemPlan;
    containmentPlan?: ContainmentPlan;
    standaloneBenefitPlan?: StandaloneBenefitPlan;
    projectActionPlan?: ProjectActionPlan;
    projectBenefitPlan?: ProjectBenefitPlan;
    suggestionActionPlan?: SuggestionActionPlan;
    suggestionProjectPlan?: SuggestionProjectPlan;
    suggestionImplementPlan?: SuggestionImplementPlan;
    recognitionAwardPlan?: RecognitionAwardPlan;
    setupPlan?: SetupPlan;
  },
): string | null {
  const proposal = parseWorkspaceRecordProposal(binding.proposal);
  if (!proposal) return null;
  const expiresAt = Date.now() + TTL_MS;
  if (isWorkspaceTrainingParticipantProposal(proposal)) {
    const plan = options?.trainingParticipantPlan;
    if (
      !plan ||
      "training." + plan.operation !== proposal.type ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type === "training.remove_session_participant"
        ? "training/remove_session_participant"
        : "training/add_session_participant",
      plan,
    );
  }
  if (isWorkspaceProjectMeasurementProposal(proposal)) {
    const plan = options?.ciProjectMeasurementPlan;
    if (
      !plan ||
      plan.operation !== "record_measurement" ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "project/record_measurement",
      plan,
    );
  }
  if (isWorkspaceProjectMetricProposal(proposal)) {
    const plan = options?.ciProjectMetricPlan;
    if (
      !plan ||
      plan.operation !== "add_metric" ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "project/add_metric",
      plan,
    );
  }
  if (isWorkspaceProjectCharterProposal(proposal)) {
    const plan = options?.ciProjectCharterPlan;
    if (!plan || Buffer.byteLength(JSON.stringify(plan)) > 36000) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "project/edit_charter",
      plan,
    );
  }
  if (isWorkspaceBenefitLifecycleProposal(proposal)) {
    const plan = options?.benefitLifecyclePlan;
    if (
      !plan ||
      proposal.type !== "benefit." + plan.operation ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceProjectLifecycleProposal(proposal)) {
    const plan = options?.ciProjectLifecyclePlan;
    if (
      !plan ||
      proposal.type !== "project." + plan.operation ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceCiProjectBenefitProposal(proposal)) {
    const plan = options?.ciProjectBenefitPlan;
    if (
      !plan ||
      proposal.type !== "project." + plan.operation ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceLeanMaturityProposal(proposal)) {
    const plan = options?.leanMaturityPlan;
    if (
      !plan ||
      proposal.type !== "maturity." + plan.operation ||
      Buffer.byteLength(JSON.stringify(plan)) > 36000
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceGembaWalkProposal(proposal)) {
    const plan = options?.gembaWalkPlan;
    if (!plan || proposal.type !== `gemba.${plan.operation}`) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceFiveSAuditProposal(proposal)) {
    const plan = options?.fiveSAuditPlan;
    if (!plan || proposal.type !== `five_s.${plan.operation}`) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceCaseSustainClosureProposal(proposal)) {
    const plan = options?.caseSustainClosurePlan;
    if (!plan || proposal.type !== `problem_solving.${plan.operation}`)
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceCauseCountermeasureDecisionProposal(proposal)) {
    const plan = options?.causeCountermeasureDecisionPlan;
    if (!plan || proposal.type !== `problem_solving.${plan.operation}`)
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      plan,
    );
  }
  if (isWorkspaceHypothesisTestProposal(proposal)) {
    if (
      !options?.hypothesisTestPlan ||
      proposal.type !==
        `problem_solving.${options.hypothesisTestPlan.operation}_hypothesis_test`
    )
      return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      proposal.type.replace(".", "/"),
      options.hypothesisTestPlan,
    );
  }
  if (proposal.type === "problem_solving.create_hypothesis") {
    if (!options?.hypothesisPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/hypothesis",
      options.hypothesisPlan,
    );
  }
  if (proposal.type === "problem_solving.activate_case") {
    if (!options?.caseActivationPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/activate_case",
      options.caseActivationPlan,
    );
  }
  if (proposal.type === "problem_solving.move_stage") {
    if (!options?.stageMovePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/move_stage",
      options.stageMovePlan,
    );
  }
  if (proposal.type === "problem_solving.create_action") {
    if (!options?.problemSolvingActionPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/create_action",
      options.problemSolvingActionPlan,
    );
  }
  if (proposal.type === "problem_solving.create_countermeasure") {
    if (!options?.countermeasurePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/countermeasure",
      options.countermeasurePlan,
    );
  }
  if (proposal.type === "problem_solving.create_current_condition_item") {
    if (!options?.currentConditionItemPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/current_condition_item",
      options.currentConditionItemPlan,
    );
  }
  if (proposal.type === "problem_solving.create_containment") {
    if (!options?.containmentPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "problem_solving/containment",
      options.containmentPlan,
    );
  }
  if (proposal.type === "benefit.create_standalone") {
    if (!options?.standaloneBenefitPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "benefit/standalone",
      options.standaloneBenefitPlan,
    );
  }
  if (proposal.type === "project.create_action") {
    if (!options?.projectActionPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "project/action",
      options.projectActionPlan,
    );
  }
  if (proposal.type === "project.create_benefit") {
    if (!options?.projectBenefitPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "project/benefit",
      options.projectBenefitPlan,
    );
  }
  if (proposal.type === "suggestion.create_action") {
    if (!options?.suggestionActionPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "suggestion/action",
      options.suggestionActionPlan,
    );
  }
  if (proposal.type === "suggestion.create_project") {
    if (!options?.suggestionProjectPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "suggestion/project",
      options.suggestionProjectPlan,
    );
  }
  if (proposal.type === "suggestion.implement") {
    if (!options?.suggestionImplementPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "suggestion/implement",
      options.suggestionImplementPlan,
    );
  }
  if (proposal.type === "recognition.award") {
    if (!options?.recognitionAwardPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "recognition/award",
      options.recognitionAwardPlan,
    );
  }
  if (proposal.type === "suggestion.review") {
    if (!options?.suggestionReviewPlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "suggestion/review",
      options.suggestionReviewPlan,
    );
  }
  if (proposal.type === "schedule.update") {
    if (!options?.scheduleUpdatePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "schedule/update",
      options.scheduleUpdatePlan,
    );
  }
  if (proposal.type === "schedule.create") {
    if (!options?.scheduleCreatePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "schedule/create",
      options.scheduleCreatePlan,
    );
  }
  if (proposal.type === "action.update") {
    if (!options?.actionUpdatePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "action/update",
      options.actionUpdatePlan,
    );
  }
  if (proposal.type === "unit.update") {
    if (!options?.unitUpdatePlan) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      "unit/update",
      options.unitUpdatePlan,
    );
  }
  if (proposal.type === "unit.create") {
    if (options?.unitPlan)
      return signPayloadToken(
        { ...binding, proposal },
        expiresAt,
        "unit/hierarchy",
        options.unitPlan,
      );
    if (proposal.unit.units.some((unit) => unit.parent !== undefined))
      return null;
    if (
      !options ||
      !areApprovedCodes(options.unitCodes, proposal.unit.units.length)
    )
      return null;
    return signUnitToken(
      { ...binding, proposal },
      expiresAt,
      "codes",
      options.unitCodes,
    );
  }
  if (isWorkspaceSetupProposal(proposal)) {
    if (options?.setupPlan?.type !== proposal.type) return null;
    return signPayloadToken(
      { ...binding, proposal },
      expiresAt,
      `setup/${proposal.type}/plan`,
      options.setupPlan,
    );
  }
  const signature = digest({ ...binding, proposal }, expiresAt);
  return signature ? `${expiresAt}.${signature}` : null;
}

function verifyToken(
  binding: WorkspaceApprovalBinding,
  token: unknown,
  draftId?: string,
): number | null {
  if (typeof token !== "string" || !/^\d{13}\.[a-f\d]{64}$/.test(token))
    return null;
  const [expiry, signature] = token.split(".");
  const expiresAt = Number(expiry);
  if (expiresAt <= Date.now()) return null;
  const expected = digest(binding, expiresAt, draftId);
  return expected &&
    timingSafeEqual(
      Buffer.from(signature!, "hex"),
      Buffer.from(expected, "hex"),
    )
    ? expiresAt
    : null;
}

function areApprovedCodes(value: unknown, count: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length === count &&
    new Set(value).size === count &&
    value.every((code: unknown) => {
      if (typeof code !== "string") return false;
      const result = validateOrganisationUnitCode(code);
      return result.ok && result.normalised === code;
    })
  );
}

function signPayloadToken(
  binding: WorkspaceApprovalBinding,
  expiresAt: number,
  purpose: string,
  values: unknown,
) {
  const payload = Buffer.from(JSON.stringify(values), "utf8").toString(
    "base64url",
  );
  const signature = digest(
    binding,
    expiresAt,
    undefined,
    `${purpose}/${payload}`,
  );
  return signature ? `${expiresAt}.${payload}.${signature}` : null;
}

function readPayloadToken(
  binding: WorkspaceApprovalBinding,
  token: unknown,
  purpose: string,
  maxPayloadLength = 600,
) {
  if (
    typeof token !== "string" ||
    token.length > maxPayloadLength + 79 ||
    !/^\d{13}\.[a-zA-Z0-9_-]+\.[a-f\d]{64}$/.test(token)
  )
    return null;
  const [expiry, payload, signature] = token.split(".");
  const expiresAt = Number(expiry);
  if (expiresAt <= Date.now()) return null;
  const expected = digest(
    binding,
    expiresAt,
    undefined,
    `${purpose}/${payload}`,
  );
  if (
    !expected ||
    !timingSafeEqual(
      Buffer.from(signature!, "hex"),
      Buffer.from(expected, "hex"),
    )
  )
    return null;
  try {
    const values: unknown = JSON.parse(
      Buffer.from(payload!, "base64url").toString("utf8"),
    );
    return { expiresAt, values };
  } catch {
    return null;
  }
}

const signUnitToken = (
  binding: WorkspaceApprovalBinding,
  expiry: number,
  purpose: "codes" | "completed",
  values: string[],
) => signPayloadToken(binding, expiry, `unit/${purpose}`, values);
const readUnitToken = (
  binding: WorkspaceApprovalBinding,
  token: unknown,
  purpose: "codes" | "completed",
) => readPayloadToken(binding, token, `unit/${purpose}`, 8000);

type Receipt =
  | {
      expiresAt: number;
      actionUpdateProgress: ActionUpdateProgress;
      result?: never;
      draftId?: never;
    }
  | {
      expiresAt: number;
      unitUpdateProgress: UnitUpdateProgress;
      result?: never;
      draftId?: never;
    }
  | { expiresAt: number; setupDraftId: string; result?: never; draftId?: never }
  | { expiresAt: number; draftId: string; result?: never }
  | { expiresAt: number; result: Created; draftId?: never; unitIds?: string[] }
  | { expiresAt: number; unitIds: string[]; draftId?: never; result?: never };

const inFlight = new Set<string>();
const receipts = new Map<string, Receipt>();

function remember(key: string, receipt: Receipt) {
  if (receipts.has(key)) receipts.delete(key);
  if (receipts.size >= MAX_RECEIPTS) {
    for (const [oldKey, value] of receipts) {
      if (value.expiresAt <= Date.now()) receipts.delete(oldKey);
    }
    if (receipts.size >= MAX_RECEIPTS)
      receipts.delete(receipts.keys().next().value!);
  }
  receipts.set(key, receipt);
}

function refreshRecord(collection: string, id: string) {
  const href = `/platform/${collection}/${id}`;
  revalidatePath("/platform");
  revalidatePath(`/platform/${collection}`);
  revalidatePath(href);
  return href;
}

function suggestionError(error: unknown, fallback: string): string {
  const e =
    typeof error === "object" && error !== null
      ? (error as { message?: string; code?: string })
      : {};
  const message = e.message ?? "";
  if (/trial|read.only/i.test(message))
    return "This workspace is currently read-only.";
  if (/primary/i.test(message))
    return "Set your primary work area before submitting a suggestion.";
  if (/programme|category/i.test(message))
    return "The programme or category is no longer available. Request a new proposal.";
  if (e.code === "42501")
    return "You do not have permission to submit suggestions here.";
  return fallback;
}

export async function applyValidatedWorkspaceProposal({
  sessionDetail,
  input,
  supabase,
  site,
  organisationId,
  membershipId,
}: {
  sessionDetail?: unknown;
  input: ApplyWorkspaceProposalInput;
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
}): Promise<ApplyWorkspaceProposalResult> {
  const proposal = parseWorkspaceRecordProposal(input.proposal);
  if (!proposal || !uuid.safeParse(input.proposalKey).success) {
    return {
      ok: false,
      message: "This proposal is invalid. Request a new proposal.",
    };
  }
  const binding = {
    proposal,
    sessionId: input.sessionId,
    turnId: input.turnId,
    proposalKey: input.proposalKey,
    organisationId,
    membershipId,
    siteMode: site.mode,
    siteUnitId: site.mode === "site" ? site.activeSiteId : null,
  };
  const unitToken =
    proposal.type === "unit.create"
      ? readUnitToken(binding, input.approvalToken, "codes")
      : null;
  const hierarchyToken =
    proposal.type === "unit.create"
      ? readPayloadToken(binding, input.approvalToken, "unit/hierarchy", 64000)
      : null;
  const updateToken =
    proposal.type === "unit.update"
      ? readPayloadToken(binding, input.approvalToken, "unit/update", 64000)
      : null;
  const actionUpdateToken =
    proposal.type === "action.update"
      ? readPayloadToken(binding, input.approvalToken, "action/update", 64000)
      : null;
  const trainingToken = isWorkspaceTrainingParticipantProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type === "training.remove_session_participant"
          ? "training/remove_session_participant"
          : "training/add_session_participant",
        64000,
      )
    : null;
  const measurementToken = isWorkspaceProjectMeasurementProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        "project/record_measurement",
        64000,
      )
    : null;
  const metricToken = isWorkspaceProjectMetricProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        "project/add_metric",
        64000,
      )
    : null;
  const charterToken = isWorkspaceProjectCharterProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        "project/edit_charter",
        64000,
      )
    : null;
  const benefitLifecycleToken = isWorkspaceBenefitLifecycleProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const ciProjectLifecycleToken = isWorkspaceProjectLifecycleProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const ciProjectBenefitToken = isWorkspaceCiProjectBenefitProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const maturityToken = isWorkspaceLeanMaturityProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const gembaWalkToken = isWorkspaceGembaWalkProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const fiveSAuditToken = isWorkspaceFiveSAuditProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const sustainClosureToken = isWorkspaceCaseSustainClosureProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const causeDecisionToken = isWorkspaceCauseCountermeasureDecisionProposal(
    proposal,
  )
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const hypothesisTestToken = isWorkspaceHypothesisTestProposal(proposal)
    ? readPayloadToken(
        binding,
        input.approvalToken,
        proposal.type.replace(".", "/"),
        64000,
      )
    : null;
  const hypothesisToken =
    proposal.type === "problem_solving.create_hypothesis"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/hypothesis",
          64000,
        )
      : null;
  const caseActivationToken =
    proposal.type === "problem_solving.activate_case"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/activate_case",
          64000,
        )
      : null;
  const stageMoveToken =
    proposal.type === "problem_solving.move_stage"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/move_stage",
          64000,
        )
      : null;
  const problemSolvingActionToken =
    proposal.type === "problem_solving.create_action"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/create_action",
          64000,
        )
      : null;
  const countermeasureToken =
    proposal.type === "problem_solving.create_countermeasure"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/countermeasure",
          64000,
        )
      : null;
  const currentConditionItemToken =
    proposal.type === "problem_solving.create_current_condition_item"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/current_condition_item",
          64000,
        )
      : null;
  const containmentToken =
    proposal.type === "problem_solving.create_containment"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "problem_solving/containment",
          64000,
        )
      : null;
  const standaloneBenefitToken =
    proposal.type === "benefit.create_standalone"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "benefit/standalone",
          64000,
        )
      : null;
  const projectActionToken =
    proposal.type === "project.create_action"
      ? readPayloadToken(binding, input.approvalToken, "project/action", 64000)
      : null;
  const projectBenefitToken =
    proposal.type === "project.create_benefit"
      ? readPayloadToken(binding, input.approvalToken, "project/benefit", 64000)
      : null;
  const suggestionActionToken =
    proposal.type === "suggestion.create_action"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "suggestion/action",
          32000,
        )
      : null;
  const suggestionProjectToken =
    proposal.type === "suggestion.create_project"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "suggestion/project",
          16000,
        )
      : null;
  const suggestionImplementToken =
    proposal.type === "suggestion.implement"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "suggestion/implement",
          16000,
        )
      : null;
  const recognitionAwardToken =
    proposal.type === "recognition.award"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "recognition/award",
          16000,
        )
      : null;
  const suggestionReviewToken =
    proposal.type === "suggestion.review"
      ? readPayloadToken(
          binding,
          input.approvalToken,
          "suggestion/review",
          16000,
        )
      : null;
  const scheduleUpdateToken =
    proposal.type === "schedule.update"
      ? readPayloadToken(binding, input.approvalToken, "schedule/update", 16000)
      : null;
  const scheduleToken =
    proposal.type === "schedule.create"
      ? readPayloadToken(binding, input.approvalToken, "schedule/create", 16000)
      : null;
  const setupPurpose = isWorkspaceSetupProposal(proposal)
    ? `setup/${proposal.type}`
    : null;
  const setupToken = setupPurpose
    ? readPayloadToken(
        binding,
        input.approvalToken,
        `${setupPurpose}/plan`,
        64_000,
      )
    : null;
  const expiresAt = isWorkspaceTrainingParticipantProposal(proposal)
    ? trainingToken?.expiresAt
    : isWorkspaceBenefitLifecycleProposal(proposal)
      ? benefitLifecycleToken?.expiresAt
      : isWorkspaceProjectLifecycleProposal(proposal)
        ? ciProjectLifecycleToken?.expiresAt
        : isWorkspaceCiProjectBenefitProposal(proposal)
          ? ciProjectBenefitToken?.expiresAt
          : isWorkspaceLeanMaturityProposal(proposal)
            ? maturityToken?.expiresAt
            : isWorkspaceGembaWalkProposal(proposal)
              ? gembaWalkToken?.expiresAt
              : isWorkspaceFiveSAuditProposal(proposal)
                ? fiveSAuditToken?.expiresAt
                : isWorkspaceCaseSustainClosureProposal(proposal)
                  ? sustainClosureToken?.expiresAt
                  : isWorkspaceCauseCountermeasureDecisionProposal(proposal)
                    ? causeDecisionToken?.expiresAt
                    : isWorkspaceHypothesisTestProposal(proposal)
                      ? hypothesisTestToken?.expiresAt
                      : proposal.type === "problem_solving.create_action"
                        ? problemSolvingActionToken?.expiresAt
                        : proposal.type === "problem_solving.move_stage"
                          ? stageMoveToken?.expiresAt
                          : proposal.type === "problem_solving.activate_case"
                            ? caseActivationToken?.expiresAt
                            : proposal.type ===
                                "problem_solving.create_countermeasure"
                              ? countermeasureToken?.expiresAt
                              : proposal.type ===
                                  "problem_solving.create_hypothesis"
                                ? hypothesisToken?.expiresAt
                                : proposal.type ===
                                    "problem_solving.create_current_condition_item"
                                  ? currentConditionItemToken?.expiresAt
                                  : proposal.type ===
                                      "problem_solving.create_containment"
                                    ? containmentToken?.expiresAt
                                    : proposal.type ===
                                        "benefit.create_standalone"
                                      ? standaloneBenefitToken?.expiresAt
                                      : proposal.type ===
                                          "project.create_action"
                                        ? projectActionToken?.expiresAt
                                        : proposal.type ===
                                            "project.create_benefit"
                                          ? projectBenefitToken?.expiresAt
                                          : proposal.type ===
                                              "suggestion.create_action"
                                            ? suggestionActionToken?.expiresAt
                                            : proposal.type ===
                                                "suggestion.create_project"
                                              ? suggestionProjectToken?.expiresAt
                                              : proposal.type ===
                                                  "suggestion.implement"
                                                ? suggestionImplementToken?.expiresAt
                                                : proposal.type ===
                                                    "recognition.award"
                                                  ? recognitionAwardToken?.expiresAt
                                                  : proposal.type ===
                                                      "suggestion.review"
                                                    ? suggestionReviewToken?.expiresAt
                                                    : proposal.type ===
                                                        "schedule.update"
                                                      ? scheduleUpdateToken?.expiresAt
                                                      : proposal.type ===
                                                          "schedule.create"
                                                        ? scheduleToken?.expiresAt
                                                        : proposal.type ===
                                                            "action.update"
                                                          ? actionUpdateToken?.expiresAt
                                                          : proposal.type ===
                                                              "unit.update"
                                                            ? updateToken?.expiresAt
                                                            : setupPurpose
                                                              ? setupToken?.expiresAt
                                                              : proposal.type ===
                                                                  "unit.create"
                                                                ? (hierarchyToken?.expiresAt ??
                                                                  unitToken?.expiresAt)
                                                                : isWorkspaceProjectCharterProposal(
                                                                      proposal,
                                                                    )
                                                                  ? charterToken?.expiresAt
                                                                  : isWorkspaceProjectMetricProposal(
                                                                        proposal,
                                                                      )
                                                                    ? metricToken?.expiresAt
                                                                    : isWorkspaceProjectMeasurementProposal(
                                                                          proposal,
                                                                        )
                                                                      ? measurementToken?.expiresAt
                                                                      : verifyToken(
                                                                          binding,
                                                                          input.approvalToken,
                                                                        );
  if (!expiresAt)
    return {
      ok: false,
      message:
        "This proposal is expired or has changed. Request a new proposal.",
    };
  if (
    input.draftSuggestionId !== undefined ||
    input.draftRetryToken !== undefined
  ) {
    if (
      proposal.type !== "suggestion.create" ||
      !uuid.safeParse(input.draftSuggestionId).success ||
      verifyToken(binding, input.draftRetryToken, input.draftSuggestionId) !==
        expiresAt
    ) {
      return {
        ok: false,
        message: "This retry does not match the saved suggestion draft.",
      };
    }
  }

  let signedSetupDraftId: string | undefined;
  if (input.setupRetryToken !== undefined) {
    const retry = setupPurpose
      ? readPayloadToken(
          binding,
          input.setupRetryToken,
          `${setupPurpose}/draft`,
        )
      : null;
    const id = uuid.safeParse(retry?.values);
    if (
      !retry ||
      retry.expiresAt !== expiresAt ||
      !id.success ||
      proposal.type === "suggestion_categories.create" ||
      proposal.type === "people_invitation.send"
    )
      return {
        ok: false,
        message: "This retry does not match the saved setup draft.",
      };
    signedSetupDraftId = id.data;
  }

  let actionUpdateProgress: ActionUpdateProgress = [];
  if (proposal.type === "action.update" && input.unitRetryToken !== undefined) {
    const retry = readPayloadToken(
      binding,
      input.unitRetryToken,
      "action/update/progress",
      64000,
    );
    if (!retry || retry.expiresAt !== expiresAt || !Array.isArray(retry.values))
      return {
        ok: false,
        message: "This retry does not match the approved Action update.",
      };
    actionUpdateProgress = retry.values as ActionUpdateProgress;
  }
  let updateProgress: UnitUpdateProgress = [];
  if (proposal.type === "unit.update" && input.unitRetryToken !== undefined) {
    const retry = readPayloadToken(
      binding,
      input.unitRetryToken,
      "unit/update/progress",
      64000,
    );
    if (!retry || retry.expiresAt !== expiresAt || !Array.isArray(retry.values))
      return {
        ok: false,
        message: "This retry does not match the approved structure update.",
      };
    updateProgress = retry.values as UnitUpdateProgress;
  }
  let completedIds: string[] = [];
  if (
    proposal.type !== "unit.update" &&
    proposal.type !== "action.update" &&
    input.unitRetryToken !== undefined
  ) {
    const retry =
      proposal.type === "unit.create"
        ? readUnitToken(binding, input.unitRetryToken, "completed")
        : null;
    if (
      proposal.type !== "unit.create" ||
      !retry ||
      retry.expiresAt !== expiresAt ||
      !Array.isArray(retry.values) ||
      retry.values.length < 1 ||
      retry.values.length >= proposal.unit.units.length ||
      !retry.values.every((id: unknown) => uuid.safeParse(id).success)
    ) {
      return {
        ok: false,
        message: "This retry does not match the saved areas.",
      };
    }
    completedIds = retry.values as string[];
  }

  const key = JSON.stringify([
    organisationId,
    membershipId,
    input.sessionId,
    input.proposalKey,
    ...(isWorkspaceTrainingParticipantProposal(proposal) ||
    isWorkspaceHypothesisTestProposal(proposal) ||
    isWorkspaceCauseCountermeasureDecisionProposal(proposal) ||
    isWorkspaceCaseSustainClosureProposal(proposal) ||
    isWorkspaceFiveSAuditProposal(proposal) ||
    isWorkspaceLeanMaturityProposal(proposal) ||
    isWorkspaceCiProjectBenefitProposal(proposal) ||
    isWorkspaceProjectLifecycleProposal(proposal) ||
    isWorkspaceProjectCharterProposal(proposal) ||
    isWorkspaceProjectMetricProposal(proposal) ||
    isWorkspaceProjectMeasurementProposal(proposal) ||
    isWorkspaceBenefitLifecycleProposal(proposal) ||
    isWorkspaceGembaWalkProposal(proposal)
      ? [input.approvalToken]
      : []),
  ]);
  if (inFlight.has(key))
    return { ok: false, message: "This proposal is still being saved." };
  inFlight.add(key);
  try {
    if (isWorkspaceTrainingParticipantProposal(proposal)) {
      const plan = trainingToken?.values as TrainingParticipantPlan | undefined;
      if (
        !plan ||
        "training." + plan.operation !== proposal.type ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        trainingParticipantCancelledSince(sessionDetail, input.turnId)
      )
        return {
          ok: false,
          message:
            "This training participant approval is no longer valid. Request a new proposal.",
        };
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateTrainingParticipantReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceTrainingParticipant(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType:
          proposal.type === "training.remove_session_participant"
            ? "training_participant_removed"
            : "training_participant_added",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/training",
        "/platform/training/sessions",
        applied.href,
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceProjectMeasurementProposal(proposal)) {
      const plan = measurementToken?.values as
        CiProjectMeasurementPlan | undefined;
      if (
        !plan ||
        plan.operation !== "record_measurement" ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        ciProjectMeasurementCancelledSince(sessionDetail, input.turnId) ||
        (await benefitLifecycleReplacementSince(sessionDetail, input.turnId, {
          supabase,
          site,
          organisationId,
          membershipId,
        }))
      ) {
        return {
          ok: false,
          message:
            "This CI Project measurement approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCiProjectMeasurementReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCiProjectMeasurement(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "project_measurement_recorded",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceProjectMetricProposal(proposal)) {
      const plan = metricToken?.values as CiProjectMetricPlan | undefined;
      if (
        !plan ||
        plan.operation !== "add_metric" ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        ciProjectMetricCancelledSince(sessionDetail, input.turnId) ||
        (await benefitLifecycleReplacementSince(sessionDetail, input.turnId, {
          supabase,
          site,
          organisationId,
          membershipId,
        }))
      ) {
        return {
          ok: false,
          message:
            "This CI Project success measure approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCiProjectMetricReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCiProjectMetric(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "project_metric_added",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceProjectCharterProposal(proposal)) {
      const plan = charterToken?.values as CiProjectCharterPlan | undefined;
      if (
        !plan ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        ciProjectCharterCancelledSince(sessionDetail, input.turnId) ||
        (await benefitLifecycleReplacementSince(sessionDetail, input.turnId, {
          supabase,
          site,
          organisationId,
          membershipId,
        }))
      ) {
        return {
          ok: false,
          message:
            "This CI Project charter approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCiProjectCharterReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCiProjectCharter(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "project_charter_updated",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceBenefitLifecycleProposal(proposal)) {
      const plan = benefitLifecycleToken?.values as
        BenefitLifecyclePlan | undefined;
      if (
        !plan ||
        proposal.type !== "benefit." + plan.operation ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        benefitLifecycleCancelledSince(sessionDetail, input.turnId) ||
        (await benefitLifecycleReplacementSince(sessionDetail, input.turnId, {
          supabase,
          site,
          organisationId,
          membershipId,
        }))
      ) {
        return {
          ok: false,
          message:
            "This Benefit approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateBenefitLifecycleReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceBenefitLifecycle(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: (
          {
            submit_forecast: "benefit_forecast_submitted",
            start_realisation: "benefit_realisation_started",
            mark_realised: "benefit_marked_realised",
            return_to_draft: "benefit_returned_to_draft",
            withdraw: "benefit_withdrawn",
            cancel: "benefit_cancelled",
          } as const
        )[plan.operation],
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/benefits",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceProjectLifecycleProposal(proposal)) {
      const plan = ciProjectLifecycleToken?.values as
        CiProjectLifecyclePlan | undefined;
      if (
        !plan ||
        proposal.type !== "project." + plan.operation ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        ciProjectLifecycleCancelledSince(sessionDetail, input.turnId) ||
        (await benefitLifecycleReplacementSince(sessionDetail, input.turnId, {
          supabase,
          site,
          organisationId,
          membershipId,
        }))
      ) {
        return {
          ok: false,
          message:
            "This CI Project approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCiProjectLifecycleReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCiProjectLifecycle(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: (
          {
            submit_charter: "project_charter_submitted",
            approve: "project_approved",
            start: "project_started",
            return_to_draft: "project_returned_to_draft",
            hold: "project_held",
            resume: "project_resumed",
            complete: "project_completed",
            cancel: "project_cancelled",
          } as const
        )[plan.operation],
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceCiProjectBenefitProposal(proposal)) {
      const plan = ciProjectBenefitToken?.values as
        CiProjectBenefitPlan | undefined;
      if (
        !plan ||
        proposal.type !== "project." + plan.operation ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        cancelledSince(sessionDetail, input.turnId)
      ) {
        return {
          ok: false,
          message:
            "This CI Project approval is no longer valid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCiProjectBenefitReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCiProjectBenefit(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType:
          plan.operation === "assign_team_member"
            ? "project_team_member_assigned"
            : "project_phase_completed",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        applied.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceLeanMaturityProposal(proposal)) {
      const plan = maturityToken?.values as LeanMaturityPlan | undefined;
      if (
        !plan ||
        proposal.type !== "maturity." + plan.operation ||
        Buffer.byteLength(JSON.stringify(plan)) > 36000 ||
        input.setupRetryToken ||
        input.draftRetryToken ||
        input.unitRetryToken ||
        cancelledSince(sessionDetail, input.turnId)
      )
        return {
          ok: false,
          message:
            "This Maturity approval is no longer valid. Request a new proposal.",
        };
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateLeanMaturityReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, ...allowed, alreadyCreated: true };
      }
      const applied = await applyWorkspaceLeanMaturity(
        context,
        plan,
        input.approvalToken,
      );
      if (!applied.ok) return applied;
      const recordTypes = {
        start_maturity_assessment: "maturity_assessment_started",
        upsert_maturity_assessment_answer: "maturity_assessment_answer",
        upsert_maturity_assessment_note: "maturity_assessment_note",
        create_maturity_action: "maturity_assessment_action",
        complete_self_assessment: "maturity_self_assessment_completed",
        submit_maturity_assessment: "maturity_assessment_submitted",
      } as const;
      const result: Created = {
        ...applied,
        recordType: recordTypes[plan.operation],
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/maturity",
        "/platform/maturity/assessments",
        applied.href,
        "/platform",
        "/platform/leanai",
        ...(plan.operation === "create_maturity_action"
          ? ["/platform/actions", "/platform/actions/" + applied.id]
          : []),
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceGembaWalkProposal(proposal)) {
      const plan = gembaWalkToken?.values as GembaWalkPlan | undefined;
      if (
        !plan ||
        proposal.type !== `gemba.${plan.operation}` ||
        (plan.operation !== "start_gemba_walk" &&
          !uuid.safeParse(plan.walkId).success)
      ) {
        return {
          ok: false,
          message:
            "This Gemba walk proposal is invalid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateGembaWalkReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return {
          ...receipt.result,
          ...(plan.operation === "complete_gemba_walk"
            ? {
                label: allowed.label ?? receipt.result.label,
                completionSummary: allowed.completionSummary ?? null,
              }
            : {}),
          alreadyCreated: true,
        };
      }
      const applied = await applyWorkspaceGembaWalk(context, plan);
      if (!applied.ok) return applied;
      const recordTypes = {
        start_gemba_walk: "gemba_walk",
        upsert_gemba_walk_answer: "gemba_walk_answer",
        create_gemba_observation: "gemba_walk_observation",
        create_gemba_action: "gemba_walk_action",
        complete_gemba_walk: "gemba_walk_completed",
      } as const;
      const result: Created = {
        ...applied,
        recordType: recordTypes[plan.operation],
      };
      remember(key, { expiresAt, result });
      const walkId = plan.walkId ?? applied.id;
      for (const path of [
        "/platform/gemba",
        "/platform/gemba/history",
        "/platform/gemba/definitions/" + plan.definitionId,
        "/platform/gemba/walks/" + walkId,
        "/platform",
        "/platform/leanai",
        ...(plan.operation === "create_gemba_action"
          ? ["/platform/actions", "/platform/actions/" + applied.id]
          : []),
        ...(plan.snapshot.occurrence?.id ||
        plan.snapshot.walk?.schedule_occurrence_id
          ? ["/platform/schedule"]
          : []),
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceFiveSAuditProposal(proposal)) {
      const plan = fiveSAuditToken?.values as FiveSAuditPlan | undefined;
      if (
        !plan ||
        proposal.type !== `five_s.${plan.operation}` ||
        (plan.operation !== "start_five_s_audit" &&
          !uuid.safeParse(plan.auditId).success)
      ) {
        return {
          ok: false,
          message: "This 5S audit proposal is invalid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateFiveSAuditReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, alreadyCreated: true };
      }
      const applied = await applyWorkspaceFiveSAudit(context, plan);
      if (!applied.ok) return applied;
      const recordTypes = {
        start_five_s_audit: "five_s_audit",
        upsert_five_s_audit_answer: "five_s_audit_answer",
        create_five_s_finding: "five_s_audit_finding",
        create_five_s_action: "five_s_audit_action",
        complete_five_s_audit: "five_s_audit_completed",
      } as const;
      const result: Created = {
        ...applied,
        recordType: recordTypes[plan.operation],
      };
      remember(key, { expiresAt, result });
      const auditId = plan.auditId ?? applied.id;
      for (const path of [
        "/platform/5s",
        "/platform/5s/history",
        "/platform/5s/audits/" + auditId,
        "/platform",
        "/platform/leanai",
        ...(plan.operation === "create_five_s_action"
          ? ["/platform/actions", "/platform/actions/" + applied.id]
          : []),
        ...(plan.snapshot.occurrence?.id ||
        plan.snapshot.audit?.schedule_occurrence_id
          ? ["/platform/schedule"]
          : []),
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceCaseSustainClosureProposal(proposal)) {
      const plan = sustainClosureToken?.values as
        CaseSustainClosurePlan | undefined;
      if (
        !plan ||
        !uuid.safeParse(plan.caseId).success ||
        proposal.type !== `problem_solving.${plan.operation}`
      ) {
        return {
          ok: false,
          message: "This case proposal is invalid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCaseSustainClosureReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCaseSustainClosure(context, plan);
      if (!applied.ok) return applied;
      const recordTypes = {
        update_problem_solving_problem_statement:
          "problem_solving_problem_statement_update",
        update_problem_solving_target_condition:
          "problem_solving_target_condition_update",
        upsert_problem_solving_sustain_plan:
          "problem_solving_sustain_plan_upsert",
        create_problem_solving_lessons_learned:
          "problem_solving_lessons_learned_create",
        close_problem_solving_case: "problem_solving_case_close",
      } as const;
      const result: Created = {
        ...applied,
        recordType: recordTypes[plan.operation],
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceCauseCountermeasureDecisionProposal(proposal)) {
      const plan = causeDecisionToken?.values as
        CauseCountermeasureDecisionPlan | undefined;
      if (
        !plan ||
        !uuid.safeParse(plan.caseId).success ||
        proposal.type !== `problem_solving.${plan.operation}`
      ) {
        return {
          ok: false,
          message: "This decision proposal is invalid. Request a new proposal.",
        };
      }
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateCauseCountermeasureDecisionReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, alreadyCreated: true };
      }
      const applied = await applyWorkspaceCauseCountermeasureDecision(
        context,
        plan,
      );
      if (!applied.ok) return applied;
      const recordTypes = {
        verify_cause_hypothesis: "problem_solving_cause_verify",
        reject_cause_hypothesis: "problem_solving_cause_reject",
        verify_current_condition_item:
          "problem_solving_current_condition_verify",
        select_countermeasure: "problem_solving_countermeasure_select",
        reject_countermeasure: "problem_solving_countermeasure_reject",
        link_countermeasure_causes:
          "problem_solving_countermeasure_cause_links",
      } as const;
      const result: Created = {
        ...applied,
        recordType: recordTypes[plan.operation],
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceHypothesisTestProposal(proposal)) {
      const plan = hypothesisTestToken?.values as
        HypothesisTestPlan | undefined;
      if (
        !plan ||
        !uuid.safeParse(plan.caseId).success ||
        !uuid.safeParse(plan.hypothesisId).success ||
        proposal.type !== `problem_solving.${plan.operation}_hypothesis_test`
      )
        return {
          ok: false,
          message:
            "This hypothesis test proposal is invalid. Request a new proposal.",
        };
      const context = {
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now()) {
        const allowed = await validateHypothesisTestReceipt(
          context,
          plan,
          receipt.result.id,
        );
        if (!allowed.ok) return allowed;
        return { ...receipt.result, alreadyCreated: true };
      }
      const applied = await applyWorkspaceHypothesisTest(context, plan);
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType:
          plan.operation === "create"
            ? "problem_solving_hypothesis_test_created"
            : plan.operation === "complete"
              ? "problem_solving_hypothesis_test_completed"
              : "problem_solving_hypothesis_test_cancelled",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.create_hypothesis") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = hypothesisToken?.values as HypothesisPlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This hypothesis proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceHypothesis(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_hypothesis",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.activate_case") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = caseActivationToken?.values as
        CaseActivationPlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This case activation proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceCaseActivation(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_case_activation",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.move_stage") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = stageMoveToken?.values as StageMovePlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This stage move proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceStageMove(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_stage_move",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.create_action") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = problemSolvingActionToken?.values as
        ProblemSolvingActionPlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This Problem Solving action proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceProblemSolvingAction(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_action",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/actions",
        "/platform/actions/" + applied.id,
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.create_countermeasure") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = countermeasureToken?.values as
        CountermeasurePlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This countermeasure proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceCountermeasure(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_countermeasure",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.create_current_condition_item") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = currentConditionItemToken?.values as
        CurrentConditionItemPlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This current condition item proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceCurrentConditionItem(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_current_condition_item",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "problem_solving.create_containment") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = containmentToken?.values as ContainmentPlan | undefined;
      if (!plan || !uuid.safeParse(plan.caseId).success)
        return {
          ok: false,
          message:
            "This containment proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceContainment(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = {
        ...applied,
        recordType: "problem_solving_containment",
      };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/problem-solving",
        "/platform/problem-solving/" + plan.caseId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "benefit.create_standalone") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = standaloneBenefitToken?.values as
        StandaloneBenefitPlan | undefined;
      if (!plan || !uuid.safeParse(plan.siteId).success)
        return {
          ok: false,
          message:
            "This standalone Benefit proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceStandaloneBenefit(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "benefit" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/benefits",
        "/platform/benefits/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "project.create_action") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = projectActionToken?.values as ProjectActionPlan | undefined;
      if (!plan || !uuid.safeParse(plan.projectId).success)
        return {
          ok: false,
          message:
            "This CI Project proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceProjectAction(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "action" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        "/platform/projects/" + plan.projectId,
        "/platform/actions",
        "/platform/actions/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "project.create_benefit") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = projectBenefitToken?.values as
        ProjectBenefitPlan | undefined;
      if (!plan || !uuid.safeParse(plan.projectId).success)
        return {
          ok: false,
          message:
            "This CI Project proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceProjectBenefit(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "benefit" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/projects",
        "/platform/projects/" + plan.projectId,
        "/platform/benefits",
        "/platform/benefits/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "suggestion.create_action") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = suggestionActionToken?.values as
        SuggestionActionPlan | undefined;
      if (!plan || !uuid.safeParse(plan.suggestionId).success)
        return {
          ok: false,
          message:
            "This Suggestion proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceSuggestionAction(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "action" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/suggestions",
        "/platform/suggestions/" + plan.suggestionId,
        "/platform/actions",
        "/platform/actions/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "suggestion.create_project") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = suggestionProjectToken?.values as
        SuggestionProjectPlan | undefined;
      if (!plan || !uuid.safeParse(plan.suggestionId).success)
        return {
          ok: false,
          message:
            "This Suggestion proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceSuggestionProject(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "project" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/suggestions",
        "/platform/suggestions/" + plan.suggestionId,
        "/platform/projects",
        "/platform/projects/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "suggestion.implement") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = suggestionImplementToken?.values as
        SuggestionImplementPlan | undefined;
      if (!plan || !uuid.safeParse(plan.suggestionId).success)
        return {
          ok: false,
          message:
            "This Suggestion proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceSuggestionImplement(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "suggestion" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/suggestions",
        "/platform/suggestions/review",
        "/platform/suggestions/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "recognition.award") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = recognitionAwardToken?.values as
        RecognitionAwardPlan | undefined;
      if (
        !plan ||
        ![plan.recipientId, plan.typeId, plan.unitId].every(
          (id) => uuid.safeParse(id).success,
        )
      )
        return {
          ok: false,
          message:
            "This recognition proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceRecognitionAward(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok) return applied;
      const result: Created = { ...applied, recordType: "recognition" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/recognition",
        "/platform/recognition/" + result.id,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "suggestion.review") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = suggestionReviewToken?.values as
        SuggestionReviewPlan | undefined;
      if (!plan || !uuid.safeParse(plan.suggestionId).success)
        return {
          ok: false,
          message:
            "This Suggestion proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceSuggestionReview(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      for (const path of [
        "/platform/suggestions",
        "/platform/suggestions/review",
        "/platform/suggestions/" + plan.suggestionId,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      if (!applied.ok)
        return {
          ok: false,
          message: applied.message,
          suggestionReviewHref: "/platform/suggestions/review",
        };
      const result: Created = { ...applied, recordType: "suggestion" };
      remember(key, { expiresAt, result });
      return result;
    }
    if (proposal.type === "schedule.update") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = scheduleUpdateToken?.values as
        ScheduleUpdatePlan | undefined;
      if (!plan || !uuid.safeParse(plan.scheduleId).success)
        return {
          ok: false,
          message: "This schedule proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceScheduleUpdate(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
      );
      if (!applied.ok)
        return {
          ok: false,
          message: applied.message,
          scheduleHref: "/platform/schedule",
        };
      const result: Created = { ...applied, recordType: "schedule" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/schedule",
        result.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (proposal.type === "schedule.create") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const plan = scheduleToken?.values as ScheduleCreatePlan | undefined;
      if (
        !plan ||
        !uuid.safeParse(plan.activityResourceId).success ||
        !uuid.safeParse(plan.unitId).success ||
        !uuid.safeParse(plan.ownerMembershipId).success
      )
        return {
          ok: false,
          message: "This schedule proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceScheduleCreate(
        { supabase, site, organisationId, membershipId, proposal },
        plan,
        Math.max(plan.preparedAt, expiresAt - TTL_MS),
      );
      if (!applied.ok)
        return {
          ok: false,
          message: applied.message,
          scheduleHref: "/platform/schedule",
        };
      const result: Created = { ...applied, recordType: "schedule" };
      remember(key, { expiresAt, result });
      for (const path of [
        "/platform/schedule",
        result.href,
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      return result;
    }
    if (isWorkspaceSetupProposal(proposal)) {
      const plan = setupToken?.values as SetupPlan | undefined;
      if (plan?.type !== proposal.type)
        return {
          ok: false,
          message: "This setup proposal is invalid. Request a new proposal.",
        };
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const rememberedDraft =
        receipt && "setupDraftId" in receipt && receipt.expiresAt > Date.now()
          ? receipt.setupDraftId
          : undefined;
      if (
        rememberedDraft &&
        signedSetupDraftId &&
        rememberedDraft !== signedSetupDraftId
      )
        return {
          ok: false,
          message: "This retry does not match the saved setup draft.",
        };
      const rememberDraft = (id: string) =>
        remember(key, { expiresAt, setupDraftId: id });
      const applied = await applyWorkspaceSetup({
        supabase,
        site,
        organisationId,
        proposal,
        approvedPlan: plan,
        membershipId,
        preparedAfter: expiresAt - TTL_MS,
        retryRecordId: rememberedDraft ?? signedSetupDraftId,
        rememberDraft,
        signRetry: (id) =>
          signPayloadToken(binding, expiresAt, `${setupPurpose}/draft`, id),
      });
      if (applied.ok) remember(key, { expiresAt, result: applied });
      return applied;
    }
    if (proposal.type === "action.update") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      if (
        receipt &&
        "actionUpdateProgress" in receipt &&
        receipt.expiresAt > Date.now()
      )
        actionUpdateProgress = receipt.actionUpdateProgress;
      const plan = actionUpdateToken?.values as ActionUpdatePlan;
      if (!plan || plan.entries.length !== proposal.action.updates.length)
        return {
          ok: false,
          message: "This Action proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceActionUpdate({
        supabase,
        site,
        organisationId,
        membershipId,
        plan,
        progress: actionUpdateProgress,
        rememberProgress: (progress) =>
          remember(key, { expiresAt, actionUpdateProgress: progress }),
      });
      for (const path of [
        "/platform/actions",
        "/platform",
        "/platform/leanai",
        ...plan.entries.map((e) => `/platform/actions/${e.id}`),
      ])
        revalidatePath(path);
      if (!applied.ok) {
        const retry =
          "progress" in applied && applied.progress
            ? signPayloadToken(
                binding,
                expiresAt,
                "action/update/progress",
                applied.progress,
              )
            : null;
        return {
          ok: false,
          message: applied.message,
          ...(retry ? { unitRetryToken: retry } : {}),
        };
      }
      const result: Created = {
        ok: true,
        recordType: "action",
        actionUpdated: true,
        id: applied.id,
        label: applied.label,
        href: applied.multiple
          ? "/platform/actions"
          : `/platform/actions/${applied.id}`,
        ...(applied.multiple ? { multipleActions: true } : {}),
        ...(applied.already ? { alreadyCreated: true } : {}),
      };
      remember(key, { expiresAt, result });
      return result;
    }
    if (proposal.type === "unit.update") {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      if (
        receipt &&
        "unitUpdateProgress" in receipt &&
        receipt.expiresAt > Date.now()
      )
        updateProgress = receipt.unitUpdateProgress;
      const plan = updateToken?.values as UnitUpdatePlan;
      if (!plan || plan.entries.length !== proposal.unit.updates.length)
        return {
          ok: false,
          message:
            "This structure proposal is invalid. Request a new proposal.",
        };
      const applied = await applyWorkspaceUnitUpdate({
        supabase,
        site,
        organisationId,
        plan,
        progress: updateProgress,
        rememberProgress: (progress) =>
          remember(key, { expiresAt, unitUpdateProgress: progress }),
      });
      // Refresh even after an uncertain response: the database may have committed.
      for (const path of [
        "/platform/settings/structure",
        "/platform/setup",
        "/platform",
        "/platform/leanai",
      ])
        revalidatePath(path);
      if (!applied.ok) {
        const retry =
          "progress" in applied && applied.progress
            ? signPayloadToken(
                binding,
                expiresAt,
                "unit/update/progress",
                applied.progress,
              )
            : null;
        return {
          ok: false,
          message: applied.message,
          ...(retry ? { unitRetryToken: retry } : {}),
        };
      }
      const result: Created = {
        ok: true,
        recordType: "unit",
        unitUpdated: true,
        id: applied.id,
        label: applied.label,
        href: "/platform/settings/structure",
        ...(applied.already ? { alreadyCreated: true } : {}),
      };
      remember(key, { expiresAt, result });
      return result;
    }
    if (proposal.type === "unit.create") {
      if (
        !hierarchyToken &&
        !areApprovedCodes(unitToken?.values, proposal.unit.units.length)
      )
        return {
          ok: false,
          message:
            "The approved area codes are invalid. Request a new proposal.",
        };
      const receipt = receipts.get(key);
      const rememberedIds =
        receipt && "unitIds" in receipt && receipt.expiresAt > Date.now()
          ? receipt.unitIds
          : undefined;
      if (rememberedIds && rememberedIds.length >= completedIds.length)
        completedIds = rememberedIds;
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const hierarchyApplied = hierarchyToken
        ? await applyUnitHierarchy({
            supabase,
            site,
            organisationId,
            proposal,
            approvedPlan: hierarchyToken.values as UnitHierarchyPlan,
            completedIds,
            rememberIds: (ids) => remember(key, { expiresAt, unitIds: ids }),
          })
        : null;
      const applied =
        hierarchyApplied ??
        (await createWorkspaceUnits({
          supabase,
          site,
          organisationId,
          proposal,
          codes: unitToken!.values as string[],
          completedIds,
        }));
      if (!applied.ok) return applied;
      const { outcome } = applied;
      const hierarchy = hierarchyApplied?.ok ? hierarchyApplied : null;
      const names =
        hierarchy?.names ?? proposal.unit.units.map(({ name }) => name);
      const changed = outcome.completedIds.length > completedIds.length;
      const refreshStructure = () => {
        if (!changed) return;
        for (const path of [
          "/platform/settings/structure",
          "/platform/setup",
          "/platform",
          "/platform/leanai",
        ])
          revalidatePath(path);
      };
      if (outcome.failed) {
        if (!outcome.completedIds.length)
          return {
            ok: false,
            message:
              `Could not create “${outcome.failed}”. ${outcome.message ?? ""}`.trim(),
          };
        remember(key, { expiresAt, unitIds: outcome.completedIds });
        refreshStructure();
        const signedRetry = signUnitToken(
          binding,
          expiresAt,
          "completed",
          outcome.completedIds,
        );
        const created = names.slice(0, outcome.completedIds.length).join(", ");
        const stopped = names.slice(outcome.completedIds.length + 1).join(", ");
        return {
          ok: false,
          message:
            `${hierarchy?.reused.length ? "Verified (created or reused)" : "Created"}: ${created}. Could not create “${outcome.failed}”.${stopped ? ` Not attempted: ${stopped}.` : ""} ${outcome.message ?? ""}`.trim(),
          ...(signedRetry ? { unitRetryToken: signedRetry } : {}),
        };
      }
      const result: Created = {
        ok: true,
        recordType: "unit",
        id: outcome.completedIds[0]!,
        label: hierarchy?.reused.length
          ? `Created: ${hierarchy.created.join(", ")}. Reused existing: ${hierarchy.reused.join(", ")}`
          : names.join(", "),
        href: "/platform/settings/structure",
        ...(completedIds.length === names.length
          ? { alreadyCreated: true }
          : {}),
      };
      remember(key, { expiresAt, result, unitIds: outcome.completedIds });
      refreshStructure();
      return result;
    }

    if (isWorkspaceDraftProposal(proposal)) {
      const receipt = receipts.get(key);
      if (receipt?.result && receipt.expiresAt > Date.now())
        return { ...receipt.result, alreadyCreated: true };
      const prepared = await prepareWorkspaceDraftProposal({
        supabase,
        site,
        organisationId,
        membershipId,
        proposal,
      });
      if (!prepared.ok) return { ok: false, message: prepared.message };
      const resolved = prepared.proposal;
      if (resolved.type === "problem_solving_case.create") {
        const c = resolved.problem_solving_case;
        const { data: id, error } = await callActionRpc<string>(
          supabase,
          "create_problem_solving_case_draft",
          {
            target_title: c.title,
            target_organisation_unit_id: c.organisation_unit_id,
            target_owner_membership_id: c.owner_membership_id,
            ...(c.problem_statement
              ? { target_problem_statement: c.problem_statement }
              : {}),
            ...(c.priority ? { target_priority: c.priority } : {}),
            ...(c.severity ? { target_severity: c.severity } : {}),
            ...(c.method_version_id
              ? { target_method_version_id: c.method_version_id }
              : {}),
          },
        );
        if (error || !uuid.safeParse(id).success || !id)
          return {
            ok: false,
            message:
              "The Problem Solving case draft could not be created. Check your permissions and current options.",
          };
        const result: Created = {
          ok: true,
          recordType: "problem_solving_case",
          id,
          label: c.title,
          href: `/platform/problem-solving/${id}`,
        };
        remember(key, { expiresAt, result });
        refreshRecord("problem-solving", id);
        revalidatePath("/platform/leanai");
        return result;
      }
      const p = resolved.project;
      const { data: id, error } = await callActionRpc<string>(
        supabase,
        "create_improvement_project",
        {
          target_title: p.title,
          target_unit_id: p.unit_id,
          ...(p.problem_statement
            ? { target_problem_statement: p.problem_statement }
            : {}),
          ...(p.objective ? { target_objective: p.objective } : {}),
          ...(p.expected_impact_summary
            ? { target_expected_impact_summary: p.expected_impact_summary }
            : {}),
        },
      );
      if (error || !uuid.safeParse(id).success || !id)
        return {
          ok: false,
          message:
            "The CI Project draft could not be created. Check your permissions and current options.",
        };
      const result: Created = {
        ok: true,
        recordType: "project",
        id,
        label: p.title,
        href: `/platform/projects/${id}`,
        warning:
          "The draft was created. Open it to verify the charter and owner.",
      };
      // Remember the created ID before any subsequent RPC. Never repeat creation on partial failure.
      remember(key, { expiresAt, result });
      const failed: string[] = [];
      if (p.priority || p.methodology_version_id) {
        try {
          const { error } = await callActionRpc(
            supabase,
            "update_ci_project_draft",
            {
              target_project_id: id,
              ...(p.priority ? { target_priority: p.priority } : {}),
              ...(p.methodology_version_id
                ? { target_methodology_version_id: p.methodology_version_id }
                : {}),
            },
          );
          if (error) failed.push("charter fields");
        } catch {
          failed.push("charter fields");
        }
      }
      try {
        const { error } = await callActionRpc(
          supabase,
          "assign_ci_project_team_member",
          {
            target_project_id: id,
            target_membership_id: p.owner_membership_id,
            target_team_role: "owner",
          },
        );
        if (error) failed.push("owner assignment");
      } catch {
        failed.push("owner assignment");
      }
      if (failed.length)
        result.warning =
          "Draft created, but " +
          failed.join(" and ") +
          " could not be saved. Open the draft to finish setup.";
      else delete result.warning;
      remember(key, { expiresAt, result });
      refreshRecord("projects", id);
      revalidatePath("/platform/leanai");
      return result;
    }

    const options = await loadWorkspaceFormOptions({
      supabase,
      site,
      organisationId,
      membershipId,
    });
    const validated = validateWorkspaceRecordProposal(proposal, options);
    if (!validated.ok) return { ok: false, message: validated.message };

    const receipt = receipts.get(key);
    if (receipt?.result && receipt.expiresAt > Date.now()) {
      return { ...receipt.result, alreadyCreated: true };
    }

    if (proposal.type === "suggestion.create") {
      const s = proposal.suggestion;
      const label = s.title || s.proposed_idea.slice(0, 80);
      let draftId = receipt?.draftId ?? input.draftSuggestionId;
      if (!draftId) {
        const { data, error } = await callActionRpc<string>(
          supabase,
          "create_suggestion_draft",
          {
            target_programme_version_id: s.programme_version_id,
            target_category_id: s.category_id,
            target_title: label,
            target_problem_or_opportunity: s.problem_or_opportunity,
            target_proposed_idea: s.proposed_idea,
            ...(s.expected_benefit_summary
              ? { target_expected_benefit_summary: s.expected_benefit_summary }
              : {}),
          },
        );
        if (error || !data || !uuid.safeParse(data).success) {
          return {
            ok: false,
            message: suggestionError(
              error,
              "The suggestion could not be saved.",
            ),
          };
        }
        draftId = data;
        remember(key, { expiresAt, draftId });
      }

      try {
        const { error } = await callActionRpc(supabase, "submit_suggestion", {
          target_suggestion_id: draftId,
        });
        if (error) throw error;
      } catch (error) {
        remember(key, { expiresAt, draftId });
        const signature = digest(binding, expiresAt, draftId);
        return {
          ok: false,
          message: suggestionError(
            error,
            "The suggestion draft was saved but could not be submitted. Retry to submit the same draft.",
          ),
          draftSuggestionId: draftId,
          ...(signature
            ? { draftRetryToken: `${expiresAt}.${signature}` }
            : {}),
        };
      }
      const workspaceRecordLinkToken = issueWorkspaceRecordLinkToken(binding, {
        kind: "suggestion",
        id: draftId,
      });
      const result: Created = {
        ok: true,
        recordType: "suggestion",
        ...(workspaceRecordLinkToken ? { workspaceRecordLinkToken } : {}),
        id: draftId,
        label,
        href: `/platform/suggestions/${draftId}`,
      };
      remember(key, { expiresAt, result });
      refreshRecord("suggestions", draftId);
      return result;
    }

    const a = proposal.action;
    const { data: actionId, error } = await callActionRpc<string>(
      supabase,
      "create_action",
      {
        ...(binding.siteUnitId ? { target_unit_id: binding.siteUnitId } : {}),
        target_title: a.title,
        ...(a.description ? { target_description: a.description } : {}),
        target_priority: a.priority,
        ...(a.due_date ? { target_due_at: `${a.due_date}T00:00:00.000Z` } : {}),
        target_idempotency_key: `leanai-${input.proposalKey}`,
      },
    );
    if (error || !actionId || !uuid.safeParse(actionId).success) {
      return { ok: false, message: mapActionMutationError(error) };
    }

    let warning: string | undefined;
    if (a.assignee_membership_id) {
      try {
        const { error: assignError } = await callActionRpc(
          supabase,
          "set_action_assignee",
          {
            target_action_id: actionId,
            target_membership_id: a.assignee_membership_id,
          },
        );
        if (assignError) throw assignError;
      } catch (assignError) {
        warning = `Assignee could not be applied: ${mapActionMutationError(assignError)} The action was created; open it to finish setup.`;
      }
    }
    const workspaceRecordLinkToken = issueWorkspaceRecordLinkToken(binding, {
      kind: "action",
      id: actionId,
    });
    const result: Created = {
      ok: true,
      recordType: "action",
      ...(workspaceRecordLinkToken ? { workspaceRecordLinkToken } : {}),
      id: actionId,
      label: a.title,
      href: `/platform/actions/${actionId}`,
      ...(warning ? { warning } : {}),
    };
    remember(key, { expiresAt, result });
    refreshRecord("actions", actionId);
    return result;
  } catch {
    return {
      ok: false,
      message:
        "LeanAI could not save this proposal. Check the records before retrying.",
    };
  } finally {
    inFlight.delete(key);
  }
}
