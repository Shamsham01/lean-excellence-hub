import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  loadShopfloorTemplates,
  shopfloorModule,
  type ShopfloorKind,
} from "@/modules/leanai-context/workspace/shopfloor-start-options";
import { findResumableGembaWalkId } from "@/modules/operational/gemba-active-walks";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { WorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

export type ShopfloorStartType = "five_s_audit.start" | "gemba_walk.start";
type ShopfloorPlanFields = {
  templateId: string;
  templateVersionId: string;
  templateLabel: string;
  unitId: string;
  unitLabel: string;
  siteId: string;
  occurrenceId: null;
  resumeWalkId?: string;
};
export type ShopfloorStartPlan = {
  [T in ShopfloorStartType]: ShopfloorPlanFields & { type: T };
}[ShopfloorStartType];
export const isShopfloorStart = (type: string): type is ShopfloorStartType =>
  type === "five_s_audit.start" || type === "gemba_walk.start";
export const shopfloorKind = (type: ShopfloorStartType): ShopfloorKind =>
  type === "five_s_audit.start" ? "fiveS" : "gemba";
export const shopfloorHref = (type: ShopfloorStartType) =>
  type === "five_s_audit.start" ? "/platform/5s" : "/platform/gemba";
type Client = SupabaseClient<Database>;

// Match only the authenticated actor, exact version and unit, unscheduled record,
// selected site (legacy null site stamp is allowed), and signed preparation window.
export async function findStartedShopfloorRecords(
  supabase: Client,
  organisationId: string,
  plan: ShopfloorStartPlan,
  membershipId: string,
  preparedAfter: number,
  retryRecordId?: string,
) {
  const since = new Date(preparedAfter).toISOString();
  const base =
    plan.type === "five_s_audit.start"
      ? supabase
          .from("five_s_audits")
          .select("id")
          .eq("standard_version_id", plan.templateVersionId)
      : supabase
          .from("gemba_walks")
          .select("id")
          .eq("definition_version_id", plan.templateVersionId);
  const query = base
    .eq("organisation_id", organisationId)
    .eq("unit_id", plan.unitId)
    .or(`site_unit_id.eq.${plan.siteId},site_unit_id.is.null`)
    .eq("created_by_membership_id", membershipId)
    .is("schedule_occurrence_id", null)
    .or(
      `started_at.gte.${since},and(started_at.is.null,created_at.gte.${since})`,
    );
  const result = await (
    retryRecordId ? query.eq("id", retryRecordId) : query
  ).limit(2);
  if (result.error || !result.data)
    throw new Error("Start verification unavailable");
  return result.data;
}
export async function prepareShopfloorStartProposal({
  supabase,
  organisationId,
  site,
  proposal,
  approvedPlan,
  retryRecordId,
  membershipId,
  preparedAfter,
}: {
  supabase: Client;
  organisationId: string;
  site: ActiveSiteContext;
  proposal: WorkspaceSetupProposal;
  approvedPlan?: ShopfloorStartPlan;
  retryRecordId?: string;
  membershipId?: string;
  preparedAfter?: number;
}) {
  if (!isShopfloorStart(proposal.type))
    throw new Error("Invalid shop-floor proposal");
  const type = proposal.type;
  const kind = shopfloorKind(type);
  const fiveS = kind === "fiveS";
  const href = shopfloorHref(type);
  const noun = fiveS ? "5S audit" : "Gemba walk";
  const templateNoun = fiveS ? "5S standard" : "Gemba definition";
  const fail = (message: string, route = href) => ({
    ok: false as const,
    message,
    href: route,
  });
  const changed = () =>
    fail("This setup plan changed. Request a new proposal before approving.");
  const selected =
    site.mode === "site" && site.sites.find((s) => s.id === site.activeSiteId);
  if (!selected)
    return fail(`Choose a specific site before starting a ${noun} in chat.`);
  const entitlement = await assertPlanModuleWrite(shopfloorModule(kind));
  if (!entitlement.ok) return fail(entitlement.error);
  if (
    !(await currentMemberHasScopedPermission(
      shopfloorModule(kind) + ".read",
      selected.id,
    ))
  )
    return fail(
      `Read access at this site is required to verify a ${noun} start.`,
    );
  const templates = await loadShopfloorTemplates(
    supabase,
    organisationId,
    site,
    kind,
  );
  if (!templates.length)
    return fail(
      `No published ${templateNoun} applies to this site that you have permission to start. Set up ${fiveS ? "5S" : "Gemba"} first or check your permissions.`,
      href + "/setup",
    );
  const matches =
    proposal.setup.name === null
      ? templates
      : templates.filter((t) => t.label === proposal.setup.name);
  if (matches.length !== 1 || !matches[0])
    return fail(`Choose an unambiguous published ${templateNoun}.`);
  const template = matches[0];
  if (
    proposal.setup.areas !== null &&
    (!Array.isArray(proposal.setup.areas) || proposal.setup.areas.length !== 1)
  )
    return changed();
  const requested = proposal.setup.areas?.[0];
  const units = requested
    ? template.units.filter((u) => u.name === requested)
    : template.units;
  if (units.length !== 1 || !units[0])
    return fail(
      requested
        ? `That area is not covered by this ${templateNoun}, is ambiguous, or you do not have permission to start there.`
        : `Choose one applicable unit for this ${templateNoun}.`,
    );
  const unit = units[0];
  const resumeWalkId = fiveS
    ? null
    : await findResumableGembaWalkId(supabase, template.id, unit.id);
  const plan: ShopfloorStartPlan = {
    type,
    templateId: template.id,
    templateVersionId: template.versionId,
    templateLabel: template.label,
    unitId: unit.id,
    unitLabel: unit.name,
    siteId: selected.id,
    occurrenceId: null,
    ...(resumeWalkId ? { resumeWalkId } : {}),
  };
  let recoveredShopfloorId: string | undefined;
  if (retryRecordId && !approvedPlan) return changed();
  if (approvedPlan) {
    const { resumeWalkId: previousResume, ...previous } = approvedPlan;
    const { resumeWalkId: currentResume, ...current } = plan;
    if (JSON.stringify(previous) !== JSON.stringify(current)) return changed();
    if (previousResume) {
      if (
        currentResume !== previousResume ||
        (retryRecordId && retryRecordId !== previousResume)
      )
        return changed();
    } else {
      if (!membershipId || preparedAfter === undefined) return changed();
      const rows = await findStartedShopfloorRecords(
        supabase,
        organisationId,
        plan,
        membershipId,
        preparedAfter,
        retryRecordId,
      );
      if (rows.length > 1 || (retryRecordId && rows.length !== 1))
        return fail(
          `The saved ${noun} could not be verified. Open the activity page before trying again.`,
        );
      recoveredShopfloorId = rows[0]?.id;
      if (currentResume && currentResume !== recoveredShopfloorId)
        return changed();
      // Retain the originally signed plan for recovery of a newly created walk.
      if (recoveredShopfloorId) delete plan.resumeWalkId;
    }
  }
  return {
    ok: true as const,
    plan,
    ...(recoveredShopfloorId ? { recoveredShopfloorId } : {}),
    preview: {
      title: fiveS ? "Review 5S audit start" : "Review Gemba walk start",
      target: fiveS ? "5S audits" : "Gemba walks",
      changes: [
        { label: "Site", value: selected.name },
        { label: fiveS ? "Standard" : "Definition", value: template.label },
        { label: "Unit", value: unit.name },
        {
          label: fiveS ? "Auditor" : "Walk leader",
          value: resumeWalkId ? "Existing walk leader" : "You",
        },
        {
          label: "Result",
          value: resumeWalkId
            ? "Existing Gemba walk resumed"
            : fiveS
              ? "5S audit started (in progress)"
              : "Gemba walk started (in progress)",
        },
      ],
    },
  };
}
