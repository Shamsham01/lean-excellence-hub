import {
  prepareWorkspaceTrainingParticipant,
  checkTrainingRemovalAccess,
  trainingParticipantRoute,
  trainingProjectPrompt,
  trainingParticipantCorrection,
  trainingParticipantFollowup,
  trainingParticipantWithdrawal,
} from "./training-session-participant-plan";
import {
  prepareWorkspaceCiProjectMeasurement,
  ciProjectMeasurementRoutingIntent,
  ciProjectMeasurementCorrection,
  ciProjectMeasurementFollowup,
  ciProjectMeasurementWithdrawalRequest,
} from "./ci-project-measurement-plan";
import {
  prepareWorkspaceCiProjectMetric,
  ciProjectMetricRoutingIntent,
  ciProjectMetricCorrection,
  ciProjectMetricOutOfScope,
  ciProjectMetricWithdrawalRequest,
} from "./ci-project-metric-plan";
import {
  prepareWorkspaceCiProjectCharter,
  ciProjectCharterRoutingIntent,
  ciProjectCharterCorrection,
} from "./ci-project-charter-plan";
import {
  prepareWorkspaceBenefitLifecycle,
  benefitLifecycleIntent,
  benefitLifecycleRoutingIntent,
  benefitLifecycleCorrection,
  benefitLifecycleTargetSelection,
  benefitLifecycleSelectedAction,
  benefitLifecycleWithdrawn,
  benefitLifecycleWithdrawalForContext,
  benefitLifecycleOutOfScope,
  benefitLifecycleReferencesProject,
  benefitLifecycleCourtesyCancellation,
  benefitLifecycleNamedAction,
} from "./benefit-lifecycle-plan";
import { workspaceTextLimit } from "@/modules/leanai-context/assistant/project-completion-text";
import {
  prepareWorkspaceCiProjectLifecycle,
  ciProjectLifecycleIntent,
  ciProjectLifecycleRoutingIntent,
  ciProjectLifecycleCorrection,
  ciProjectLifecycleOutOfScope,
  ciProjectLifecycleWithdrawalForContext,
  ciProjectLifecycleSelectedAction,
  ciProjectLifecycleWithdrawn,
  ciProjectLifecycleHasOutcome,
  ciProjectLifecycleStandaloneWithdrawal,
  ciProjectLifecycleOtherModule,
  ciProjectLifecyclePendingReadTarget,
} from "./ci-project-lifecycle-plan";
import { isWithdrawn } from "./withdrawal";
import { stripLifecycleRequestOpening } from "./strict-name-match";
import {
  prepareWorkspaceCiProjectBenefit,
  ciProjectWriteIntent,
  ciProjectWithdrawalRequest,
} from "./ci-project-benefit-plan";
import {
  ciProjectBenefitReadIntent,
  readWorkspaceCiProjectBenefit,
} from "./ci-project-benefit-read";
import {
  prepareWorkspaceLeanMaturity,
  readWorkspaceLeanMaturity,
  maturityWithdrawal,
  currentMaturityCard,
  userAnswerTexts,
  rememberMaturityCard,
  maturityIntent,
  maturityModuleRoute,
  otherMaturityModule,
  maturityRequest,
  modulePrompt,
  cancelMessage,
  checkMaturityAccess,
} from "./lean-maturity-plan";
import { workspaceSetupCiMethodologyOptions } from "@/modules/leanai-context/workspace/ci-methodology-starters";
import { prepareWorkspaceDraftProposal } from "./record-draft-proposal";
import {
  isWorkspaceHypothesisTestProposal,
  isWorkspaceCauseCountermeasureDecisionProposal,
  isWorkspaceCaseSustainClosureProposal,
  isWorkspaceFiveSAuditProposal,
  isWorkspaceLeanMaturityProposal,
  isWorkspaceCiProjectBenefitProposal,
  isWorkspaceProjectLifecycleProposal,
  isWorkspaceBenefitLifecycleProposal,
  isWorkspaceProjectCharterProposal,
  emptyProjectCharterProposal,
  isWorkspaceProjectMeasurementProposal,
  isWorkspaceTrainingParticipantProposal,
  emptyTrainingParticipantProposal,
  emptyProjectMeasurementProposal,
  isWorkspaceProjectMetricProposal,
  emptyProjectMetricProposal,
  emptyBenefitLifecycleProposal,
  emptyProjectLifecycleProposal,
  emptyMaturityProposal,
  emptyCiProjectBenefitProposal,
  isWorkspaceGembaWalkProposal,
  isWorkspaceDraftProposal,
  WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS,
  WORKSPACE_GEMBA_WALK_QUESTION_FIELDS,
  WORKSPACE_HYPOTHESIS_TEST_QUESTION_FIELDS,
  WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS,
  WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS,
} from "@/platform/ai/workspace-interactive";
import { leanAiCostCapDenial } from "@/modules/billing/leanai-cost-cap-denial";
import "server-only";

import { createHash, randomUUID } from "node:crypto";

import {
  LEANAI_ASSISTANT_HISTORY_WINDOW,
  LEANAI_ASSISTANT_INTERVENTION_KEY,
  LEANAI_ASSISTANT_MAX_MESSAGE_CHARS,
  LEANAI_ASSISTANT_MAX_TURNS,
  LEANAI_ASSISTANT_MODULE_KEY,
  LEANAI_PAGE_CONTEXT_CONTRACT_VERSION,
  LEANAI_TERMINAL_ATTEMPT_MESSAGE,
} from "@/modules/leanai-context/assistant/constants";
import { failClosedConversationStartedAt } from "@/modules/leanai-context/assistant/conversation-boundary";
import { messagesFromSessionDetail } from "@/modules/leanai-context/assistant/conversation-history";
import { loadLeanAiAssistantView } from "@/modules/leanai-context/assistant/load";
import { coachPageContextFromView } from "@/modules/leanai-context/assistant/page-context";
import { parseAssistantRoute } from "@/modules/leanai-context/assistant/route-map";
import type {
  LeanAiAssistantChatMessage,
  LeanAiAssistantView,
} from "@/modules/leanai-context/assistant/types";
import {
  assembleCoachExplainContext,
  COACH_ASSISTANT_CONTEXT_CONTRACT_VERSION,
  WORKSPACE_ASSISTANT_CONTEXT_CONTRACT_VERSION,
  type WorkspaceOptionAnswer,
} from "@/modules/leanai-context/coach/context-assembly";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import {
  assessCoachAiEligibility,
  mapCoachRpcError,
  type CoachAiDenialReason,
} from "@/modules/leanai-context/coach/eligibility";
import { readTrustedCoachConversation } from "@/modules/leanai-context/coach/session-validation";
import { loadLeanAiInterventionPermissions } from "@/modules/leanai-context/interventions/load";
import type { LeanAiInterventionCandidate } from "@/modules/leanai-context/interventions/types";
import { selectWorkspaceProductKnowledge } from "@/modules/leanai-context/product-knowledge/workspace-selector";
import {
  groundWorkspaceQuestionCard,
  workspaceMaturityAssessmentOptionMap,
  workspaceShopfloorOptionMap,
  workspaceDraftOptionMap,
  workspaceSetupAreaOptions,
  workspaceSetupInviteOptions,
  workspaceSetupSkillsPackOptions,
  validateWorkspaceRecordProposal,
} from "@/modules/leanai-context/workspace/form-grounding";
import type { WorkspaceAttachment } from "@/modules/leanai-context/workspace/attachments";
import type { WorkspaceFormOptions } from "@/modules/leanai-context/workspace/form-options";
import { loadWorkspaceSetupAreas } from "@/modules/leanai-context/workspace/setup-areas";
import { loadWorkspaceInviteAccess } from "@/modules/leanai-context/workspace/setup-invite-access";
import {
  loadLeanAiWorkspaceKnowledge,
  WORKSPACE_KNOWLEDGE_CAP,
} from "@/modules/leanai-context/workspace/knowledge-snapshot";
import { distinctWorkspacePermissionNote } from "@/modules/leanai-context/workspace/permission-note";
import {
  loadWorkspaceReplyRoutes,
  polishWorkspaceReplyLink,
} from "@/modules/leanai-context/workspace/workspace-reply-links";
import { loadLeanAiContextualSnapshot } from "@/modules/leanai-context/queries";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { COMMON_UNIT_TYPES } from "@/modules/organisation/unit-types";
import { runCoachAiTurn } from "@/platform/ai/coach-orchestrator";
import { isWorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { CoachEnvelope } from "@/platform/ai/types";
import { createServerSupabaseClient } from "@/platform/supabase/server";

import {
  applyValidatedWorkspaceProposal,
  prepareWorkspaceUnitProposal,
  signWorkspaceApproval,
} from "./apply-proposal";
import {
  parseWorkspaceQuestionCard,
  WORKSPACE_ACTION_UPDATE_STATUSES,
  WORKSPACE_ACTION_PRIORITIES,
} from "@/platform/ai/workspace-interactive";
import { actionStatusLabel, actionPriorityLabel } from "@/lib/actions/status";
import { prepareWorkspaceRecognitionAward } from "./recognition-award-plan";
import { prepareWorkspaceGembaWalk } from "./gemba-walk-plan";
import { prepareWorkspaceFiveSAudit } from "./five-s-audit-plan";
import { prepareWorkspaceCaseSustainClosure } from "./case-sustain-closure-plan";
import { prepareWorkspaceCauseCountermeasureDecision } from "./cause-countermeasure-decision-plan";
import { prepareWorkspaceHypothesisTest } from "./hypothesis-test-plan";
import { prepareWorkspaceHypothesis } from "./hypothesis-plan";
import { prepareWorkspaceCaseActivation } from "./case-activation-plan";
import { prepareWorkspaceStageMove } from "./stage-move-plan";
import { prepareWorkspaceProblemSolvingAction } from "./problem-solving-action-plan";
import { prepareWorkspaceCountermeasure } from "./countermeasure-plan";
import { prepareWorkspaceCurrentConditionItem } from "./current-condition-item-plan";
import { prepareWorkspaceContainment } from "./containment-plan";
import { prepareWorkspaceStandaloneBenefit } from "./standalone-benefit-plan";
import { prepareWorkspaceProjectAction } from "./project-action-plan";
import { prepareWorkspaceProjectBenefit } from "./project-benefit-plan";
import { prepareWorkspaceSuggestionAction } from "./suggestion-action-plan";
import { prepareWorkspaceSuggestionProject } from "./suggestion-project-plan";
import { prepareWorkspaceSuggestionImplement } from "./suggestion-implement-plan";
import { prepareWorkspaceSuggestionReview } from "./suggestion-review-plan";
import { prepareWorkspaceScheduleUpdate } from "./schedule-update-plan";
import { prepareWorkspaceScheduleCreate } from "./schedule-create-plan";
import { prepareWorkspaceActionUpdate } from "./action-update-plan";
import { prepareWorkspaceUnitUpdate } from "./unit-update-plan";
import {
  loadShopfloorStartOptions,
  shopfloorFields,
  type ShopfloorStartOptions,
  type ShopfloorKind,
} from "@/modules/leanai-context/workspace/shopfloor-start-options";
import {
  loadMaturityAssessmentOptions,
  type MaturityAssessmentOptions,
} from "@/modules/leanai-context/workspace/maturity-assessment-options";
import { prepareWorkspaceSetupProposal } from "./setup-proposal";

/** The active site is server-owned (cookie), never supplied by the browser. */
async function loadActiveAssistantSiteUnitId(): Promise<string | null> {
  const site = await loadActiveSiteContext();
  return site.context.mode === "site" ? site.context.activeSiteId : null;
}

export type AssistantViewResult =
  { ok: true; view: LeanAiAssistantView } | { ok: false; error: string };

export async function loadLeanAiAssistantViewAction(input: {
  pathname: string;
  search?: string;
}): Promise<AssistantViewResult> {
  try {
    if (
      typeof input.pathname !== "string" ||
      !input.pathname.startsWith("/platform") ||
      input.pathname.length > 200
    ) {
      return { ok: false, error: "That workspace page is not available." };
    }
    const view = await loadLeanAiAssistantView(
      input.search
        ? { pathname: input.pathname, search: input.search }
        : { pathname: input.pathname },
    );
    if (!view) {
      return { ok: false, error: "LeanAI could not load this page context." };
    }
    return { ok: true, view };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "LeanAI could not load this page context.",
    };
  }
}

export type AssistantConversationResult =
  | {
      ok: true;
      sessionId: string | null;
      messages: LeanAiAssistantChatMessage[];
    }
  | { ok: false; error: string };

function trustedAssistantConversation(
  detail: unknown,
  sessionId: string,
  conversationStartedAt: string | null,
  siteUnitId: string | null,
) {
  return readTrustedCoachConversation(
    detail,
    conversationStartedAt
      ? {
          sessionId,
          moduleKey: LEANAI_ASSISTANT_MODULE_KEY,
          interventionKey: LEANAI_ASSISTANT_INTERVENTION_KEY,
          conversationStartedAt,
          siteUnitId,
        }
      : {
          sessionId,
          moduleKey: LEANAI_ASSISTANT_MODULE_KEY,
          interventionKey: LEANAI_ASSISTANT_INTERVENTION_KEY,
          siteUnitId,
        },
  );
}

async function resolveWorkspaceAssistantSession(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  sessionId: string | null | undefined,
  siteUnitId: string | null,
): Promise<
  | { ok: true; sessionId: string; detail: unknown }
  | {
      ok: false;
      reason: CoachAiDenialReason;
      message: string;
      siteMismatch?: true;
    }
> {
  const { data: resolvedId, error: sessionError } = await supabase.rpc(
    "create_ai_coach_session",
    {
      target_module_key: LEANAI_ASSISTANT_MODULE_KEY,
      target_intervention_key: LEANAI_ASSISTANT_INTERVENTION_KEY,
      ...(siteUnitId ? { target_site_unit_id: siteUnitId } : {}),
      target_title: "LeanAI workspace assistant",
      target_context_contract_version: LEANAI_PAGE_CONTEXT_CONTRACT_VERSION,
    },
  );
  if (sessionError || !resolvedId) {
    return {
      ok: false,
      reason: mapCoachRpcError(sessionError?.message ?? ""),
      message:
        sessionError?.message ?? "LeanAI could not start this conversation.",
    };
  }
  const canonicalId = String(resolvedId);
  if (sessionId && sessionId !== canonicalId) {
    return {
      ok: false,
      reason: "permission_denied",
      message:
        "This LeanAI conversation belongs to a different organisation or site. Start again from the current site.",
      siteMismatch: true,
    };
  }
  const { data: detail, error: detailError } = await supabase.rpc(
    "get_ai_session_detail",
    { target_ai_session_id: resolvedId },
  );
  if (detailError) {
    return {
      ok: false,
      reason: mapCoachRpcError(detailError.message),
      message: detailError.message,
    };
  }
  const trusted = trustedAssistantConversation(
    detail,
    canonicalId,
    null,
    siteUnitId,
  );
  if (!trusted) {
    return {
      ok: false,
      reason: "permission_denied",
      message: "The LeanAI conversation could not be verified.",
      ...(sessionSiteDiffers(detail, siteUnitId) ? { siteMismatch: true } : {}),
    };
  }
  return { ok: true, sessionId: canonicalId, detail };
}

export async function loadLeanAiAssistantConversationAction(input: {
  sessionId?: string | null;
  conversationStartedAt?: string;
}): Promise<AssistantConversationResult> {
  if (!input.sessionId) {
    return { ok: true, sessionId: null, messages: [] };
  }
  try {
    const conversationStartedAt = failClosedConversationStartedAt(
      input.conversationStartedAt,
    );
    const siteUnitId = await loadActiveAssistantSiteUnitId();
    const supabase = await createServerSupabaseClient();
    const { data: detail, error: detailError } = await supabase.rpc(
      "get_ai_session_detail",
      { target_ai_session_id: input.sessionId },
    );
    if (detailError) {
      return { ok: false, error: detailError.message };
    }
    const trusted = trustedAssistantConversation(
      detail,
      input.sessionId,
      conversationStartedAt,
      siteUnitId,
    );
    if (!trusted) {
      return {
        ok: false,
        error:
          "This LeanAI conversation is no longer available in the current organisation.",
      };
    }
    return {
      ok: true,
      sessionId: input.sessionId,
      messages: messagesFromSessionDetail(detail, conversationStartedAt),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "LeanAI could not load the conversation.",
    };
  }
}

function sessionSiteDiffers(
  detail: unknown,
  siteUnitId: string | null,
): boolean {
  if (!detail || typeof detail !== "object" || !("session" in detail))
    return false;
  const session = detail.session;
  if (!session || typeof session !== "object") return false;
  const actual =
    "site_unit_id" in session && typeof session.site_unit_id === "string"
      ? session.site_unit_id
      : null;
  return actual !== siteUnitId;
}

function sessionBelongsToMember(
  detail: unknown,
  membershipId: string,
): boolean {
  if (!detail || typeof detail !== "object" || !("session" in detail))
    return false;
  const { session } = detail;
  return (
    !!session &&
    typeof session === "object" &&
    "created_by_membership_id" in session &&
    session.created_by_membership_id === membershipId
  );
}

function workspaceScopeChanged() {
  return {
    ok: false,
    reason: "scope_changed",
    scopeChanged: true,
    message:
      "Your site selection changed. Refreshing LeanAI for the current site…",
  } as const;
}

/** Used only to validate the workspace after tab visibility or BFCache restore. */
export async function getLeanAiWorkspaceScopeAction() {
  try {
    const [view, site] = await Promise.all([
      loadLeanAiAssistantView({ pathname: "/platform/leanai" }),
      loadActiveSiteContext(),
    ]);
    if (!view?.conversationAvailable || view.site.mode !== site.context.mode)
      return null;
    return {
      organisationId: view.organisationId,
      membershipId: view.membershipId,
      siteUnitId:
        site.context.mode === "site" ? site.context.activeSiteId : null,
      siteMode: site.context.mode,
    };
  } catch {
    return null;
  }
}

export type WorkspaceExpectedScope = {
  organisationId: string;
  membershipId: string;
  siteUnitId: string | null;
  siteMode?: string;
};

export type WorkspaceRecordApproval = {
  token: string;
  turnId: string;
  proposalKey: string;
  preview: {
    title: string;
    target: string;
    changes: Array<{ label: string; value: string }>;
    note?: string;
  };
};

function workspaceOptionAnswers(
  input: unknown,
  formOptions: WorkspaceFormOptions | undefined,
  setupAreas: string[] = [],
  inviteOptions: Array<{ value: string; label: string }> = [],
  maturityOptions?: MaturityAssessmentOptions,
  shopfloorOptions?: ShopfloorStartOptions,
  shopfloorKind?: ShopfloorKind,
  actionUpdateInChat = false,
): WorkspaceOptionAnswer[] {
  if (!Array.isArray(input)) return [];
  const suggestions = formOptions?.suggestions;
  const actions = formOptions?.actions;
  const optionMap: Record<string, Array<{ id: string; name: string }>> = {
    ...workspaceDraftOptionMap(formOptions),
    action_status: WORKSPACE_ACTION_UPDATE_STATUSES.map((id) => ({
      id,
      name: actionStatusLabel(id),
    })),
    ...workspaceMaturityAssessmentOptionMap(maturityOptions),
    ...workspaceShopfloorOptionMap(shopfloorOptions, shopfloorKind),
    programme_version_id:
      suggestions && !("unavailable" in suggestions) && suggestions.canSubmit
        ? suggestions.programmes
        : [],
    category_id:
      suggestions && !("unavailable" in suggestions) && suggestions.canSubmit
        ? suggestions.categories
        : [],
    assignee_membership_id:
      actions && !("unavailable" in actions)
        ? actions.assignees.map((entry) => ({
            id: entry.membershipId,
            name: entry.displayName,
          }))
        : [],
    priority:
      actions && !("unavailable" in actions)
        ? actions.priorities.map((priority) => ({
            id: priority,
            name: priority,
          }))
        : actionUpdateInChat
          ? WORKSPACE_ACTION_PRIORITIES.map((id) => ({
              id,
              name: actionPriorityLabel(id),
            }))
          : [],
  };
  optionMap.unit_type = COMMON_UNIT_TYPES.map(({ value, label }) => ({
    id: value,
    name: label,
  }));
  optionMap.setup_areas = workspaceSetupAreaOptions(setupAreas);
  optionMap.setup_invite_access = workspaceSetupInviteOptions(inviteOptions);
  optionMap.setup_skills_pack = workspaceSetupSkillsPackOptions();
  optionMap.setup_ci_methodology = workspaceSetupCiMethodologyOptions();
  const result: WorkspaceOptionAnswer[] = [];
  for (const item of input.slice(0, 3)) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.fieldKey !== "string" ||
      typeof item.value !== "string" ||
      !Object.hasOwn(optionMap, item.fieldKey) ||
      result.some((answer) => answer.fieldKey === item.fieldKey)
    )
      continue;
    const option = optionMap[item.fieldKey]?.find(
      ({ id }) => id === item.value,
    );
    if (option)
      result.push({
        fieldKey: item.fieldKey,
        value: option.id,
        label: option.name,
      });
  }
  return result;
}

// Stable for repeated delivery of the same server turn, not client-chosen.
function workspaceProposalKey(turnId: string) {
  const hash = createHash("sha256")
    .update("leanai-workspace-approval:" + turnId)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export type AssistantChatResult =
  | {
      ok: true;
      sessionId: string;
      envelope: CoachEnvelope;
      modelClass: "economy" | "standard";
      usedWebSearch?: boolean;
      recordApproval?: WorkspaceRecordApproval;
      externalSources: Array<{ title: string; url: string }>;
    }
  | {
      ok: false;
      reason: CoachAiDenialReason;
      message: string;
    }
  | ReturnType<typeof workspaceScopeChanged>;

function syntheticWorkspaceRecommendation(
  view: LeanAiAssistantView,
): LeanAiInterventionCandidate {
  return (
    view.recommendation ?? {
      key: LEANAI_ASSISTANT_INTERVENTION_KEY,
      moduleKey: view.page.module,
      readinessKey: "organisation",
      status: "ready",
      priority: 0,
      title: view.page.pageTitle,
      body: view.summary,
      explain: view.summary,
      primaryCtaLabel: "Continue",
      targetRoute: view.page.route.split("?")[0] || "/platform",
      snoozeMinutes: 1440,
      organisationId: view.organisationId,
    }
  );
}

export type AssistantChatInput = {
  pathname: string;
  search?: string;
  message: string;
  sessionId?: string | null;
  idempotencyKey?: string;
  conversationStartedAt?: string;
  webSearchRequested?: boolean;
  expectedWorkspaceScope?: WorkspaceExpectedScope;
  workspaceAnswers?: unknown;
  workspaceRecordLinkTokens?: unknown;
};

// Direct status reads do not create an AI turn. Bind the pending read card
// to the same organisation, member, site, conversation and last trusted turn.
const pendingProjectWrites = new Map<
  string,
  {
    operation:
      | "assign_team_member"
      | "complete_phase"
      | "submit_charter"
      | "approve"
      | "start"
      | "return_to_draft"
      | "hold"
      | "resume"
      | "complete"
      | "cancel";
    awaitingOutcome?: boolean;
    teamTexts?: string[];
    teamPrompt?: string;
    until: number;
  }
>();
const pendingBenefitWrites = new Map<
  string,
  {
    operation: NonNullable<ReturnType<typeof benefitLifecycleIntent>>;
    until: number;
  }
>();
type TrainingOperation =
  "add_session_participant" | "remove_session_participant";
const pendingTrainingWrites = new Map<
  string,
  {
    operation: TrainingOperation;
    awaiting: string | null;
    until: number;
    approvalTurnId?: string;
    selectedTexts?: string[];
  }
>();
const pendingTrainingProjects = new Map<
  string,
  {
    request: string;
    projectRequest: string | null;
    operation: TrainingOperation;
    until: number;
  }
>();
const pendingMeasurementWrites = new Map<
  string,
  {
    awaiting: string | null;
    approvalPending?: boolean;
    approvalTurnId?: string;
    until: number;
  }
>();
const pendingMetricWrites = new Map<
  string,
  { awaiting: string | null; until: number }
>();
const pendingCharterWrites = new Map<
  string,
  { awaiting: string | null; until: number }
>();
const pendingProjectReads = new Map<
  string,
  { request: string; prompt: string; until: number }
>();

export async function sendLeanAiAssistantMessage(
  input: AssistantChatInput,
  attachments: readonly WorkspaceAttachment[] = [],
): Promise<AssistantChatResult> {
  const hasAttachments = attachments.length > 0;
  if (hasAttachments && input.pathname !== "/platform/leanai") {
    return {
      ok: false,
      reason: "permission_denied",
      message: "Attachments are only available in the LeanAI workspace.",
    };
  }
  const message =
    input.message.trim() ||
    (hasAttachments ? "Please review the attached files." : "");
  if (!message) {
    return {
      ok: false,
      reason: "provider_error",
      message: "Ask LeanAI a question first.",
    };
  }
  if (
    message.length >
    (input.pathname === "/platform/leanai" && !hasAttachments
      ? workspaceTextLimit(message, !!input.sessionId)
      : LEANAI_ASSISTANT_MAX_MESSAGE_CHARS)
  ) {
    return {
      ok: false,
      reason: "provider_error",
      message: "Please ask a shorter question.",
    };
  }
  if (
    typeof input.pathname !== "string" ||
    !input.pathname.startsWith("/platform")
  ) {
    return {
      ok: false,
      reason: "permission_denied",
      message: "LeanAI can only help inside the workspace.",
    };
  }

  try {
    const supabase = await createServerSupabaseClient();
    const eligibility = await assessCoachAiEligibility(supabase);
    if (!eligibility.ok) {
      return {
        ok: false,
        reason: eligibility.reason,
        message: eligibility.message,
      };
    }

    const view = await loadLeanAiAssistantView(
      input.search
        ? { pathname: input.pathname, search: input.search }
        : { pathname: input.pathname },
    );
    if (!view) {
      return {
        ok: false,
        reason: "provider_error",
        message: "LeanAI could not load the current page context.",
      };
    }
    if (!view.conversationAvailable) {
      return {
        ok: false,
        reason: view.applicationAiAvailable
          ? "permission_denied"
          : "application_unavailable",
        message:
          view.conversationUnavailableReason ??
          "LeanAI conversation is not enabled.",
      };
    }

    const dedicatedWorkspace =
      input.pathname === "/platform/leanai" &&
      view.page.route.split("?")[0] === "/platform/leanai";
    if (hasAttachments && !dedicatedWorkspace) {
      return {
        ok: false,
        reason: "permission_denied",
        message: "Attachments are only available in the LeanAI workspace.",
      };
    }
    const expectedScope = input.expectedWorkspaceScope;
    const [snapshot, permissions, site] = await Promise.all([
      loadLeanAiContextualSnapshot(),
      loadLeanAiInterventionPermissions(),
      loadActiveSiteContext(),
    ]);
    if (snapshot.journey.organisationId !== view.organisationId) {
      if (dedicatedWorkspace) return workspaceScopeChanged();
      return {
        ok: false,
        reason: "permission_denied",
        message: "The workspace organisation changed. Reload LeanAI.",
      };
    }
    const siteUnitId =
      site.context.mode === "site" ? site.context.activeSiteId : null;
    if (view.site.mode === "site" && !siteUnitId) {
      if (dedicatedWorkspace) return workspaceScopeChanged();
      return {
        ok: false,
        reason: "permission_denied",
        message: "The active site changed. Reload LeanAI.",
      };
    }
    if (dedicatedWorkspace && view.site.mode !== site.context.mode)
      return workspaceScopeChanged();
    if (
      expectedScope &&
      (!dedicatedWorkspace ||
        expectedScope.organisationId !== view.organisationId ||
        expectedScope.membershipId !== view.membershipId ||
        expectedScope.membershipId !== snapshot.journey.membershipId ||
        expectedScope.siteUnitId !== siteUnitId ||
        (expectedScope.siteMode !== undefined &&
          expectedScope.siteMode !== site.context.mode))
    ) {
      if (dedicatedWorkspace) return workspaceScopeChanged();
      return {
        ok: false,
        reason: "permission_denied",
        message: "The LeanAI workspace context changed. Reload LeanAI.",
      };
    }

    const resolved = await resolveWorkspaceAssistantSession(
      supabase,
      input.sessionId,
      siteUnitId,
    );
    if (!resolved.ok) {
      if (dedicatedWorkspace && resolved.siteMismatch)
        return workspaceScopeChanged();
      return {
        ok: false,
        reason: resolved.reason,
        message: resolved.message,
      };
    }

    if (
      dedicatedWorkspace &&
      !sessionBelongsToMember(resolved.detail, view.membershipId)
    ) {
      return workspaceScopeChanged();
    }

    const conversationStartedAt = failClosedConversationStartedAt(
      input.conversationStartedAt,
    );
    const trustedHistory = trustedAssistantConversation(
      resolved.detail,
      resolved.sessionId,
      conversationStartedAt,
      siteUnitId,
    );
    if (!trustedHistory) {
      if (dedicatedWorkspace && sessionSiteDiffers(resolved.detail, siteUnitId))
        return workspaceScopeChanged();
      return {
        ok: false,
        reason: "permission_denied",
        message: "The LeanAI conversation could not be verified.",
      };
    }
    if (trustedHistory.priorTurnCount >= LEANAI_ASSISTANT_MAX_TURNS) {
      return {
        ok: false,
        reason: "usage_limit",
        message:
          "This LeanAI conversation has reached its turn limit. Start a new conversation to keep using setup guidance, or continue manually.",
      };
    }

    const trial = await loadCurrentOrganisationTrial();
    const maturityContext = {
      supabase,
      site: site.context,
      organisationId: view.organisationId,
      membershipId: view.membershipId,
    };
    const history = trustedHistory.conversationHistory
      .filter((m) => m.role === "user")
      .map((m) => m.content);
    const lastTurn =
      (resolved.detail as { messages?: { id: string }[] }).messages?.at(-1)
        ?.id ?? "";
    const maturityText = (v: string) => maturityModuleRoute(v) === "maturity";
    const projectTurnKey = (turn: string) =>
      JSON.stringify([
        view.organisationId,
        view.membershipId,
        resolved.sessionId,
        siteUnitId,
        conversationStartedAt,
        turn,
      ]);
    const projectReadKey = projectTurnKey(lastTurn);
    const direct = (message: string, href?: string) => ({
      ok: true as const,
      sessionId: resolved.sessionId,
      modelClass: "economy" as const,
      externalSources: [],
      usedWebSearch: false,
      envelope: {
        message,
        permission_note: null,
        follow_up_prompts: [],
        suggested_next_step: href
          ? {
              label: href.includes("/results/")
                ? "Open official result"
                : "Open Maturity assessment",
              route: href,
            }
          : null,
      },
    });
    for (const [key, value] of pendingProjectWrites) {
      if (value.until < Date.now()) pendingProjectWrites.delete(key);
    }
    for (const [key, value] of pendingCharterWrites)
      if (value.until < Date.now()) pendingCharterWrites.delete(key);
    for (const [key, value] of pendingMetricWrites)
      if (value.until < Date.now()) pendingMetricWrites.delete(key);
    for (const [key, value] of pendingMeasurementWrites)
      if (value.until < Date.now()) pendingMeasurementWrites.delete(key);
    for (const [key, value] of pendingTrainingWrites)
      if (value.until < Date.now()) pendingTrainingWrites.delete(key);
    const pendingTraining = pendingTrainingWrites.get(projectReadKey);
    pendingTrainingWrites.delete(projectReadKey);
    for (const [key, value] of pendingTrainingProjects)
      if (value.until < Date.now()) pendingTrainingProjects.delete(key);
    const pendingCollision = pendingTrainingProjects.get(projectReadKey);
    pendingTrainingProjects.delete(projectReadKey);
    const choice =
      pendingCollision && dedicatedWorkspace && !hasAttachments
        ? userAnswerTexts(message)
            .map((v) => v.trim().toLowerCase())
            .filter((v) => v === "ci project" || v === "training session")
        : [];
    const selected = choice.length === 1 ? choice[0] : null;
    const route =
      dedicatedWorkspace && !hasAttachments
        ? await trainingParticipantRoute(
            maturityContext,
            selected && pendingCollision ? pendingCollision.request : message,
          )
        : { kind: "none" as const };
    const questionCard = () => {
      const response = direct(trainingProjectPrompt);
      return {
        ...response,
        envelope: {
          ...response.envelope,
          question_card: {
            questions: [
              {
                id: "training_project_module",
                field_key: "training_participant_module" as const,
                prompt: trainingProjectPrompt,
                options: ["CI Project", "Training session"].map((value) => ({
                  label: value,
                  value,
                })),
                allow_custom: false,
              },
            ],
          },
        },
      };
    };
    if (route.kind === "ambiguous" && !selected) {
      if (route.operation === "remove_session_participant") {
        const access = await checkTrainingRemovalAccess(maturityContext);
        if (!access.ok) return direct(access.message);
      }
      // The new request supersedes an older guided write. This card itself
      // is deterministic and has no persisted AI turn or approval.
      pendingProjectWrites.delete(projectReadKey);
      pendingBenefitWrites.delete(projectReadKey);
      pendingMetricWrites.delete(projectReadKey);
      pendingMeasurementWrites.delete(projectReadKey);
      pendingCharterWrites.delete(projectReadKey);
      pendingProjectReads.delete(projectReadKey);

      pendingTrainingProjects.set(projectReadKey, {
        request: message,
        projectRequest: route.projectRequest,
        operation: route.operation ?? "add_session_participant",
        until: Date.now() + 30 * 60 * 1000,
      });
      return questionCard();
    }
    if (
      pendingCollision &&
      !selected &&
      /^My answers:/i.test(message) &&
      message.includes(trainingProjectPrompt) &&
      !trainingParticipantWithdrawal(message)
    ) {
      if (pendingCollision.operation === "remove_session_participant") {
        const access = await checkTrainingRemovalAccess(maturityContext);
        if (!access.ok) return direct(access.message);
      }
      pendingTrainingProjects.set(projectReadKey, pendingCollision);
      return questionCard();
    }
    if (pendingCollision && !selected && trainingParticipantWithdrawal(message))
      return direct("OK, I won't make that change.");
    if (selected === "ci project" && pendingCollision?.projectRequest === null)
      return direct("Use the CI Project page to manage its team.");
    const selectedTrainingTexts =
      selected === "training session" && pendingCollision
        ? [pendingCollision.request]
        : pendingTraining?.selectedTexts
          ? [...pendingTraining.selectedTexts, input.message || message]
          : undefined;
    const selectedProjectRequest =
      selected === "ci project" && pendingCollision
        ? pendingCollision.projectRequest
        : undefined;
    const requestedTrainingWrite =
      dedicatedWorkspace &&
      !hasAttachments &&
      selected !== "ci project" &&
      (selected === "training session" || route.kind !== "project") &&
      (selected === "training session" ||
        route.kind === "training" ||
        (!!pendingTraining &&
          ((!!pendingTraining.awaiting &&
            trainingParticipantFollowup(message)) ||
            trainingParticipantCorrection(message) ||
            trainingParticipantWithdrawal(message) ||
            /^My answers:/i.test(message))));
    const trainingOperation: TrainingOperation =
      selected === "training session" && pendingCollision
        ? pendingCollision.operation
        : route.kind === "training"
          ? (route.operation ?? "add_session_participant")
          : (pendingTraining?.operation ?? "add_session_participant");
    const pendingMeasurement = pendingMeasurementWrites.get(projectReadKey);
    pendingMeasurementWrites.delete(projectReadKey);
    const pendingMetric = pendingMetricWrites.get(projectReadKey);
    pendingMetricWrites.delete(projectReadKey);
    const pendingCharter = pendingCharterWrites.get(projectReadKey);
    const pendingValueAnswer =
      dedicatedWorkspace &&
      !hasAttachments &&
      (pendingCharter?.awaiting === "project_charter_value" ||
        !!pendingMetric?.awaiting ||
        !!pendingMeasurement?.awaiting ||
        (!!pendingTraining?.awaiting && requestedTrainingWrite));
    pendingCharterWrites.delete(projectReadKey);
    const pendingWrite = pendingProjectWrites.get(projectReadKey);
    pendingProjectWrites.delete(projectReadKey);
    const teamPrompt = pendingWrite?.teamPrompt;
    const typedTeamPerson =
      !!teamPrompt &&
      /^Who should join the CI Project team/i.test(teamPrompt) &&
      !/^My answers:/i.test(message) &&
      !/[\r\n]| → |;\s*\d+\)/.test(message) &&
      trainingParticipantFollowup(message) &&
      !/^(?:set|change|edit|update|move|finish|close|hold|resume|return|assign|withdraw|mark|send|put|cancel)\b/i.test(
        stripLifecycleRequestOpening(message),
      ) &&
      !trainingParticipantWithdrawal(message);
    const typedTeamRole =
      !!teamPrompt &&
      /^Which team role/i.test(teamPrompt) &&
      /^(?:owner|sponsor|facilitator|member)[.!?]?$/i.test(message.trim());
    const selectedTeamTexts = selectedProjectRequest
      ? [selectedProjectRequest]
      : pendingWrite?.teamTexts &&
          teamPrompt &&
          ((/^My answers:/i.test(message) && message.includes(teamPrompt)) ||
            typedTeamRole ||
            typedTeamPerson)
        ? [
            ...pendingWrite.teamTexts,
            typedTeamPerson
              ? "My answers: 1) " + teamPrompt + " → " + message
              : message,
          ]
        : undefined;

    for (const [key, value] of pendingProjectReads) {
      if (value.until < Date.now()) pendingProjectReads.delete(key);
    }
    const pendingRead = pendingProjectReads.get(projectReadKey);
    const readContinuation =
      pendingRead &&
      (isWithdrawn(message) ||
        (/^My answers:/i.test(message) && message.includes(pendingRead.prompt)))
        ? [pendingRead.request]
        : undefined;
    pendingProjectReads.delete(projectReadKey);
    const readTarget =
      pendingWrite &&
      ["hold", "resume", "complete", "cancel"].includes(
        pendingWrite.operation,
      ) &&
      /^(?:please\s+)?(?:show(?: me)?|tell me about|read|check)\s+(?:the\s+)?(?:CI\s+)?project[.!?;]?$/i.test(
        message,
      )
        ? await ciProjectLifecyclePendingReadTarget(maturityContext, history)
        : null;
    const readMessage = readTarget ? "Show project " + readTarget : message;
    const projectRead =
      dedicatedWorkspace &&
      !hasAttachments &&
      !pendingValueAnswer &&
      (readContinuation
        ? ciProjectBenefitReadIntent(readMessage, readContinuation)
        : ciProjectBenefitReadIntent(readMessage));
    const pendingLifecycle =
      pendingWrite &&
      [
        "submit_charter",
        "approve",
        "start",
        "return_to_draft",
        "hold",
        "resume",
        "complete",
        "cancel",
      ].includes(pendingWrite.operation)
        ? pendingWrite.operation
        : null;
    const lifecycleRoute =
      dedicatedWorkspace &&
      !hasAttachments &&
      !pendingValueAnswer &&
      !/^My answers:/i.test(message)
        ? await ciProjectLifecycleRoutingIntent(maturityContext, message)
        : null;
    const namedLifecycleCancellation =
      lifecycleRoute === "cancel" && ciProjectLifecycleWithdrawn(message);
    for (const [key, value] of pendingBenefitWrites)
      if (value.until < Date.now()) pendingBenefitWrites.delete(key);
    const pendingBenefit = pendingBenefitWrites.get(projectReadKey);
    pendingBenefitWrites.delete(projectReadKey);
    let benefitRoute =
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      !pendingValueAnswer &&
      !/^My answers:/i.test(message)
        ? await benefitLifecycleRoutingIntent(maturityContext, message)
        : null;
    const lastAssistantPayload = (
      resolved.detail as {
        messages?: Array<{
          role: string;
          structured_payload?: {
            question_card?: unknown;
            record_proposal?: unknown;
            proposal?: unknown;
          };
        }>;
      }
    ).messages?.at(-1)?.structured_payload;
    const pendingSavedCard = !!(
      lastAssistantPayload?.question_card ||
      lastAssistantPayload?.record_proposal ||
      lastAssistantPayload?.proposal
    );
    const courtesyBenefitCancel =
      dedicatedWorkspace &&
      !hasAttachments &&
      !pendingBenefit &&
      !pendingWrite &&
      !pendingCharter &&
      !pendingMetric &&
      !pendingMeasurement &&
      !pendingRead &&
      !pendingSavedCard &&
      !currentMaturityCard(resolved.sessionId, lastTurn) &&
      !lifecycleRoute &&
      !benefitRoute &&
      (await benefitLifecycleCourtesyCancellation(maturityContext, message));
    if (courtesyBenefitCancel) benefitRoute = "cancel";
    // A catalogue-backed Benefit cancellation/withdrawal takes precedence
    // over generic chat cancellation, including quoted withdrawal-like titles.
    const namedBenefitAction =
      benefitRoute === "cancel" || benefitRoute === "withdraw";
    const replacesPendingLifecycle = Boolean(
      benefitRoute &&
      benefitLifecycleNamedAction(message) &&
      (pendingBenefit || pendingWrite || pendingCharter),
    );
    const pendingMeasurementFollowup =
      pendingMeasurement?.approvalPending && !pendingMeasurement.awaiting
        ? ciProjectMeasurementFollowup(message)
        : null;
    const requestedMeasurementWrite =
      !selectedTeamTexts &&
      !requestedTrainingWrite &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      pendingCharter?.awaiting !== "project_charter_value" &&
      !pendingMetric?.awaiting &&
      ((await ciProjectMeasurementRoutingIntent(maturityContext, message)) ||
        (!benefitRoute &&
          !lifecycleRoute &&
          !!pendingMeasurement &&
          (!!pendingMeasurement.awaiting ||
            /^My answers:/i.test(message) ||
            ciProjectMeasurementCorrection(message) ||
            !!pendingMeasurementFollowup ||
            ciProjectMeasurementWithdrawalRequest(message))));
    const blockedMetricWrite =
      dedicatedWorkspace &&
      !hasAttachments &&
      !pendingValueAnswer &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      ciProjectMetricOutOfScope(message);
    const requestedMetricWrite =
      !selectedTeamTexts &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      pendingCharter?.awaiting !== "project_charter_value" &&
      !blockedMetricWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      ((await ciProjectMetricRoutingIntent(maturityContext, message)) ||
        (!benefitRoute &&
          !lifecycleRoute &&
          !!pendingMetric &&
          (!!pendingMetric.awaiting ||
            /^My answers:/i.test(message) ||
            ciProjectMetricCorrection(message) ||
            ciProjectMetricWithdrawalRequest(message))));
    const requestedBenefitWrite =
      !selectedTeamTexts &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !pendingValueAnswer
        ? /^My answers:/i.test(message)
          ? pendingBenefit
            ? (benefitLifecycleSelectedAction(message) ??
              pendingBenefit.operation)
            : null
          : (benefitRoute ??
            (!lifecycleRoute &&
            !ciProjectWriteIntent(message) &&
            pendingBenefit &&
            (benefitLifecycleCorrection(message) ||
              (await benefitLifecycleTargetSelection(maturityContext, message)))
              ? pendingBenefit.operation
              : null))
        : null;
    const newCharterRequest =
      !selectedTeamTexts &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !blockedMetricWrite &&
      (await ciProjectCharterRoutingIntent(maturityContext, message));
    const requestedCharterWrite =
      !selectedTeamTexts &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !projectRead &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !blockedMetricWrite &&
      (pendingCharter?.awaiting === "project_charter_value" ||
        newCharterRequest ||
        (!requestedBenefitWrite &&
          !benefitRoute &&
          !lifecycleRoute &&
          !ciProjectWriteIntent(message) &&
          pendingCharter &&
          (ciProjectCharterCorrection(message) ||
            !!pendingCharter.awaiting ||
            /^My answers:/i.test(message))));
    const requestedProjectWrite =
      dedicatedWorkspace &&
      !hasAttachments &&
      !requestedBenefitWrite &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite
        ? selectedTeamTexts
          ? "assign_team_member"
          : /^My answers:/i.test(message)
            ? pendingLifecycle
              ? (ciProjectLifecycleSelectedAction(message) ?? pendingLifecycle)
              : (pendingWrite?.operation ?? null)
            : ((ciProjectLifecycleHasOutcome(message)
                ? lifecycleRoute
                : null) ??
              ciProjectWriteIntent(message) ??
              lifecycleRoute ??
              (pendingLifecycle &&
              (ciProjectLifecycleCorrection(message) ||
                (pendingWrite?.awaitingOutcome &&
                  !ciProjectLifecycleOtherModule(message)))
                ? pendingLifecycle
                : null))
        : null;
    if (
      message.length > LEANAI_ASSISTANT_MAX_MESSAGE_CHARS &&
      ((requestedCharterWrite &&
        message.length >
          workspaceTextLimit(
            message,
            pendingCharter?.awaiting === "project_charter_value",
          )) ||
        (!requestedCharterWrite &&
          (requestedProjectWrite !== "complete" ||
            message.length >
              workspaceTextLimit(
                message,
                pendingLifecycle === "complete" &&
                  !!pendingWrite?.awaitingOutcome,
              ))))
    )
      return {
        ok: false,
        reason: "provider_error",
        message: "Please ask a shorter question.",
      };
    // Coordinated start requests are multiple actions, not a Maturity
    // qualifier. Keep the shipped catalogue-name routing unchanged.
    const coordinatedStarts =
      /^(?:(?:please|can you|could you|would you)\s+)*(?:start|begin|open)\s+(?:an? |the )?(gemba walks?|5s audits?|skills? assessments?|maturity assessments?)\s*(?:,?\s*(?:and|then)\s+)(?:(?:start|begin|open)\s+)?(?:an? |the )?(gemba walks?|5s audits?|skills? assessments?|maturity assessments?)\b/i.exec(
        message,
      );
    const multipleModuleStart = Boolean(
      coordinatedStarts &&
      /^maturity/i.test(coordinatedStarts[1]!) !==
        /^maturity/i.test(coordinatedStarts[2]!),
    );
    const moduleRoute =
      projectRead ||
      requestedProjectWrite ||
      requestedBenefitWrite ||
      requestedCharterWrite ||
      requestedMetricWrite ||
      requestedTrainingWrite ||
      requestedMeasurementWrite
        ? "unspecified"
        : multipleModuleStart
          ? "ambiguous"
          : maturityModuleRoute(message);
    const ambiguousMaturity =
      dedicatedWorkspace &&
      !hasAttachments &&
      !/^My answers:/i.test(message) &&
      moduleRoute === "ambiguous";

    const previousCard = currentMaturityCard(resolved.sessionId, lastTurn);
    const pendingMaturity =
      dedicatedWorkspace &&
      !hasAttachments &&
      (!!previousCard || history.some(maturityText)) &&
      !history
        .slice(history.map(maturityText).lastIndexOf(true) + 1)
        .some((t) => otherMaturityModule(t) && !/^My answers:/i.test(t));

    const withdrawal =
      !namedBenefitAction &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      (pendingMaturity ||
        (dedicatedWorkspace && !hasAttachments && moduleRoute === "maturity"))
        ? maturityWithdrawal(resolved.sessionId, lastTurn, message)
        : null;
    const maturityTurn =
      dedicatedWorkspace &&
      !hasAttachments &&
      !/^My answers:/i.test(message) &&
      moduleRoute === "maturity" &&
      /assessment|questions?|score|progress|results?|note|comment|action/i.test(
        message,
      ) &&
      !/framework builder|create a framework|publish a framework/i.test(
        message,
      );
    if (blockedMetricWrite && !projectRead)
      return direct(
        "Use the CI Project page to edit or remove success measures.",
      );
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      benefitLifecycleReferencesProject(message)
    ) {
      // A project number cannot identify the Benefit for a forecast or
      // realisation operation. Do not let the model turn it into project.start.
      if (pendingWrite) pendingProjectWrites.set(projectReadKey, pendingWrite);
      if (pendingBenefit)
        pendingBenefitWrites.set(projectReadKey, pendingBenefit);
      return direct(
        "This lifecycle request requires a Benefit, not a CI Project.",
      );
    }

    const lastProjectRequest = [...history]
      .reverse()
      .find((text) => !/^My answers:/i.test(text));
    const isOutcomeAnswer =
      pendingLifecycle === "complete" &&
      !!pendingWrite?.awaitingOutcome &&
      !ciProjectLifecycleStandaloneWithdrawal(message);
    const lifecycleWithdrawal =
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !isOutcomeAnswer &&
      !namedBenefitAction &&
      !namedLifecycleCancellation &&
      dedicatedWorkspace &&
      !hasAttachments &&
      ((await ciProjectLifecycleWithdrawalForContext(
        maturityContext,
        message,
      )) ||
        (ciProjectLifecycleWithdrawn(message) &&
          lastProjectRequest &&
          (await ciProjectLifecycleRoutingIntent(
            maturityContext,
            lastProjectRequest,
          ))));
    const benefitWithdrawal =
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !namedBenefitAction &&
      !namedLifecycleCancellation &&
      dedicatedWorkspace &&
      !hasAttachments &&
      (((pendingBenefit || pendingLifecycle) &&
        !lifecycleRoute &&
        benefitLifecycleWithdrawn(message)) ||
        (await benefitLifecycleWithdrawalForContext(maturityContext, message)));
    if (
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      (benefitWithdrawal ||
        (dedicatedWorkspace &&
          !hasAttachments &&
          !lifecycleRoute &&
          !namedBenefitAction &&
          /^cancel(?:\s+(?:thanks|please|now|ok|cheers|today))?[.!?;]*$/i.test(
            message,
          )))
    )
      return direct("OK, I won't make that change.");
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      benefitLifecycleOutOfScope(message) &&
      !requestedBenefitWrite &&
      !requestedProjectWrite &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite
    )
      return {
        ...direct(
          "Use the Benefit page for this lifecycle change. Forecast approval is not available from chat.",
        ),
        envelope: {
          ...direct(
            "Use the Benefit page for this lifecycle change. Forecast approval is not available from chat.",
          ).envelope,
          suggested_next_step: {
            label: "Open Benefits",
            route: "/platform/benefits",
          },
        },
      };
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      !namedBenefitAction &&
      !namedLifecycleCancellation &&
      ((!isOutcomeAnswer &&
        !ciProjectLifecycleHasOutcome(message) &&
        isWithdrawn(message)) ||
        lifecycleWithdrawal ||
        (pendingLifecycle &&
          !isOutcomeAnswer &&
          ciProjectLifecycleWithdrawn(message))) &&
      (readContinuation ||
        pendingWrite ||
        requestedProjectWrite ||
        ciProjectWithdrawalRequest(message) ||
        lifecycleWithdrawal ||
        (lastProjectRequest &&
          (ciProjectWriteIntent(lastProjectRequest) ||
            ciProjectLifecycleIntent(lastProjectRequest))))
    ) {
      return direct("OK, I won't make that change.");
    }
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      ciProjectLifecycleOutOfScope(message) &&
      !requestedProjectWrite &&
      !requestedBenefitWrite &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite
    )
      return direct("Use the CI Project page for this lifecycle change.");
    if (projectRead) {
      if (pendingTraining)
        pendingTrainingWrites.set(projectReadKey, pendingTraining);
      if (pendingMeasurement)
        pendingMeasurementWrites.set(projectReadKey, pendingMeasurement);
      if (pendingMetric) pendingMetricWrites.set(projectReadKey, pendingMetric);
      if (pendingCharter)
        pendingCharterWrites.set(projectReadKey, pendingCharter);
      // Deterministic reads do not create a persisted turn; retain its pending write.
      if (
        pendingWrite &&
        pendingLifecycle &&
        ["hold", "resume", "complete", "cancel"].includes(pendingLifecycle)
      )
        pendingProjectWrites.set(projectReadKey, pendingWrite);
      if (pendingBenefit)
        pendingBenefitWrites.set(projectReadKey, pendingBenefit);
      const read = readContinuation
        ? await readWorkspaceCiProjectBenefit(
            maturityContext,
            readMessage,
            readContinuation,
          )
        : await readWorkspaceCiProjectBenefit(maturityContext, readMessage);
      const card = parseWorkspaceQuestionCard(read.questionCard);
      if (card?.questions[0]) {
        pendingProjectReads.set(projectReadKey, {
          request: readContinuation?.[0] ?? readMessage,
          prompt: card.questions[0].prompt,
          until: Date.now() + 30 * 60 * 1000,
        });
      }
      const response = direct(read.message, read.href);
      return {
        ...response,
        envelope: {
          ...response.envelope,
          ...(card ? { question_card: card } : {}),
          suggested_next_step: read.href
            ? {
                label: read.href.startsWith("/platform/benefits")
                  ? "Open Benefit"
                  : "Open CI Project",
                route: read.href,
              }
            : null,
        },
      };
    }
    const genuineNo =
      pendingMaturity &&
      previousCard === "What is your Maturity answer (Yes or No)?" &&
      userAnswerTexts(message).some((v) => /^no[.!]?$/i.test(v));
    const selectedMaturity =
      previousCard === modulePrompt &&
      userAnswerTexts(message).some((v) => /^maturity assessment$/i.test(v));
    const requested = selectedMaturity
      ? maturityIntent(maturityRequest([...history, message])[0] ?? "")
      : genuineNo
        ? "upsert_maturity_assessment_answer"
        : maturityTurn && !/^My answers:/i.test(message)
          ? maturityIntent(message)
          : null;
    if (
      (maturityTurn ||
        selectedMaturity ||
        (pendingMaturity && !!previousCard)) &&
      !withdrawal
    ) {
      const error = await checkMaturityAccess(maturityContext);
      if (error) return direct(error);
      if (requested === "read" && !/^how (do|can|should)/i.test(message)) {
        const read = await readWorkspaceLeanMaturity(maturityContext, message);
        return direct(read.message, read.href);
      }
    }
    const workspaceKnowledge = dedicatedWorkspace
      ? await loadLeanAiWorkspaceKnowledge({
          supabase,
          site: site.context,
          organisationId: view.organisationId,
          membershipId: view.membershipId,
          question: message,
          readOnly: trial.active && trial.readOnly,
        })
      : undefined;
    if (
      !maturityTurn &&
      workspaceKnowledge?.modules?.maturity &&
      (await checkMaturityAccess(maturityContext))
    ) {
      delete workspaceKnowledge.modules.maturity;
      delete workspaceKnowledge.maturityAssessmentOptions;
    }
    let setupAreaNames: string[] | undefined;
    const getSetupAreaNames = async () => {
      if (setupAreaNames !== undefined) return setupAreaNames;
      try {
        const areas = await loadWorkspaceSetupAreas(
          supabase,
          site.context,
          view.organisationId,
        );
        setupAreaNames = areas.map(({ name }) => name);
      } catch {
        setupAreaNames = [];
      }
      return setupAreaNames;
    };
    if (
      dedicatedWorkspace &&
      Array.isArray(input.workspaceAnswers) &&
      input.workspaceAnswers.some(
        (answer) => answer?.fieldKey === "setup_areas",
      )
    )
      await getSetupAreaNames();
    let inviteAccessOptions:
      Array<{ value: string; label: string }> | undefined;
    const getInviteAccessOptions = async () => {
      if (inviteAccessOptions !== undefined) return inviteAccessOptions;
      try {
        inviteAccessOptions = (
          await loadWorkspaceInviteAccess(site.context)
        ).map(({ value, label }) => ({ value, label }));
      } catch {
        inviteAccessOptions = [];
      }
      return inviteAccessOptions;
    };
    if (
      dedicatedWorkspace &&
      Array.isArray(input.workspaceAnswers) &&
      input.workspaceAnswers.some(
        (answer) => answer?.fieldKey === "setup_invite_access",
      )
    )
      await getInviteAccessOptions();
    const readiness = workspaceKnowledge?.siteSetupReadiness;
    const next =
      readiness && "mode" in readiness && readiness.mode === "site"
        ? readiness.nextPrerequisite
        : null;
    let maturityOptions = workspaceKnowledge?.maturityAssessmentOptions;
    const getMaturityOptions = async () =>
      (maturityOptions ??= await loadMaturityAssessmentOptions(
        supabase,
        view.organisationId,
        site.context,
      ));
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      Array.isArray(input.workspaceAnswers) &&
      input.workspaceAnswers.some(
        (answer) =>
          answer?.fieldKey === "setup_maturity_assessment_type" ||
          answer?.fieldKey === "setup_maturity_framework",
      )
    )
      await getMaturityOptions();
    const shopfloorAnswers = Array.isArray(input.workspaceAnswers)
      ? input.workspaceAnswers
      : [];
    const chosenFiveS = shopfloorAnswers.find(
      (a) =>
        a?.fieldKey === "setup_five_s_standard" && typeof a.value === "string",
    )?.value;
    const chosenGemba = shopfloorAnswers.find(
      (a) =>
        a?.fieldKey === "setup_gemba_definition" && typeof a.value === "string",
    )?.value;
    const shopfloorKind: ShopfloorKind | undefined =
      maturityTurn || selectedMaturity
        ? undefined
        : chosenFiveS
          ? "fiveS"
          : chosenGemba
            ? "gemba"
            : /\bgemba\b/i.test(message)
              ? "gemba"
              : /\b(5s|five[- ]s|audit)\b/i.test(message)
                ? "fiveS"
                : undefined;
    let shopfloorOptions = workspaceKnowledge?.shopfloorStartOptions;
    const getShopfloorOptions = async () =>
      (shopfloorOptions = await loadShopfloorStartOptions(
        supabase,
        view.organisationId,
        site.context,
        {
          ...(chosenFiveS ? { fiveS: chosenFiveS } : {}),
          ...(chosenGemba ? { gemba: chosenGemba } : {}),
        },
      ));
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      shopfloorAnswers.some((a) =>
        shopfloorFields.some((f) => f === a?.fieldKey),
      )
    )
      await getShopfloorOptions();
    // Give the model the same narrowed unit choices that are used to ground the
    // next question, without making the bounded knowledge snapshot larger.
    if (workspaceKnowledge && shopfloorOptions) {
      const updated = {
        ...workspaceKnowledge,
        shopfloorStartOptions: shopfloorOptions,
      };
      if (JSON.stringify(updated).length <= WORKSPACE_KNOWLEDGE_CAP)
        workspaceKnowledge.shopfloorStartOptions = shopfloorOptions;
    }
    const workspaceReplyRoutes = dedicatedWorkspace
      ? await loadWorkspaceReplyRoutes(next, site.context)
      : undefined;
    const identity = parseAssistantRoute(input.pathname, input.search);
    const recommendation = syntheticWorkspaceRecommendation(view);
    const { context, provenanceHash } = assembleCoachExplainContext({
      snapshot,
      recommendation,
      permissions,
      surface: identity.surface,
      canUseAi: true,
      organisationName: view.organisation.name,
      webSearchEnabled: view.capabilities.webSearchEnabled && !hasAttachments,
      page: coachPageContextFromView(view),
      contractVersion: dedicatedWorkspace
        ? WORKSPACE_ASSISTANT_CONTEXT_CONTRACT_VERSION
        : COACH_ASSISTANT_CONTEXT_CONTRACT_VERSION,
      trial,
      ...(workspaceKnowledge ? { workspaceKnowledge } : {}),
      ...(workspaceReplyRoutes ? { workspaceReplyRoutes } : {}),
      ...(dedicatedWorkspace
        ? {
            workspaceProductKnowledge: selectWorkspaceProductKnowledge(message),
            workspaceAnswers: workspaceOptionAnswers(
              input.workspaceAnswers,
              workspaceKnowledge?.formOptions,
              setupAreaNames,
              inviteAccessOptions,
              maturityOptions,
              shopfloorOptions,
              shopfloorKind,
              workspaceKnowledge?.actionUpdateInChat === true,
            ),
          }
        : {}),
    });

    const conversationHistory = trustedHistory.conversationHistory.slice(
      -LEANAI_ASSISTANT_HISTORY_WINDOW,
    );

    const result = await runCoachAiTurn({
      supabase,
      sessionId: resolved.sessionId,
      task: dedicatedWorkspace ? "workspace_assistant" : "setup_conversation",
      userMessage: message,
      idempotencyKey: input.idempotencyKey ?? randomUUID(),
      conversationHistory,
      context,
      provenanceHash,
      webSearchEnabled: dedicatedWorkspace
        ? view.capabilities.webSearchEnabled &&
          input.webSearchRequested === true &&
          !hasAttachments
        : view.capabilities.webSearchEnabled,
      ...(hasAttachments ? { attachments: [...attachments] } : {}),
      ...(dedicatedWorkspace ? { workspaceDrafts: true } : {}),
    });

    if (withdrawal) {
      if (withdrawal === cancelMessage) return direct(cancelMessage);
      return {
        ...direct(withdrawal),
        envelope: {
          ...direct(withdrawal).envelope,
          question_card: {
            questions: [
              {
                id: "maturity_confirm",
                field_key: "maturity_confirmation" as const,
                prompt: withdrawal,
                options: ['Save "No"', "Cancel"].map((value) => ({
                  label: value,
                  value,
                })),
                allow_custom: true,
              },
            ],
          },
        },
      };
    }
    let envelope = result.envelope;
    let recordApproval: WorkspaceRecordApproval | undefined;
    let pendingTrainingAction = false;
    let pendingMeasurementAction = false;
    let pendingMetricAction = false;
    let pendingCharterAction = false;
    let pendingBenefitAction: NonNullable<
      ReturnType<typeof benefitLifecycleIntent>
    > | null = null;
    let pendingLifecycleAction: NonNullable<
      ReturnType<typeof ciProjectLifecycleIntent>
    > | null = null;
    if (dedicatedWorkspace) {
      const originalNextStep = envelope.suggested_next_step;
      envelope = await polishWorkspaceReplyLink({
        supabase,
        envelope,
        userMessage: message,
        hasAttachments,
        routes: workspaceReplyRoutes ?? [],
        recordLinkTokens: input.workspaceRecordLinkTokens,
        scopeName: view.site.activeSiteName,
        binding: {
          organisationId: view.organisationId,
          membershipId: view.membershipId,
          sessionId: resolved.sessionId,
          siteMode: site.context.mode,
          siteUnitId,
        },
      });
      if (
        !requestedTrainingWrite &&
        !requestedMeasurementWrite &&
        !hasAttachments &&
        envelope.record_proposal?.type === "project.record_measurement"
      )
        return direct("Make one explicit CI Project measurement request.");
      if (
        requestedMeasurementWrite &&
        envelope.record_proposal?.type !== "project.record_measurement"
      ) {
        const draft = emptyProjectMeasurementProposal(
          "project.record_measurement",
        );
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (
        !requestedTrainingWrite &&
        !requestedMeasurementWrite &&
        !requestedMetricWrite &&
        !hasAttachments &&
        envelope.record_proposal?.type === "project.add_metric"
      )
        return direct("Make one explicit CI Project success measure request.");
      if (
        requestedMetricWrite &&
        envelope.record_proposal?.type !== "project.add_metric"
      ) {
        const draft = emptyProjectMetricProposal("project.add_metric");
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (
        requestedCharterWrite &&
        envelope.record_proposal?.type !== "project.edit_charter"
      ) {
        const draft = emptyProjectCharterProposal("project.edit_charter");
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (
        requestedBenefitWrite &&
        !requestedCharterWrite &&
        !requestedTrainingWrite &&
        !requestedMeasurementWrite &&
        !requestedMetricWrite &&
        envelope.record_proposal?.type !== "benefit." + requestedBenefitWrite
      ) {
        const draft = emptyBenefitLifecycleProposal(
          "benefit." + requestedBenefitWrite,
        );
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (
        requestedProjectWrite &&
        envelope.record_proposal?.type !== "project." + requestedProjectWrite
      ) {
        const draft =
          emptyCiProjectBenefitProposal("project." + requestedProjectWrite) ??
          emptyProjectLifecycleProposal("project." + requestedProjectWrite);
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (ambiguousMaturity && !selectedMaturity) {
        rememberMaturityCard(
          resolved.sessionId,
          result.assistantMessageId,
          modulePrompt,
        );
        return {
          ...direct(modulePrompt),
          envelope: {
            ...direct(modulePrompt).envelope,
            question_card: {
              questions: [
                {
                  id: "maturity_module",
                  field_key: "maturity_action" as const,
                  prompt: modulePrompt,
                  options: [
                    "Maturity assessment",
                    "5S audit",
                    "Gemba walk",
                    "Skills assessment",
                  ].map((value) => ({ label: value, value })),
                  allow_custom: true,
                },
              ],
            },
          },
        };
      }
      if (
        moduleRoute === "other" &&
        !/^My answers:/i.test(message) &&
        (!previousCard ||
          /^(?:(?:please|can you|could you|would you)\s+)*(?:start|begin|show|complete|record|submit|create|add|finish|do|open|score|set|answer|update|check)\b/i.test(
            message,
          )) &&
        envelope.record_proposal &&
        isWorkspaceLeanMaturityProposal(envelope.record_proposal)
      ) {
        return direct(
          "Continue with the requested module instead. Nothing was changed.",
        );
      }
      if (genuineNo) {
        const draft = emptyMaturityProposal(
          "maturity.upsert_maturity_assessment_answer",
        );
        if (draft?.type === "maturity.upsert_maturity_assessment_answer") {
          draft.maturity_answer_upsert.answer = "No";
          draft.maturity_answer_upsert.not_applicable = false;
          envelope = { ...envelope, record_proposal: draft };
        }
      }
      if (requested === "refuse")
        return direct(
          "Please make one explicit Maturity request. Nothing was changed.",
        );
      if (requested === "multiple") {
        const prompt = "Which single Maturity change should I prepare first?";
        return {
          ...direct(prompt),
          envelope: {
            ...direct(prompt).envelope,
            question_card: {
              questions: [
                {
                  id: "maturity_operation",
                  field_key: "maturity_action" as const,
                  prompt,
                  options: [],
                  allow_custom: true,
                },
              ],
            },
          },
        };
      }
      if (requested === "read" && envelope.record_proposal)
        return direct(
          "Open the assessment for guidance. No changes have been prepared.",
          "/platform/maturity/assessments",
        );
      if (
        requested &&
        requested !== "read" &&
        envelope.record_proposal?.type !== "maturity." + requested
      ) {
        const draft = emptyMaturityProposal("maturity." + requested);
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      if (
        envelope.record_proposal &&
        isWorkspaceLeanMaturityProposal(envelope.record_proposal)
      ) {
        if (
          !hasAttachments &&
          !previousCard &&
          !maturityIntent(message) &&
          !/^My answers:/i.test(message)
        )
          return direct("Please make a new explicit Maturity request.");
        envelope = {
          message: "",
          permission_note: null,
          follow_up_prompts: [],
          suggested_next_step: null,
          record_proposal: {
            ...envelope.record_proposal,
            why: "Check the assessment and proposed change before approving.",
          },
        };
      }
      if (
        !requestedTrainingWrite &&
        envelope.record_proposal &&
        isWorkspaceTrainingParticipantProposal(envelope.record_proposal)
      )
        return direct(
          "Make one explicit training session participant request.",
        );
      if (requestedTrainingWrite) {
        const draft = emptyTrainingParticipantProposal(
          trainingOperation === "remove_session_participant"
            ? "training.remove_session_participant"
            : "training.add_session_participant",
        );
        if (draft) envelope = { ...envelope, record_proposal: draft };
      }
      const { question_card, record_proposal, ...rest } = envelope;
      envelope = { ...rest };
      const notes: string[] = replacesPendingLifecycle
        ? ["The new Benefit request replaces your previous proposal."]
        : [];
      const formOptions = workspaceKnowledge?.formOptions;
      if (
        dedicatedWorkspace &&
        !hasAttachments &&
        !record_proposal &&
        question_card &&
        isWithdrawn(message, { allowBareNo: true }) &&
        question_card.questions.some(({ field_key }) =>
          [
            ...WORKSPACE_FIVE_S_AUDIT_QUESTION_FIELDS,
            ...WORKSPACE_GEMBA_WALK_QUESTION_FIELDS,
            ...WORKSPACE_HYPOTHESIS_TEST_QUESTION_FIELDS,
            ...WORKSPACE_CAUSE_COUNTERMEASURE_DECISION_QUESTION_FIELDS,
            ...WORKSPACE_CASE_SUSTAIN_CLOSURE_QUESTION_FIELDS,
            "case_stage",
            "case_reference",
            "case_activation_method",
            "containment_description",
            "current_condition_category",
            "current_condition_statement",
            "hypothesis_statement",
            "countermeasure_title",
            "ps_action_context",
            "ps_action_item",
          ].some((field) => field === field_key),
        )
      ) {
        // A model-only clarification cannot revive an explicit withdrawal
        // of a supported planner request. Bare No remains an answer.
        return direct("OK, I won't make that change.");
      }
      if (question_card) {
        const grounded = groundWorkspaceQuestionCard(
          question_card,
          formOptions,
          question_card.questions.some(
            ({ field_key }) => field_key === "setup_areas",
          )
            ? await getSetupAreaNames()
            : undefined,
          question_card.questions.some(
            ({ field_key }) => field_key === "setup_invite_access",
          )
            ? await getInviteAccessOptions()
            : undefined,
          question_card.questions.some(
            ({ field_key }) =>
              field_key === "setup_maturity_assessment_type" ||
              field_key === "setup_maturity_framework",
          ) && !hasAttachments
            ? await getMaturityOptions()
            : undefined,
          !hasAttachments &&
            question_card.questions.some((q) =>
              shopfloorFields.some((f) => f === q.field_key),
            )
            ? (shopfloorOptions ?? (await getShopfloorOptions()))
            : undefined,
          shopfloorKind,
          workspaceKnowledge?.actionUpdateInChat === true,
        );
        if (grounded.card) envelope.question_card = grounded.card;
        else envelope.follow_up_prompts = [];
        notes.push(...grounded.messages);
      }
      // The model explains the next step, but its concierge CTA uses the
      // server's exact route/label and applicable destination permission.
      if (
        message ===
          "Check the setup order for my current site. What is the next prerequisite I should complete and why?" ||
        (next && originalNextStep?.route === next.route)
      ) {
        envelope.suggested_next_step =
          next &&
          next.canOpenRoute !== false &&
          (!next.canApplyInChat || (trial.active && trial.readOnly))
            ? { label: next.routeLabel, route: next.route }
            : null;
      }
      if (record_proposal) {
        pendingTrainingAction =
          isWorkspaceTrainingParticipantProposal(record_proposal);
        pendingMeasurementAction =
          isWorkspaceProjectMeasurementProposal(record_proposal);
        pendingMetricAction = isWorkspaceProjectMetricProposal(record_proposal);
        pendingCharterAction =
          isWorkspaceProjectCharterProposal(record_proposal);
        if (isWorkspaceBenefitLifecycleProposal(record_proposal))
          pendingBenefitAction = record_proposal.type.slice(8) as NonNullable<
            ReturnType<typeof benefitLifecycleIntent>
          >;
        if (isWorkspaceProjectLifecycleProposal(record_proposal))
          pendingLifecycleAction = record_proposal.type.slice(8) as NonNullable<
            ReturnType<typeof ciProjectLifecycleIntent>
          >;
        if (isWorkspaceLeanMaturityProposal(record_proposal))
          envelope.suggested_next_step = null;
        if (
          isWorkspaceFiveSAuditProposal(record_proposal) ||
          isWorkspaceGembaWalkProposal(record_proposal) ||
          isWorkspaceCiProjectBenefitProposal(record_proposal) ||
          isWorkspaceProjectLifecycleProposal(record_proposal) ||
          isWorkspaceBenefitLifecycleProposal(record_proposal) ||
          isWorkspaceProjectCharterProposal(record_proposal) ||
          isWorkspaceTrainingParticipantProposal(record_proposal) ||
          isWorkspaceProjectMeasurementProposal(record_proposal) ||
          isWorkspaceProjectMetricProposal(record_proposal)
        ) {
          // Only the server-verified preview/question and resulting audit link
          // may identify records on a 5S write turn.
          envelope.follow_up_prompts = [];
          envelope.suggested_next_step = null;
        }
        if (
          isWorkspaceGembaWalkProposal(record_proposal) ||
          isWorkspaceFiveSAuditProposal(record_proposal) ||
          isWorkspaceCiProjectBenefitProposal(record_proposal) ||
          isWorkspaceProjectLifecycleProposal(record_proposal) ||
          isWorkspaceBenefitLifecycleProposal(record_proposal) ||
          isWorkspaceProjectCharterProposal(record_proposal) ||
          isWorkspaceTrainingParticipantProposal(record_proposal) ||
          isWorkspaceProjectMeasurementProposal(record_proposal) ||
          isWorkspaceProjectMetricProposal(record_proposal) ||
          isWorkspaceCaseSustainClosureProposal(record_proposal) ||
          isWorkspaceCauseCountermeasureDecisionProposal(record_proposal)
        ) {
          // Decisions use only server-grounded cards, not model-generated
          // alternatives, record identifiers, or assertions of completed work.
          delete envelope.question_card;
          delete envelope.proposal;
          envelope.message = "Review the proposed decision before approving.";
          envelope.permission_note =
            envelope.permission_note?.replace(
              /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
              "[redacted]",
            ) ?? null;
        }
        if (
          hasAttachments &&
          record_proposal.type !== "suggestion.create" &&
          record_proposal.type !== "action.create" &&
          record_proposal.type !== "problem_solving_case.create"
        ) {
          notes.push(
            "Attachment turns can draft a Suggestion, Action or Problem Solving case only. Ask about other drafts or setup in a separate turn.",
          );
        } else if (trial.active && trial.readOnly) {
          notes.push(
            "This trial workspace is read-only. The record cannot be created here.",
          );
        } else {
          const valid = isWorkspaceTrainingParticipantProposal(record_proposal)
            ? await prepareWorkspaceTrainingParticipant({
                ...maturityContext,
                proposal: record_proposal,
                userTexts: selectedTrainingTexts ?? [
                  ...history,
                  input.message || message,
                ],
                awaiting: pendingTraining?.awaiting ?? null,
              })
            : isWorkspaceProjectMeasurementProposal(record_proposal)
              ? await prepareWorkspaceCiProjectMeasurement({
                  ...maturityContext,
                  proposal: record_proposal,
                  userTexts: [...history, input.message || message],
                  awaiting: pendingMeasurement?.awaiting ?? null,
                  pendingApproval: pendingMeasurement?.approvalPending === true,
                })
              : isWorkspaceProjectMetricProposal(record_proposal)
                ? await prepareWorkspaceCiProjectMetric({
                    ...maturityContext,
                    proposal: record_proposal,
                    userTexts: [...history, input.message || message],
                    awaiting: pendingMetric?.awaiting ?? null,
                  })
                : isWorkspaceProjectCharterProposal(record_proposal)
                  ? await prepareWorkspaceCiProjectCharter({
                      ...maturityContext,
                      proposal: record_proposal,
                      userTexts: [...history, input.message || message],
                    })
                  : isWorkspaceBenefitLifecycleProposal(record_proposal)
                    ? await prepareWorkspaceBenefitLifecycle({
                        ...maturityContext,
                        proposal: record_proposal,
                        ...(courtesyBenefitCancel
                          ? { allowCourtesyCancellation: true }
                          : {}),
                        userTexts: [...history, message],
                      })
                    : isWorkspaceProjectLifecycleProposal(record_proposal)
                      ? await prepareWorkspaceCiProjectLifecycle({
                          ...maturityContext,
                          proposal: record_proposal,
                          userTexts: [...history, message],
                        })
                      : isWorkspaceCiProjectBenefitProposal(record_proposal)
                        ? await prepareWorkspaceCiProjectBenefit({
                            ...maturityContext,
                            proposal: record_proposal,
                            userTexts: (record_proposal.type ===
                            "project.assign_team_member"
                              ? selectedTeamTexts
                              : undefined) ?? [...history, message],
                          })
                        : isWorkspaceLeanMaturityProposal(record_proposal)
                          ? await prepareWorkspaceLeanMaturity({
                              ...maturityContext,
                              proposal: record_proposal,
                              userTexts: [...history, message],
                            })
                          : isWorkspaceGembaWalkProposal(record_proposal)
                            ? await prepareWorkspaceGembaWalk({
                                supabase,
                                site: site.context,
                                organisationId: view.organisationId,
                                membershipId: view.membershipId,
                                proposal: record_proposal,
                                userTexts: [
                                  ...conversationHistory
                                    .filter((m) => m.role === "user")
                                    .map((m) => m.content),
                                  message,
                                ],
                              })
                            : isWorkspaceFiveSAuditProposal(record_proposal)
                              ? await prepareWorkspaceFiveSAudit({
                                  supabase,
                                  site: site.context,
                                  organisationId: view.organisationId,
                                  membershipId: view.membershipId,
                                  proposal: record_proposal,
                                  userTexts: [
                                    ...conversationHistory
                                      .filter((m) => m.role === "user")
                                      .map((m) => m.content),
                                    message,
                                  ],
                                })
                              : isWorkspaceCaseSustainClosureProposal(
                                    record_proposal,
                                  )
                                ? await prepareWorkspaceCaseSustainClosure({
                                    supabase,
                                    site: site.context,
                                    organisationId: view.organisationId,
                                    membershipId: view.membershipId,
                                    proposal: record_proposal,
                                    userTexts: [
                                      ...conversationHistory
                                        .filter((m) => m.role === "user")
                                        .map((m) => m.content),
                                      message,
                                    ],
                                  })
                                : isWorkspaceCauseCountermeasureDecisionProposal(
                                      record_proposal,
                                    )
                                  ? await prepareWorkspaceCauseCountermeasureDecision(
                                      {
                                        supabase,
                                        site: site.context,
                                        organisationId: view.organisationId,
                                        membershipId: view.membershipId,
                                        proposal: record_proposal,
                                        userTexts: [
                                          ...conversationHistory
                                            .filter((m) => m.role === "user")
                                            .map((m) => m.content),
                                          message,
                                        ],
                                      },
                                    )
                                  : isWorkspaceHypothesisTestProposal(
                                        record_proposal,
                                      )
                                    ? await prepareWorkspaceHypothesisTest({
                                        supabase,
                                        site: site.context,
                                        organisationId: view.organisationId,
                                        membershipId: view.membershipId,
                                        proposal: record_proposal,
                                        userTexts: [
                                          ...conversationHistory
                                            .filter((m) => m.role === "user")
                                            .map((m) => m.content),
                                          message,
                                        ],
                                      })
                                    : isWorkspaceDraftProposal(record_proposal)
                                      ? await prepareWorkspaceDraftProposal({
                                          supabase,
                                          site: site.context,
                                          organisationId: view.organisationId,
                                          membershipId: view.membershipId,
                                          proposal: record_proposal,
                                        })
                                      : isWorkspaceSetupProposal(
                                            record_proposal,
                                          )
                                        ? await prepareWorkspaceSetupProposal({
                                            supabase,
                                            site: site.context,
                                            organisationId: view.organisationId,
                                            organisationName:
                                              view.organisation.name,
                                            proposal: record_proposal,
                                          })
                                        : record_proposal.type ===
                                            "recognition.award"
                                          ? await prepareWorkspaceRecognitionAward(
                                              {
                                                supabase,
                                                site: site.context,
                                                organisationId:
                                                  view.organisationId,
                                                membershipId: view.membershipId,
                                                proposal: record_proposal,
                                                userTexts: [
                                                  ...conversationHistory
                                                    .filter(
                                                      (m) => m.role === "user",
                                                    )
                                                    .map((m) => m.content),
                                                  message,
                                                ],
                                              },
                                            )
                                          : record_proposal.type ===
                                              "problem_solving.create_hypothesis"
                                            ? await prepareWorkspaceHypothesis({
                                                supabase,
                                                site: site.context,
                                                organisationId:
                                                  view.organisationId,
                                                membershipId: view.membershipId,
                                                proposal: record_proposal,
                                                userTexts: [
                                                  ...conversationHistory
                                                    .filter(
                                                      (m) => m.role === "user",
                                                    )
                                                    .map((m) => m.content),
                                                  message,
                                                ],
                                              })
                                            : record_proposal.type ===
                                                "problem_solving.activate_case"
                                              ? await prepareWorkspaceCaseActivation(
                                                  {
                                                    supabase,
                                                    site: site.context,
                                                    organisationId:
                                                      view.organisationId,
                                                    membershipId:
                                                      view.membershipId,
                                                    proposal: record_proposal,
                                                    userTexts: [
                                                      ...conversationHistory
                                                        .filter(
                                                          (m) =>
                                                            m.role === "user",
                                                        )
                                                        .map((m) => m.content),
                                                      message,
                                                    ],
                                                  },
                                                )
                                              : record_proposal.type ===
                                                  "problem_solving.move_stage"
                                                ? await prepareWorkspaceStageMove(
                                                    {
                                                      supabase,
                                                      site: site.context,
                                                      organisationId:
                                                        view.organisationId,
                                                      membershipId:
                                                        view.membershipId,
                                                      proposal: record_proposal,
                                                      userTexts: [
                                                        ...conversationHistory
                                                          .filter(
                                                            (m) =>
                                                              m.role === "user",
                                                          )
                                                          .map(
                                                            (m) => m.content,
                                                          ),
                                                        message,
                                                      ],
                                                    },
                                                  )
                                                : record_proposal.type ===
                                                    "problem_solving.create_action"
                                                  ? await prepareWorkspaceProblemSolvingAction(
                                                      {
                                                        supabase,
                                                        site: site.context,
                                                        organisationId:
                                                          view.organisationId,
                                                        membershipId:
                                                          view.membershipId,
                                                        proposal:
                                                          record_proposal,
                                                        userTexts: [
                                                          ...conversationHistory
                                                            .filter(
                                                              (m) =>
                                                                m.role ===
                                                                "user",
                                                            )
                                                            .map(
                                                              (m) => m.content,
                                                            ),
                                                          message,
                                                        ],
                                                      },
                                                    )
                                                  : record_proposal.type ===
                                                      "problem_solving.create_countermeasure"
                                                    ? await prepareWorkspaceCountermeasure(
                                                        {
                                                          supabase,
                                                          site: site.context,
                                                          organisationId:
                                                            view.organisationId,
                                                          membershipId:
                                                            view.membershipId,
                                                          proposal:
                                                            record_proposal,
                                                          userTexts: [
                                                            ...conversationHistory
                                                              .filter(
                                                                (m) =>
                                                                  m.role ===
                                                                  "user",
                                                              )
                                                              .map(
                                                                (m) =>
                                                                  m.content,
                                                              ),
                                                            message,
                                                          ],
                                                        },
                                                      )
                                                    : record_proposal.type ===
                                                        "problem_solving.create_current_condition_item"
                                                      ? await prepareWorkspaceCurrentConditionItem(
                                                          {
                                                            supabase,
                                                            site: site.context,
                                                            organisationId:
                                                              view.organisationId,
                                                            membershipId:
                                                              view.membershipId,
                                                            proposal:
                                                              record_proposal,
                                                            userTexts: [
                                                              ...conversationHistory
                                                                .filter(
                                                                  (m) =>
                                                                    m.role ===
                                                                    "user",
                                                                )
                                                                .map(
                                                                  (m) =>
                                                                    m.content,
                                                                ),
                                                              message,
                                                            ],
                                                          },
                                                        )
                                                      : record_proposal.type ===
                                                          "problem_solving.create_containment"
                                                        ? await prepareWorkspaceContainment(
                                                            {
                                                              supabase,
                                                              site: site.context,
                                                              organisationId:
                                                                view.organisationId,
                                                              membershipId:
                                                                view.membershipId,
                                                              proposal:
                                                                record_proposal,
                                                              userTexts: [
                                                                ...conversationHistory
                                                                  .filter(
                                                                    (m) =>
                                                                      m.role ===
                                                                      "user",
                                                                  )
                                                                  .map(
                                                                    (m) =>
                                                                      m.content,
                                                                  ),
                                                                message,
                                                              ],
                                                            },
                                                          )
                                                        : record_proposal.type ===
                                                            "benefit.create_standalone"
                                                          ? await prepareWorkspaceStandaloneBenefit(
                                                              {
                                                                supabase,
                                                                site: site.context,
                                                                organisationId:
                                                                  view.organisationId,
                                                                membershipId:
                                                                  view.membershipId,
                                                                proposal:
                                                                  record_proposal,
                                                                userTexts: [
                                                                  ...conversationHistory
                                                                    .filter(
                                                                      (m) =>
                                                                        m.role ===
                                                                        "user",
                                                                    )
                                                                    .map(
                                                                      (m) =>
                                                                        m.content,
                                                                    ),
                                                                  message,
                                                                ],
                                                              },
                                                            )
                                                          : record_proposal.type ===
                                                              "project.create_action"
                                                            ? await prepareWorkspaceProjectAction(
                                                                {
                                                                  supabase,
                                                                  site: site.context,
                                                                  organisationId:
                                                                    view.organisationId,
                                                                  membershipId:
                                                                    view.membershipId,
                                                                  proposal:
                                                                    record_proposal,
                                                                  userTexts: [
                                                                    ...conversationHistory
                                                                      .filter(
                                                                        (m) =>
                                                                          m.role ===
                                                                          "user",
                                                                      )
                                                                      .map(
                                                                        (m) =>
                                                                          m.content,
                                                                      ),
                                                                    message,
                                                                  ],
                                                                },
                                                              )
                                                            : record_proposal.type ===
                                                                "project.create_benefit"
                                                              ? await prepareWorkspaceProjectBenefit(
                                                                  {
                                                                    supabase,
                                                                    site: site.context,
                                                                    organisationId:
                                                                      view.organisationId,
                                                                    membershipId:
                                                                      view.membershipId,
                                                                    proposal:
                                                                      record_proposal,
                                                                    userTexts: [
                                                                      message,
                                                                    ],
                                                                  },
                                                                )
                                                              : record_proposal.type ===
                                                                  "suggestion.create_action"
                                                                ? await prepareWorkspaceSuggestionAction(
                                                                    {
                                                                      supabase,
                                                                      site: site.context,
                                                                      organisationId:
                                                                        view.organisationId,
                                                                      membershipId:
                                                                        view.membershipId,
                                                                      proposal:
                                                                        record_proposal,
                                                                      userTexts:
                                                                        [
                                                                          message,
                                                                        ],
                                                                    },
                                                                  )
                                                                : record_proposal.type ===
                                                                    "suggestion.create_project"
                                                                  ? await prepareWorkspaceSuggestionProject(
                                                                      {
                                                                        supabase,
                                                                        site: site.context,
                                                                        organisationId:
                                                                          view.organisationId,
                                                                        membershipId:
                                                                          view.membershipId,
                                                                        proposal:
                                                                          record_proposal,
                                                                        userTexts:
                                                                          [
                                                                            message,
                                                                          ],
                                                                      },
                                                                    )
                                                                  : record_proposal.type ===
                                                                      "suggestion.implement"
                                                                    ? await prepareWorkspaceSuggestionImplement(
                                                                        {
                                                                          supabase,
                                                                          site: site.context,
                                                                          organisationId:
                                                                            view.organisationId,
                                                                          membershipId:
                                                                            view.membershipId,
                                                                          proposal:
                                                                            record_proposal,
                                                                          userTexts:
                                                                            [
                                                                              ...conversationHistory
                                                                                .filter(
                                                                                  (
                                                                                    m,
                                                                                  ) =>
                                                                                    m.role ===
                                                                                    "user",
                                                                                )
                                                                                .map(
                                                                                  (
                                                                                    m,
                                                                                  ) =>
                                                                                    m.content,
                                                                                ),
                                                                              message,
                                                                            ],
                                                                        },
                                                                      )
                                                                    : record_proposal.type ===
                                                                        "suggestion.review"
                                                                      ? await prepareWorkspaceSuggestionReview(
                                                                          {
                                                                            supabase,
                                                                            site: site.context,
                                                                            organisationId:
                                                                              view.organisationId,
                                                                            membershipId:
                                                                              view.membershipId,
                                                                            proposal:
                                                                              record_proposal,
                                                                            userTexts:
                                                                              [
                                                                                ...conversationHistory
                                                                                  .filter(
                                                                                    (
                                                                                      m,
                                                                                    ) =>
                                                                                      m.role ===
                                                                                      "user",
                                                                                  )
                                                                                  .map(
                                                                                    (
                                                                                      m,
                                                                                    ) =>
                                                                                      m.content,
                                                                                  ),
                                                                                message,
                                                                              ],
                                                                          },
                                                                        )
                                                                      : record_proposal.type ===
                                                                          "schedule.update"
                                                                        ? await prepareWorkspaceScheduleUpdate(
                                                                            {
                                                                              supabase,
                                                                              site: site.context,
                                                                              organisationId:
                                                                                view.organisationId,
                                                                              membershipId:
                                                                                view.membershipId,
                                                                              proposal:
                                                                                record_proposal,
                                                                            },
                                                                          )
                                                                        : record_proposal.type ===
                                                                            "schedule.create"
                                                                          ? await prepareWorkspaceScheduleCreate(
                                                                              {
                                                                                supabase,
                                                                                site: site.context,
                                                                                organisationId:
                                                                                  view.organisationId,
                                                                                membershipId:
                                                                                  view.membershipId,
                                                                                proposal:
                                                                                  record_proposal,
                                                                              },
                                                                            )
                                                                          : record_proposal.type ===
                                                                              "action.update"
                                                                            ? await prepareWorkspaceActionUpdate(
                                                                                {
                                                                                  supabase,
                                                                                  site: site.context,
                                                                                  organisationId:
                                                                                    view.organisationId,
                                                                                  membershipId:
                                                                                    view.membershipId,
                                                                                  proposal:
                                                                                    record_proposal,
                                                                                },
                                                                              )
                                                                            : record_proposal.type ===
                                                                                "unit.update"
                                                                              ? await prepareWorkspaceUnitUpdate(
                                                                                  {
                                                                                    supabase,
                                                                                    site: site.context,
                                                                                    organisationId:
                                                                                      view.organisationId,
                                                                                    proposal:
                                                                                      record_proposal,
                                                                                  },
                                                                                )
                                                                              : record_proposal.type ===
                                                                                  "unit.create"
                                                                                ? await prepareWorkspaceUnitProposal(
                                                                                    {
                                                                                      supabase,
                                                                                      site: site.context,
                                                                                      organisationId:
                                                                                        view.organisationId,
                                                                                      proposal:
                                                                                        record_proposal,
                                                                                    },
                                                                                  )
                                                                                : (() => {
                                                                                    const validated =
                                                                                      validateWorkspaceRecordProposal(
                                                                                        record_proposal,
                                                                                        formOptions,
                                                                                      );
                                                                                    if (
                                                                                      !validated.ok
                                                                                    )
                                                                                      return validated;
                                                                                    const suggestion =
                                                                                      record_proposal.type ===
                                                                                      "suggestion.create";
                                                                                    return {
                                                                                      ok: true as const,
                                                                                      codes:
                                                                                        undefined,
                                                                                      preview:
                                                                                        {
                                                                                          title:
                                                                                            "Review new " +
                                                                                            (suggestion
                                                                                              ? "suggestion"
                                                                                              : "action"),
                                                                                          target:
                                                                                            suggestion
                                                                                              ? "Suggestions"
                                                                                              : "Actions",
                                                                                          changes:
                                                                                            validated.rows,
                                                                                        },
                                                                                    };
                                                                                  })();
          if (!valid.ok) {
            if (
              isWorkspaceProjectMeasurementProposal(record_proposal) &&
              pendingMeasurementFollowup === "note" &&
              pendingMeasurement?.approvalPending &&
              valid.message ===
                "Notes on measurements are added on the CI Project page. The pending measurement has no note."
            ) {
              pendingMeasurementWrites.set(
                projectTurnKey(result.assistantMessageId),
                pendingMeasurement,
              );
              return direct(valid.message);
            }
            if (
              valid.message === "OK, I won't make that change." &&
              (isWorkspaceCiProjectBenefitProposal(record_proposal) ||
                isWorkspaceProjectLifecycleProposal(record_proposal) ||
                isWorkspaceBenefitLifecycleProposal(record_proposal) ||
                isWorkspaceProjectCharterProposal(record_proposal) ||
                isWorkspaceTrainingParticipantProposal(record_proposal) ||
                isWorkspaceProjectMeasurementProposal(record_proposal) ||
                isWorkspaceProjectMetricProposal(record_proposal) ||
                isWorkspaceFiveSAuditProposal(record_proposal) ||
                isWorkspaceGembaWalkProposal(record_proposal) ||
                record_proposal.type.startsWith("problem_solving."))
            ) {
              // A verified withdrawal ends this request, even if the model
              // returned its own question or proposal on the same turn.
              return direct(valid.message);
            }
            if (
              isWorkspaceLeanMaturityProposal(record_proposal) &&
              valid.message === cancelMessage
            ) {
              return direct(cancelMessage);
            }
            notes.push(valid.message);
            if ("questionCard" in valid && valid.questionCard) {
              const verifiedQuestion = parseWorkspaceQuestionCard(
                valid.questionCard,
              );
              if (verifiedQuestion) {
                envelope.question_card = verifiedQuestion;
                if (isWorkspaceLeanMaturityProposal(record_proposal))
                  rememberMaturityCard(
                    resolved.sessionId,
                    result.assistantMessageId,
                    verifiedQuestion.questions[0]!.prompt,
                  );
              }
            }
            if ("href" in valid && typeof valid.href === "string") {
              const labels: Record<string, string> = {
                "/platform/actions": "Open actions",
                "/platform/schedule": "Open schedules",
                "/platform/5s": "Open 5S audits",
                "/platform/5s/setup": "Set up 5S",
                "/platform/gemba": "Open Gemba walks",
                "/platform/gemba/setup": "Set up Gemba",
                "/platform/5s/standards": "Open 5S standards",
                "/platform/gemba/definitions": "Open Gemba definitions",
                "/platform/settings/structure": "Open organisation structure",
                "/platform/suggestions/review": "Open Suggestion review",
                "/platform/suggestions/programmes":
                  "Open Suggestion programmes",
                "/platform/settings/people": "Open people settings",
                "/platform/maturity/models": "Open Maturity frameworks",
                "/platform/maturity/assessments/new":
                  "Start a Maturity assessment",
                "/platform/maturity/assessments": "Open Maturity assessments",
                "/platform/skills/setup": "Open Skills setup",
                "/platform/training/setup": "Open Training setup",
                "/platform/problem-solving/new":
                  "Open new Problem Solving case",
                "/platform/projects": "Open CI Projects",
                "/platform/projects/new": "Open new CI Project",
                "/platform/projects/methodologies": "Open CI methodologies",
              };
              const maturityDetail =
                isWorkspaceLeanMaturityProposal(record_proposal) &&
                /^\/platform\/(?:maturity\/assessments|actions)\/[a-f0-9-]{36}$/i.test(
                  valid.href,
                );
              const gembaWalkDetail =
                isWorkspaceGembaWalkProposal(record_proposal) &&
                /^\/platform\/gemba\/walks\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const methodologyProposal =
                record_proposal.type === "ci_methodology_starter.publish";
              const methodologyEditor =
                methodologyProposal &&
                /^\/platform\/projects\/methodologies\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const scheduleDetail =
                (record_proposal.type === "schedule.create" ||
                  record_proposal.type === "schedule.update") &&
                /^\/platform\/schedule\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const suggestionDetail =
                (record_proposal.type === "suggestion.review" ||
                  record_proposal.type === "suggestion.implement" ||
                  record_proposal.type === "suggestion.create_project" ||
                  record_proposal.type === "suggestion.create_action") &&
                /^\/platform\/suggestions\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const linkedProjectDetail =
                (isWorkspaceProjectCharterProposal(record_proposal) ||
                  isWorkspaceTrainingParticipantProposal(record_proposal) ||
                  isWorkspaceProjectMeasurementProposal(record_proposal) ||
                  isWorkspaceProjectMetricProposal(record_proposal) ||
                  record_proposal.type === "suggestion.create_project" ||
                  record_proposal.type === "project.create_benefit" ||
                  record_proposal.type === "project.create_action") &&
                /^\/platform\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const linkedActionDetail =
                record_proposal.type === "suggestion.create_action" &&
                /^\/platform\/actions\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
                  valid.href,
                );
              const permittedRoute = gembaWalkDetail
                ? "/platform/gemba"
                : linkedActionDetail
                  ? "/platform/actions"
                  : linkedProjectDetail
                    ? "/platform/projects"
                    : suggestionDetail
                      ? "/platform/suggestions/review"
                      : scheduleDetail
                        ? "/platform/schedule"
                        : methodologyEditor
                          ? "/platform/projects/methodologies"
                          : valid.href;
              const label = maturityDetail
                ? valid.href.includes("/actions/")
                  ? "Open action"
                  : "Open Maturity assessment"
                : gembaWalkDetail
                  ? "Open Gemba walk"
                  : linkedActionDetail
                    ? "Open action"
                    : linkedProjectDetail
                      ? "Open CI Project"
                      : suggestionDetail
                        ? "Open suggestion"
                        : scheduleDetail
                          ? "Open schedule"
                          : methodologyEditor
                            ? "Open CI methodology editor"
                            : labels[valid.href];
              if (
                label &&
                (!(
                  gembaWalkDetail ||
                  isWorkspaceDraftProposal(record_proposal) ||
                  methodologyProposal ||
                  record_proposal.type === "unit.create" ||
                  record_proposal.type === "unit.update" ||
                  record_proposal.type === "action.update" ||
                  record_proposal.type === "schedule.create" ||
                  record_proposal.type === "schedule.update" ||
                  record_proposal.type === "suggestion.review" ||
                  record_proposal.type === "suggestion.implement" ||
                  record_proposal.type === "suggestion.create_project" ||
                  record_proposal.type === "suggestion.create_action" ||
                  record_proposal.type === "project.create_benefit" ||
                  record_proposal.type === "project.create_action"
                ) ||
                  workspaceReplyRoutes?.some(
                    (route) => route.route === permittedRoute,
                  ))
              )
                envelope.suggested_next_step = { label, route: valid.href };
            }
          } else {
            if ("notice" in valid && valid.notice) notes.push(valid.notice);
            if (
              isWorkspaceDraftProposal(record_proposal) &&
              "href" in valid &&
              valid.href === "/platform/projects/methodologies" &&
              workspaceReplyRoutes?.some((route) => route.route === valid.href)
            )
              envelope.suggested_next_step = {
                label: "Open CI methodologies",
                route: valid.href,
              };
            const turnId = result.assistantMessageId;
            const proposalKey = workspaceProposalKey(turnId);
            const token = signWorkspaceApproval(
              {
                proposal:
                  "proposal" in valid ? valid.proposal : record_proposal,
                turnId,
                sessionId: resolved.sessionId,
                proposalKey,
                organisationId: view.organisationId,
                membershipId: view.membershipId,
                siteUnitId,
                siteMode: site.context.mode,
              },
              "trainingParticipantPlan" in valid &&
                valid.trainingParticipantPlan
                ? { trainingParticipantPlan: valid.trainingParticipantPlan }
                : "ciProjectMeasurementPlan" in valid &&
                    valid.ciProjectMeasurementPlan
                  ? { ciProjectMeasurementPlan: valid.ciProjectMeasurementPlan }
                  : "ciProjectMetricPlan" in valid && valid.ciProjectMetricPlan
                    ? { ciProjectMetricPlan: valid.ciProjectMetricPlan }
                    : "ciProjectCharterPlan" in valid &&
                        valid.ciProjectCharterPlan
                      ? { ciProjectCharterPlan: valid.ciProjectCharterPlan }
                      : "benefitLifecyclePlan" in valid &&
                          valid.benefitLifecyclePlan
                        ? { benefitLifecyclePlan: valid.benefitLifecyclePlan }
                        : "ciProjectLifecyclePlan" in valid &&
                            valid.ciProjectLifecyclePlan
                          ? {
                              ciProjectLifecyclePlan:
                                valid.ciProjectLifecyclePlan,
                            }
                          : "ciProjectBenefitPlan" in valid &&
                              valid.ciProjectBenefitPlan
                            ? {
                                ciProjectBenefitPlan:
                                  valid.ciProjectBenefitPlan,
                              }
                            : "leanMaturityPlan" in valid &&
                                valid.leanMaturityPlan
                              ? { leanMaturityPlan: valid.leanMaturityPlan }
                              : "gembaWalkPlan" in valid && valid.gembaWalkPlan
                                ? { gembaWalkPlan: valid.gembaWalkPlan }
                                : "fiveSAuditPlan" in valid &&
                                    valid.fiveSAuditPlan
                                  ? { fiveSAuditPlan: valid.fiveSAuditPlan }
                                  : "caseSustainClosurePlan" in valid &&
                                      valid.caseSustainClosurePlan
                                    ? {
                                        caseSustainClosurePlan:
                                          valid.caseSustainClosurePlan,
                                      }
                                    : "causeCountermeasureDecisionPlan" in
                                          valid &&
                                        valid.causeCountermeasureDecisionPlan
                                      ? {
                                          causeCountermeasureDecisionPlan:
                                            valid.causeCountermeasureDecisionPlan,
                                        }
                                      : "hypothesisTestPlan" in valid &&
                                          valid.hypothesisTestPlan
                                        ? {
                                            hypothesisTestPlan:
                                              valid.hypothesisTestPlan,
                                          }
                                        : "caseActivationPlan" in valid &&
                                            valid.caseActivationPlan
                                          ? {
                                              caseActivationPlan:
                                                valid.caseActivationPlan,
                                            }
                                          : "hypothesisPlan" in valid &&
                                              valid.hypothesisPlan
                                            ? {
                                                hypothesisPlan:
                                                  valid.hypothesisPlan,
                                              }
                                            : "stageMovePlan" in valid &&
                                                valid.stageMovePlan
                                              ? {
                                                  stageMovePlan:
                                                    valid.stageMovePlan,
                                                }
                                              : "problemSolvingActionPlan" in
                                                    valid &&
                                                  valid.problemSolvingActionPlan
                                                ? {
                                                    problemSolvingActionPlan:
                                                      valid.problemSolvingActionPlan,
                                                  }
                                                : "countermeasurePlan" in
                                                      valid &&
                                                    valid.countermeasurePlan
                                                  ? {
                                                      countermeasurePlan:
                                                        valid.countermeasurePlan,
                                                    }
                                                  : "currentConditionItemPlan" in
                                                        valid &&
                                                      valid.currentConditionItemPlan
                                                    ? {
                                                        currentConditionItemPlan:
                                                          valid.currentConditionItemPlan,
                                                      }
                                                    : "containmentPlan" in
                                                          valid &&
                                                        valid.containmentPlan
                                                      ? {
                                                          containmentPlan:
                                                            valid.containmentPlan,
                                                        }
                                                      : "standaloneBenefitPlan" in
                                                            valid &&
                                                          valid.standaloneBenefitPlan
                                                        ? {
                                                            standaloneBenefitPlan:
                                                              valid.standaloneBenefitPlan,
                                                          }
                                                        : "projectActionPlan" in
                                                              valid &&
                                                            valid.projectActionPlan
                                                          ? {
                                                              projectActionPlan:
                                                                valid.projectActionPlan,
                                                            }
                                                          : "projectBenefitPlan" in
                                                                valid &&
                                                              valid.projectBenefitPlan
                                                            ? {
                                                                projectBenefitPlan:
                                                                  valid.projectBenefitPlan,
                                                              }
                                                            : "suggestionActionPlan" in
                                                                  valid &&
                                                                valid.suggestionActionPlan
                                                              ? {
                                                                  suggestionActionPlan:
                                                                    valid.suggestionActionPlan,
                                                                }
                                                              : "suggestionProjectPlan" in
                                                                    valid &&
                                                                  valid.suggestionProjectPlan
                                                                ? {
                                                                    suggestionProjectPlan:
                                                                      valid.suggestionProjectPlan,
                                                                  }
                                                                : "suggestionImplementPlan" in
                                                                      valid &&
                                                                    valid.suggestionImplementPlan
                                                                  ? {
                                                                      suggestionImplementPlan:
                                                                        valid.suggestionImplementPlan,
                                                                    }
                                                                  : "recognitionAwardPlan" in
                                                                        valid &&
                                                                      valid.recognitionAwardPlan
                                                                    ? {
                                                                        recognitionAwardPlan:
                                                                          valid.recognitionAwardPlan,
                                                                      }
                                                                    : "suggestionReviewPlan" in
                                                                          valid &&
                                                                        valid.suggestionReviewPlan
                                                                      ? {
                                                                          suggestionReviewPlan:
                                                                            valid.suggestionReviewPlan,
                                                                        }
                                                                      : "scheduleUpdatePlan" in
                                                                            valid &&
                                                                          valid.scheduleUpdatePlan
                                                                        ? {
                                                                            scheduleUpdatePlan:
                                                                              valid.scheduleUpdatePlan,
                                                                          }
                                                                        : "scheduleCreatePlan" in
                                                                              valid &&
                                                                            valid.scheduleCreatePlan
                                                                          ? {
                                                                              scheduleCreatePlan:
                                                                                valid.scheduleCreatePlan,
                                                                            }
                                                                          : "actionUpdatePlan" in
                                                                                valid &&
                                                                              valid.actionUpdatePlan
                                                                            ? {
                                                                                actionUpdatePlan:
                                                                                  valid.actionUpdatePlan,
                                                                              }
                                                                            : "unitUpdatePlan" in
                                                                                  valid &&
                                                                                valid.unitUpdatePlan
                                                                              ? {
                                                                                  unitUpdatePlan:
                                                                                    valid.unitUpdatePlan,
                                                                                }
                                                                              : "unitPlan" in
                                                                                    valid &&
                                                                                  valid.unitPlan
                                                                                ? {
                                                                                    unitPlan:
                                                                                      valid.unitPlan,
                                                                                  }
                                                                                : "plan" in
                                                                                    valid
                                                                                  ? {
                                                                                      setupPlan:
                                                                                        valid.plan,
                                                                                    }
                                                                                  : "codes" in
                                                                                        valid &&
                                                                                      valid.codes
                                                                                    ? {
                                                                                        unitCodes:
                                                                                          valid.codes,
                                                                                      }
                                                                                    : undefined,
            );
            if (token) {
              if (
                isWorkspaceProjectMeasurementProposal(record_proposal) &&
                pendingMeasurement?.approvalPending
              )
                notes.push(
                  "The new measurement proposal replaces your previous proposal.",
                );
              if (isWorkspaceLeanMaturityProposal(record_proposal))
                envelope.message =
                  "Review this Maturity change before approving.";
              if (
                hasAttachments &&
                record_proposal.type === "problem_solving_case.create"
              ) {
                notes.push(
                  "The photo or file was analysed for this turn only and is not saved as evidence. After creating the draft, you can upload evidence on the Problem Solving case page.",
                );
              }
              envelope.record_proposal =
                "proposal" in valid ? valid.proposal : record_proposal;
              recordApproval = {
                token,
                turnId,
                proposalKey,
                preview: valid.preview,
              };
            } else {
              notes.push(
                "Approval is unavailable here. You can still create the record from its form.",
              );
            }
          }
        }
      }
      if (notes.length)
        envelope.message = [envelope.message, ...notes].join("\n\n");
      envelope.permission_note = distinctWorkspacePermissionNote(
        envelope.message,
        envelope.permission_note,
      );
    }

    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      (requestedTrainingWrite || pendingTrainingAction)
    )
      pendingTrainingWrites.set(projectTurnKey(result.assistantMessageId), {
        operation: trainingOperation,
        ...(selectedTrainingTexts
          ? { selectedTexts: selectedTrainingTexts }
          : {}),
        awaiting: envelope.question_card?.questions[0]?.field_key ?? null,
        until: Date.now() + 30 * 60 * 1000,
        ...(recordApproval
          ? { approvalTurnId: result.assistantMessageId }
          : {}),
      });
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      (requestedMeasurementWrite || pendingMeasurementAction)
    ) {
      pendingMeasurementWrites.set(projectTurnKey(result.assistantMessageId), {
        awaiting: envelope.question_card?.questions[0]?.field_key ?? null,
        approvalPending:
          !!recordApproval || pendingMeasurement?.approvalPending === true,
        ...(recordApproval
          ? { approvalTurnId: result.assistantMessageId }
          : pendingMeasurement?.approvalTurnId
            ? { approvalTurnId: pendingMeasurement.approvalTurnId }
            : {}),
        until: Date.now() + 30 * 60 * 1000,
      });
    } else if (
      pendingMeasurement?.approvalPending &&
      requestedMeasurementWrite &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !recordApproval &&
      !envelope.question_card &&
      !envelope.record_proposal
    ) {
      pendingMeasurementWrites.set(
        projectTurnKey(result.assistantMessageId),
        pendingMeasurement,
      );
    }
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      (requestedMetricWrite || pendingMetricAction)
    ) {
      pendingMetricWrites.set(projectTurnKey(result.assistantMessageId), {
        awaiting: envelope.question_card?.questions[0]?.field_key ?? null,
        until: Date.now() + 30 * 60 * 1000,
      });
    }
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      (requestedCharterWrite || pendingCharterAction)
    ) {
      pendingCharterWrites.set(projectTurnKey(result.assistantMessageId), {
        awaiting: envelope.question_card?.questions[0]?.field_key ?? null,
        until: Date.now() + 30 * 60 * 1000,
      });
    }
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      !requestedCharterWrite &&
      !requestedTrainingWrite &&
      !requestedMeasurementWrite &&
      !requestedMetricWrite &&
      (requestedBenefitWrite || pendingBenefitAction)
    ) {
      pendingProjectWrites.delete(projectTurnKey(result.assistantMessageId));
      pendingBenefitWrites.set(projectTurnKey(result.assistantMessageId), {
        operation: (requestedBenefitWrite || pendingBenefitAction)!,
        until: Date.now() + 30 * 60 * 1000,
      });
    } else if (
      pendingBenefit &&
      dedicatedWorkspace &&
      !hasAttachments &&
      !requestedProjectWrite &&
      !envelope.record_proposal &&
      !envelope.question_card &&
      !recordApproval
    ) {
      pendingBenefitWrites.set(
        projectTurnKey(result.assistantMessageId),
        pendingBenefit,
      );
    }
    if (
      dedicatedWorkspace &&
      !hasAttachments &&
      (recordApproval || envelope.question_card) &&
      (requestedProjectWrite || pendingLifecycleAction)
    ) {
      pendingBenefitWrites.delete(projectTurnKey(result.assistantMessageId));
      pendingProjectWrites.set(projectTurnKey(result.assistantMessageId), {
        ...(selectedTeamTexts && envelope.question_card?.questions[0]?.prompt
          ? {
              teamTexts: selectedTeamTexts,
              teamPrompt: envelope.question_card.questions[0].prompt,
            }
          : {}),
        operation: (requestedProjectWrite || pendingLifecycleAction)!,
        awaitingOutcome: !!envelope.question_card?.questions.some(
          (q) => q.field_key === "project_outcome_summary",
        ),
        until: Date.now() + 30 * 60 * 1000,
      });
    }
    return {
      ok: true,
      sessionId: resolved.sessionId,
      envelope,
      ...(recordApproval ? { recordApproval } : {}),
      modelClass: dedicatedWorkspace ? "economy" : "standard",
      externalSources: result.externalSources,
      ...(dedicatedWorkspace ? { usedWebSearch: result.usedWebSearch } : {}),
    };
  } catch (error) {
    const capDenial = leanAiCostCapDenial(error);
    if (capDenial) return capDenial;
    if (
      input.pathname === "/platform/leanai" &&
      error instanceof Error &&
      error.message === LEANAI_TERMINAL_ATTEMPT_MESSAGE
    ) {
      return {
        ok: false,
        reason: "provider_error",
        message: LEANAI_TERMINAL_ATTEMPT_MESSAGE,
      };
    }
    const messageText = hasAttachments
      ? "LeanAI could not complete this attachment reply. Please try again."
      : error instanceof Error
        ? error.message
        : "LeanAI could not complete this reply.";
    return {
      ok: false,
      reason: mapCoachRpcError(messageText),
      message: messageText,
    };
  }
}

/** Explicit click only. Never called by the assistant or by a provider tool. */
export async function applyLeanAiProposalAction(input: {
  proposal: unknown;
  sessionId: string;
  turnId: string;
  proposalKey: string;
  approvalToken: string;
  draftSuggestionId?: string;
  draftRetryToken?: string;
  unitRetryToken?: string;
  setupRetryToken?: string;
  expectedWorkspaceScope: WorkspaceExpectedScope;
}) {
  try {
    const supabase = await createServerSupabaseClient();
    const eligibility = await assessCoachAiEligibility(supabase);
    if (!eligibility.ok)
      return { ok: false, message: eligibility.message } as const;
    const [view, snapshot, site, trial] = await Promise.all([
      loadLeanAiAssistantView({ pathname: "/platform/leanai" }),
      loadLeanAiContextualSnapshot(),
      loadActiveSiteContext(),
      loadCurrentOrganisationTrial(),
    ]);
    if (!view?.conversationAvailable)
      return {
        ok: false,
        message: "LeanAI is not available in this workspace.",
      } as const;
    const scope = input.expectedWorkspaceScope;
    const siteUnitId =
      site.context.mode === "site" ? site.context.activeSiteId : null;
    if (
      !scope ||
      view.site.mode !== site.context.mode ||
      (site.context.mode === "site" && !siteUnitId) ||
      scope.siteMode !== site.context.mode ||
      scope.siteUnitId !== siteUnitId ||
      scope.organisationId !== view.organisationId ||
      scope.membershipId !== view.membershipId ||
      snapshot.journey.organisationId !== view.organisationId ||
      snapshot.journey.membershipId !== view.membershipId
    )
      return workspaceScopeChanged();
    if (trial.active && trial.readOnly)
      return {
        ok: false,
        message: "This trial workspace is read-only.",
      } as const;

    // For approval only read the already-created session. Do not create a
    // canonical session to validate a client-supplied ID.
    if (
      typeof input.sessionId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(input.sessionId)
    )
      return {
        ok: false,
        message: "This LeanAI conversation is no longer available.",
      } as const;
    const { data: detail, error } = await supabase.rpc(
      "get_ai_session_detail",
      { target_ai_session_id: input.sessionId },
    );
    if (!error && sessionSiteDiffers(detail, siteUnitId))
      return workspaceScopeChanged();
    if (
      error ||
      !trustedAssistantConversation(
        detail,
        input.sessionId,
        null,
        siteUnitId,
      ) ||
      !sessionBelongsToMember(detail, view.membershipId)
    )
      return {
        ok: false,
        message: "This LeanAI conversation is no longer available.",
      } as const;

    const applied = await applyValidatedWorkspaceProposal({
      sessionDetail: detail,
      input,
      supabase,
      site: site.context,
      organisationId: view.organisationId,
      membershipId: view.membershipId,
    });
    // A successfully recorded measurement is no longer awaiting approval.
    // Clear only the matching card, not a later replacement or another thread.
    if (
      applied.ok &&
      (applied.recordType === "training_participant_added" ||
        applied.recordType === "training_participant_removed")
    ) {
      for (const [key, pending] of pendingTrainingWrites) {
        const [org, member, session, siteId] = JSON.parse(key) as string[];
        if (
          org === view.organisationId &&
          member === view.membershipId &&
          session === input.sessionId &&
          siteId === siteUnitId &&
          pending.approvalTurnId === input.turnId
        )
          pendingTrainingWrites.delete(key);
      }
    }
    if (applied.ok && applied.recordType === "project_measurement_recorded") {
      for (const [key, pending] of pendingMeasurementWrites) {
        const [org, member, session, siteId] = JSON.parse(key) as string[];
        if (
          org === view.organisationId &&
          member === view.membershipId &&
          session === input.sessionId &&
          siteId === siteUnitId &&
          pending.approvalTurnId === input.turnId
        )
          pendingMeasurementWrites.delete(key);
      }
    }
    return applied;
  } catch {
    return {
      ok: false,
      message:
        "LeanAI could not complete the approval. Check the workspace before trying again.",
    } as const;
  }
}
