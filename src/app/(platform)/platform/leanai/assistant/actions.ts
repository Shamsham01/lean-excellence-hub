"use server";

import { randomUUID } from "node:crypto";

import {
  LEANAI_ASSISTANT_HISTORY_WINDOW,
  LEANAI_ASSISTANT_INTERVENTION_KEY,
  LEANAI_ASSISTANT_MAX_MESSAGE_CHARS,
  LEANAI_ASSISTANT_MAX_TURNS,
  LEANAI_ASSISTANT_MODULE_KEY,
  LEANAI_PAGE_CONTEXT_CONTRACT_VERSION,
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
import { loadLeanAiWorkspaceKnowledge } from "@/modules/leanai-context/workspace/knowledge-snapshot";
import { loadLeanAiContextualSnapshot } from "@/modules/leanai-context/queries";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { runCoachAiTurn } from "@/platform/ai/coach-orchestrator";
import type { CoachEnvelope } from "@/platform/ai/types";
import { createServerSupabaseClient } from "@/platform/supabase/server";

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

export type AssistantChatResult =
  | {
      ok: true;
      sessionId: string;
      envelope: CoachEnvelope;
      modelClass: "economy" | "standard";
      usedWebSearch?: boolean;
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

export async function sendLeanAiAssistantMessageAction(input: {
  pathname: string;
  search?: string;
  message: string;
  sessionId?: string | null;
  idempotencyKey?: string;
  conversationStartedAt?: string;
  webSearchRequested?: boolean;
  expectedWorkspaceScope?: {
    organisationId: string;
    membershipId: string;
    siteUnitId: string | null;
    siteMode?: string;
  };
}): Promise<AssistantChatResult> {
  const message = input.message.trim();
  if (!message) {
    return {
      ok: false,
      reason: "provider_error",
      message: "Ask LeanAI a question first.",
    };
  }
  if (message.length > LEANAI_ASSISTANT_MAX_MESSAGE_CHARS) {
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

    const [trial, workspaceKnowledge] = await Promise.all([
      loadCurrentOrganisationTrial(),
      dedicatedWorkspace
        ? loadLeanAiWorkspaceKnowledge({
            supabase,
            site: site.context,
            organisationId: view.organisationId,
          })
        : undefined,
    ]);
    const identity = parseAssistantRoute(input.pathname, input.search);
    const recommendation = syntheticWorkspaceRecommendation(view);
    const { context, provenanceHash } = assembleCoachExplainContext({
      snapshot,
      recommendation,
      permissions,
      surface: identity.surface,
      canUseAi: true,
      organisationName: view.organisation.name,
      webSearchEnabled: view.capabilities.webSearchEnabled,
      page: coachPageContextFromView(view),
      contractVersion: dedicatedWorkspace
        ? WORKSPACE_ASSISTANT_CONTEXT_CONTRACT_VERSION
        : COACH_ASSISTANT_CONTEXT_CONTRACT_VERSION,
      trial,
      ...(workspaceKnowledge ? { workspaceKnowledge } : {}),
      ...(dedicatedWorkspace
        ? {
            workspaceProductKnowledge: selectWorkspaceProductKnowledge(message),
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
          input.webSearchRequested === true
        : view.capabilities.webSearchEnabled,
      ...(dedicatedWorkspace ? { workspaceDrafts: true } : {}),
    });

    return {
      ok: true,
      sessionId: resolved.sessionId,
      envelope: result.envelope,
      modelClass: dedicatedWorkspace ? "economy" : "standard",
      externalSources: result.externalSources,
      ...(dedicatedWorkspace ? { usedWebSearch: result.usedWebSearch } : {}),
    };
  } catch (error) {
    const messageText =
      error instanceof Error
        ? error.message
        : "LeanAI could not complete this reply.";
    return {
      ok: false,
      reason: mapCoachRpcError(messageText),
      message: messageText,
    };
  }
}
