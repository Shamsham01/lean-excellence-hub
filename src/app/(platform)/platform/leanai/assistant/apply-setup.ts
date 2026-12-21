import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  buildFiveSQuickStartDefinition,
  LEH_WORKPLACE_5S_STARTING_THRESHOLD,
  requireCanonicalFiveSTemplate,
} from "@/modules/5s/templates";
import {
  buildGembaQuickStartDefinition,
  requireCanonicalGembaTemplate,
} from "@/modules/gemba/templates";
import { toSuggestionCatalogErrorMessage } from "@/modules/suggestions/customer-errors";
import type { SetupWorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import type { Json } from "@/platform/supabase/database.types";

import { applyShopfloorStart } from "./apply-shopfloor-start";
import { isShopfloorStart, shopfloorHref } from "./shopfloor-start-proposal";
import { applyMaturityAssessment } from "./apply-maturity-assessment";
import { applyCiMethodology } from "./apply-ci-methodology";
import { applyWorkspaceSetup6B } from "./apply-setup-6b";
import type { ApplyWorkspaceProposalResult, Created } from "./apply-proposal";
import {
  prepareWorkspaceSetupProposal,
  type SetupPlan,
} from "./setup-proposal";

const uuid = z.string().uuid();
const programmeHref = "/platform/suggestions/programmes";
const fiveSHref = "/platform/5s/standards";
const gembaHref = "/platform/gemba/definitions";
const fiveSStarter = "LEH Workplace 5S Standard";
const gembaStarter = "LEH Operational Gemba Walk";

function refresh(href: string) {
  for (const path of new Set([
    "/platform",
    "/platform/setup",
    "/platform/leanai",
    "/platform/suggestions/new",
    "/platform/5s",
    "/platform/gemba",
    programmeHref,
    fiveSHref,
    gembaHref,
    href,
  ]))
    revalidatePath(path);
}

export async function applyWorkspaceSetup({
  supabase,
  site,
  organisationId,
  proposal,
  approvedPlan,
  retryRecordId,
  membershipId,
  preparedAfter,
  rememberDraft,
  signRetry,
}: Pick<
  Parameters<typeof prepareWorkspaceSetupProposal>[0],
  "supabase" | "site" | "organisationId"
> & {
  proposal: SetupWorkspaceRecordProposal;
  approvedPlan: SetupPlan;
  retryRecordId?: string | undefined;
  membershipId?: string;
  preparedAfter?: number;
  rememberDraft: (id: string) => void;
  signRetry: (id: string) => string | null;
}): Promise<ApplyWorkspaceProposalResult> {
  const prepared = await prepareWorkspaceSetupProposal({
    supabase,
    site,
    organisationId,
    proposal,
    approvedPlan,
    ...(retryRecordId ? { retryRecordId } : {}),
    ...(membershipId ? { membershipId } : {}),
    ...(preparedAfter !== undefined ? { preparedAfter } : {}),
  });
  if (!prepared.ok)
    return {
      ok: false,
      message: prepared.message,
      ...(isShopfloorStart(proposal.type)
        ? { shopfloorHref: shopfloorHref(proposal.type) }
        : {}),
      ...(proposal.type === "maturity_assessment.start" &&
      prepared.href === "/platform/maturity/assessments"
        ? { assessmentHref: prepared.href }
        : {}),
    };
  const plan = prepared.plan;
  if (plan.type !== approvedPlan.type)
    return { ok: false, message: "The setup changed. Request a new proposal." };

  if (plan.type === "five_s_audit.start" || plan.type === "gemba_walk.start") {
    if (!membershipId || preparedAfter === undefined)
      return { ok: false, message: "Request a new audit or walk proposal." };
    return applyShopfloorStart({
      supabase,
      organisationId,
      plan,
      membershipId,
      preparedAfter,
      rememberDraft,
      signRetry,
      ...(prepared.recoveredShopfloorId
        ? { recoveredShopfloorId: prepared.recoveredShopfloorId }
        : {}),
    });
  }
  if (plan.type === "maturity_assessment.start") {
    if (!membershipId || preparedAfter === undefined)
      return { ok: false, message: "Request a new assessment proposal." };
    return applyMaturityAssessment({
      supabase,
      organisationId,
      site,
      plan,
      membershipId,
      preparedAfter,
      rememberDraft,
      signRetry,
      ...(prepared.recoveredAssessmentId
        ? { recoveredAssessmentId: prepared.recoveredAssessmentId }
        : {}),
    });
  }
  if (plan.type === "ci_methodology_starter.publish") {
    if (approvedPlan.type !== plan.type)
      return {
        ok: false,
        message: "The setup changed. Request a new proposal.",
      };
    return applyCiMethodology({
      supabase,
      organisationId,
      site,
      proposal,
      approvedPlan,
      plan,
      rememberDraft,
      signRetry,
    });
  }

  if (
    plan.type === "people_invitation.send" ||
    plan.type === "maturity_quick_start.publish" ||
    plan.type === "skills_quick_start.draft" ||
    plan.type === "training_quick_start.publish"
  ) {
    return applyWorkspaceSetup6B({
      supabase,
      organisationId,
      plan,
      definition: prepared.definition,
      retryRecordId,
      rememberDraft,
      signRetry,
    });
  }

  if (
    plan.type === "suggestion_categories.create" &&
    approvedPlan.type === plan.type
  ) {
    const made: string[] = [];
    let firstId: string | undefined;
    for (const entry of plan.entries) {
      const result = await supabase
        .rpc("create_suggestion_category", {
          target_name: entry.name,
          target_code: entry.code,
        })
        .then(
          (response) => response,
          (error: unknown) => ({ data: null, error }),
        );
      if (result.error || !result.data) {
        if (made.length) refresh(programmeHref);
        const fallback = "The category could not be created.";
        const reason = toSuggestionCatalogErrorMessage(result.error, fallback);
        return {
          ok: false,
          message: `${made.length ? `Created: ${made.join(", ")}. ` : ""}Stopped at “${entry.name}”. ${reason} Retry to skip completed categories.`,
        };
      }
      firstId ??= result.data;
      made.push(entry.name);
    }
    if (!firstId) {
      const first = approvedPlan.entries[0];
      const existing =
        first &&
        (await supabase
          .from("suggestion_categories")
          .select("id")
          .eq("organisation_id", organisationId)
          .eq("code", first.code)
          .eq("status", "active")
          .maybeSingle());
      if (!existing || existing.error || !existing.data)
        return {
          ok: false,
          message: "The setup changed. Request a new proposal.",
        };
      firstId = existing.data.id;
    }
    if (made.length) refresh(programmeHref);
    return {
      ok: true,
      recordType: "suggestion_categories",
      id: firstId,
      label: approvedPlan.entries.map(({ name }) => name).join(", "),
      href: programmeHref,
      ...(made.length ? {} : { alreadyCreated: true }),
    };
  }

  let recordId = retryRecordId;
  const failedDraft = () => {
    const token = recordId && signRetry(recordId);
    return {
      ok: false as const,
      message:
        "The draft was created but could not be published. Retry to publish the same draft.",
      ...(token ? { setupRetryToken: token } : {}),
    };
  };
  if (!recordId) {
    if (plan.type === "suggestion_categories.create")
      return {
        ok: false,
        message: "The setup changed. Request a new proposal.",
      };
    const result = await (async () => {
      if (plan.type === "suggestion_programme.publish")
        return supabase.rpc("create_suggestion_programme_draft", {
          target_name: plan.name,
          target_code: plan.code,
        });
      if (plan.type === "five_s_quick_start.publish") {
        const template = requireCanonicalFiveSTemplate(
          "leh-workplace-5s-standard",
        );
        return supabase.rpc("create_five_s_standard_draft_from_definition", {
          target_declared_template_key: template.key,
          target_definition: buildFiveSQuickStartDefinition(
            template,
            plan.threshold ?? LEH_WORKPLACE_5S_STARTING_THRESHOLD,
          ) as unknown as Json,
          target_unit_ids: plan.unitIds,
        });
      }
      const template = requireCanonicalGembaTemplate(
        "leh-operational-gemba-walk",
      );
      return supabase.rpc("create_gemba_definition_draft_from_definition", {
        target_declared_template_key: template.key,
        target_definition: buildGembaQuickStartDefinition(
          template,
        ) as unknown as Json,
        target_unit_ids: plan.unitIds,
      });
    })();
    if (result.error || !result.data || !uuid.safeParse(result.data).success) {
      const fallback = "The setup draft could not be saved.";
      return {
        ok: false,
        message:
          plan.type === "suggestion_programme.publish"
            ? toSuggestionCatalogErrorMessage(result.error, fallback)
            : fallback,
      };
    }
    recordId = result.data;
    rememberDraft(recordId);
  }

  const sameAreas = (rows: { unit_id: string }[], unitIds: string[]) =>
    JSON.stringify(rows.map(({ unit_id }) => unit_id).sort()) ===
    JSON.stringify([...unitIds].sort());

  let result: Created;
  try {
    switch (plan.type) {
      case "suggestion_programme.publish": {
        const version = await supabase
          .from("suggestion_programme_versions")
          .select("id,applicable_unit_id")
          .eq("organisation_id", organisationId)
          .eq("programme_id", recordId)
          .eq("version_number", 1)
          .eq("lifecycle", "draft")
          .single();
        if (
          version.error ||
          !version.data ||
          version.data.applicable_unit_id !== null
        )
          return failedDraft();
        if (plan.reviewTargetDays !== null) {
          const updated = await supabase
            .from("suggestion_programme_versions")
            .update({ review_target_days: plan.reviewTargetDays })
            .eq("organisation_id", organisationId)
            .eq("programme_id", recordId)
            .eq("id", version.data.id)
            .eq("lifecycle", "draft")
            .select("id")
            .single();
          if (updated.error || !updated.data) return failedDraft();
        }
        const published = await supabase.rpc(
          "publish_suggestion_programme_version",
          { target_programme_version_id: version.data.id },
        );
        if (published.error) return failedDraft();
        result = {
          ok: true,
          recordType: "suggestion_programme",
          id: recordId,
          label: plan.name,
          href: programmeHref,
        };
        break;
      }
      case "five_s_quick_start.publish": {
        const [version, areas] = await Promise.all([
          supabase
            .from("five_s_standard_versions")
            .select("id,target_threshold_percent")
            .eq("organisation_id", organisationId)
            .eq("standard_id", recordId)
            .eq("status", "draft")
            .eq("version_number", 1)
            .single(),
          supabase
            .from("five_s_standard_applicable_units")
            .select("unit_id")
            .eq("organisation_id", organisationId)
            .eq("standard_id", recordId),
        ]);
        if (
          version.error ||
          !version.data ||
          areas.error ||
          !areas.data ||
          version.data.target_threshold_percent !==
            (plan.threshold ?? LEH_WORKPLACE_5S_STARTING_THRESHOLD) ||
          !sameAreas(areas.data, plan.unitIds)
        )
          return failedDraft();
        const published = await supabase.rpc(
          "publish_five_s_standard_version",
          { target_standard_version_id: version.data.id },
        );
        if (published.error) return failedDraft();
        result = {
          ok: true,
          recordType: "five_s_standard",
          id: recordId,
          label: fiveSStarter,
          href: `${fiveSHref}/${recordId}`,
        };
        break;
      }
      case "gemba_quick_start.publish": {
        const [version, areas] = await Promise.all([
          supabase
            .from("gemba_definition_versions")
            .select("id")
            .eq("organisation_id", organisationId)
            .eq("definition_id", recordId)
            .eq("status", "draft")
            .eq("version_number", 1)
            .single(),
          supabase
            .from("gemba_definition_applicable_units")
            .select("unit_id")
            .eq("organisation_id", organisationId)
            .eq("definition_id", recordId),
        ]);
        if (
          version.error ||
          !version.data ||
          areas.error ||
          !areas.data ||
          !sameAreas(areas.data, plan.unitIds)
        )
          return failedDraft();
        const published = await supabase.rpc(
          "publish_gemba_definition_version",
          { target_definition_version_id: version.data.id },
        );
        if (published.error) return failedDraft();
        result = {
          ok: true,
          recordType: "gemba_definition",
          id: recordId,
          label: gembaStarter,
          href: `${gembaHref}/${recordId}`,
        };
        break;
      }
      default:
        return { ok: false, message: "This setup proposal is invalid." };
    }
  } catch {
    return failedDraft();
  }
  refresh(result.href);
  return result;
}
