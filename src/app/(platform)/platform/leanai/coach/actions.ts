"use server";

import { leanAiCostCapDenial } from "@/modules/billing/leanai-cost-cap-denial";
import { randomUUID } from "node:crypto";

import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { planModuleForLeanAiCoachModule } from "@/modules/billing/leanai-coach-plan-gate";
import { assembleCoachExplainContext } from "@/modules/leanai-context/coach/context-assembly";
import { readTrustedCoachConversation } from "@/modules/leanai-context/coach/session-validation";
import {
  assessCoachAiEligibility,
  mapCoachRpcError,
  type CoachAiDenialReason,
} from "@/modules/leanai-context/coach/eligibility";
import { leanAiInterventionByKey } from "@/modules/leanai-context/interventions/catalogue";
import { loadLeanAiInterventionPermissions } from "@/modules/leanai-context/interventions/load";
import type {
  LeanAiCoachSurface,
  LeanAiInterventionCandidate,
} from "@/modules/leanai-context/interventions/types";
import { loadLeanAiContextualSnapshot } from "@/modules/leanai-context/queries";
import { isSiteUnitType } from "@/modules/organisation/site-semantics";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { loadCurrentOrganisationIdentity } from "@/modules/organisations/context";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { runCoachAiTurn } from "@/platform/ai/coach-orchestrator";
import type { CoachEnvelope } from "@/platform/ai/types";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";

const MAX_FOLLOW_UP_TURNS = 6;
const MAX_FOLLOW_UP_CHARS = 2000;
const MAX_COACH_SITE_NAMES = 10;

async function loadCoachSiteNames(
  supabase: SupabaseClient<Database>,
): Promise<string[]> {
  const { data, error } = await supabase
    .from("organisation_units")
    .select("name, unit_type, status")
    .eq("status", "active");
  if (error) {
    return [];
  }
  return (data ?? [])
    .filter((unit) => isSiteUnitType(unit.unit_type))
    .map((unit) => unit.name)
    .slice(0, MAX_COACH_SITE_NAMES);
}

export type CoachExplainResult =
  | {
      ok: true;
      source: "ai";
      sessionId: string;
      envelope: CoachEnvelope;
      modelClass: "economy";
    }
  | {
      ok: false;
      source: "static";
      reason: CoachAiDenialReason;
      message: string;
    };

export async function explainLeanAiCoachIntervention(input: {
  interventionKey: string;
  surface: LeanAiCoachSurface;
  sessionId?: string | null;
  followUp?: string | null;
  idempotencyKey?: string;
}): Promise<CoachExplainResult> {
  const followUp = input.followUp?.trim() ?? "";
  if (followUp.length > MAX_FOLLOW_UP_CHARS) {
    return {
      ok: false,
      source: "static",
      reason: "provider_error",
      message: "Please ask a shorter follow-up.",
    };
  }
  try {
    const supabase = await createServerSupabaseClient();
    const eligibility = await assessCoachAiEligibility(supabase);
    if (!eligibility.ok) {
      return {
        ok: false,
        source: "static",
        reason: eligibility.reason,
        message: eligibility.message,
      };
    }

    const definition = leanAiInterventionByKey(input.interventionKey);
    if (!definition) {
      return {
        ok: false,
        source: "static",
        reason: "provider_error",
        message: "That setup recommendation is no longer available.",
      };
    }

    const coachPlanModule = planModuleForLeanAiCoachModule(
      definition.moduleKey,
    );
    if (coachPlanModule) {
      const moduleGate = await assertPlanModuleWrite(coachPlanModule);
      if (!moduleGate.ok) {
        return {
          ok: false,
          source: "static",
          reason: "permission_denied",
          message: moduleGate.error,
        };
      }
    }

    const [snapshot, permissions, organisation] = await Promise.all([
      loadLeanAiContextualSnapshot(),
      loadLeanAiInterventionPermissions(),
      loadCurrentOrganisationIdentity(),
    ]);
    if (
      !organisation ||
      organisation.organisationId !== snapshot.journey.organisationId
    ) {
      return {
        ok: false,
        source: "static",
        reason: "permission_denied",
        message: "The workspace organisation changed. Reload LeanAI.",
      };
    }

    const readinessItem = snapshot.readiness.items.find(
      (item) => item.key === definition.readinessKey,
    );
    const recommendation: LeanAiInterventionCandidate = {
      key: definition.key,
      moduleKey: definition.moduleKey,
      readinessKey: definition.readinessKey,
      status: readinessItem?.status ?? "not_started",
      priority: definition.priority,
      title: definition.title,
      body: definition.body,
      explain: definition.explain,
      primaryCtaLabel: definition.primaryCtaLabel,
      targetRoute: definition.targetRoute,
      snoozeMinutes: definition.snoozeMinutes,
      organisationId: snapshot.journey.organisationId,
    };

    const leanAiItem = snapshot.readiness.items.find(
      (item) => item.key === "lean_ai",
    );
    if (
      leanAiItem?.reasonCode === "lean_ai_disabled" ||
      leanAiItem?.supportingMetrics.organisation_enabled === false
    ) {
      return {
        ok: false,
        source: "static",
        reason: "organisation_ai_disabled",
        message: "LeanAI is turned off for this organisation.",
      };
    }
    if (
      leanAiItem?.reasonCode === "lean_ai_no_permission" ||
      leanAiItem?.supportingMetrics.current_user_can_use === false
    ) {
      return {
        ok: false,
        source: "static",
        reason: "permission_denied",
        message: "You do not have permission to use LeanAI.",
      };
    }

    const { context, provenanceHash } = assembleCoachExplainContext({
      snapshot,
      recommendation,
      permissions,
      surface: input.surface,
      canUseAi: true,
      organisationName: organisation.organisationName,
      webSearchEnabled: false,
      multiSiteIntent: organisation.multiSiteIntent,
      siteNames: await loadCoachSiteNames(supabase),
      trial: await loadCurrentOrganisationTrial(),
    });

    // The browser cannot select which AI conversation receives a Coach turn.
    // Always resolve the canonical, creator-bound Coach session on the server,
    // scoped to the active site so a thread cannot cross sites.
    const site = await loadActiveSiteContext();
    const siteUnitId =
      site.context.mode === "site" ? site.context.activeSiteId : null;
    const { data: sessionId, error: sessionError } = await supabase.rpc(
      "create_ai_coach_session",
      {
        target_module_key: definition.moduleKey,
        target_intervention_key: definition.key,
        ...(siteUnitId ? { target_site_unit_id: siteUnitId } : {}),
        target_title: definition.title,
        target_context_contract_version: context.contractVersion,
      },
    );

    if (sessionError || !sessionId) {
      return {
        ok: false,
        source: "static",
        reason: mapCoachRpcError(sessionError?.message ?? ""),
        message:
          sessionError?.message ??
          "LeanAI could not start a Coach conversation.",
      };
    }

    if (input.sessionId && input.sessionId !== String(sessionId)) {
      return {
        ok: false,
        source: "static",
        reason: "permission_denied",
        message:
          "This Coach conversation is no longer available. Reopen Explain.",
      };
    }

    const { data: detail, error: detailError } = await supabase.rpc(
      "get_ai_session_detail",
      { target_ai_session_id: sessionId },
    );
    if (detailError) {
      throw detailError;
    }
    const trustedHistory = readTrustedCoachConversation(detail, {
      sessionId: String(sessionId),
      moduleKey: definition.moduleKey,
      interventionKey: definition.key,
      siteUnitId,
    });
    if (!trustedHistory) {
      return {
        ok: false,
        source: "static",
        reason: "permission_denied",
        message: "The Coach session could not be verified.",
      };
    }
    if (trustedHistory.priorTurnCount >= MAX_FOLLOW_UP_TURNS) {
      return {
        ok: false,
        source: "static",
        reason: "usage_limit",
        message: "This Coach conversation has reached its six-turn limit.",
      };
    }
    const conversationHistory = trustedHistory.conversationHistory;

    const userMessage = followUp
      ? followUp
      : `Explain this LeanAI Coach recommendation for the ${definition.moduleKey} module. Intervention: ${definition.key}.`;

    const result = await runCoachAiTurn({
      supabase,
      sessionId: String(sessionId),
      task: followUp ? "explain_follow_up" : "explain",
      userMessage,
      idempotencyKey: input.idempotencyKey ?? randomUUID(),
      conversationHistory,
      context,
      provenanceHash,
    });

    return {
      ok: true,
      source: "ai",
      sessionId: String(sessionId),
      envelope: result.envelope,
      modelClass: "economy",
    };
  } catch (error) {
    const capDenial = leanAiCostCapDenial(error);
    if (capDenial) return { ...capDenial, source: "static" };
    const message =
      error instanceof Error
        ? error.message
        : "LeanAI could not complete this explanation.";
    return {
      ok: false,
      source: "static",
      reason: mapCoachRpcError(message),
      message,
    };
  }
}
