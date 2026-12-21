import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  assessmentPermission,
  loadSiteAssessmentFrameworks,
  safeFrameworkLabel,
  type SiteAssessmentType,
} from "@/modules/leanai-context/workspace/maturity-assessment-options";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { WorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

export const MATURITY_ASSESSMENTS_HREF = "/platform/maturity/assessments";
const newHref = MATURITY_ASSESSMENTS_HREF + "/new";
export type MaturityAssessmentSetupPlan = {
  type: "maturity_assessment.start";
  assessmentType: SiteAssessmentType;
  modelVersionId: string;
  frameworkLabel: string;
  unitId: string;
  scopeType: "site";
  leadAssessor: "actor" | null;
};

const fail = (message: string, href = newHref) => ({
  ok: false as const,
  message,
  href,
});
const changed = () =>
  fail("This setup plan changed. Request a new proposal before approving.");
export async function findExistingSiteAssessments(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  site: ActiveSiteContext,
  retryRecordId?: string,
) {
  const scope = await resolveActiveSiteScope(supabase, site, organisationId);
  if (!site.activeSiteId || !scope.unitIds?.length)
    throw new Error("Site scope unavailable");
  const query = supabase
    .from("maturity_assessments")
    .select(
      "id,model_version_id,unit_id,site_unit_id,assessment_type,assessment_scope_type,created_by_membership_id,created_at,started_at",
    )
    .eq("organisation_id", organisationId)
    .or(
      `site_unit_id.eq.${site.activeSiteId},and(site_unit_id.is.null,unit_id.in.(${scope.unitIds.join(",")}))`,
    )
    .order("id");
  const result = await (
    retryRecordId ? query.eq("id", retryRecordId) : query
  ).limit(2);
  if (result.error || !result.data) throw new Error("Assessments unavailable");
  return result.data;
}
type AssessmentRow = Awaited<
  ReturnType<typeof findExistingSiteAssessments>
>[number];
export function isMatchingStartedAssessment(
  row: AssessmentRow,
  plan: MaturityAssessmentSetupPlan,
  membershipId: string,
  preparedAfter: number,
  retryRecordId?: string,
) {
  const started = Date.parse(row.started_at ?? row.created_at);
  return (
    !!membershipId &&
    row.created_by_membership_id === membershipId &&
    row.unit_id === plan.unitId &&
    (row.site_unit_id === plan.unitId || row.site_unit_id === null) &&
    row.model_version_id === plan.modelVersionId &&
    row.assessment_type === plan.assessmentType &&
    row.assessment_scope_type === "site" &&
    Number.isFinite(started) &&
    started >= preparedAfter &&
    (!retryRecordId || row.id === retryRecordId)
  );
}

export async function prepareMaturityAssessmentProposal({
  supabase,
  organisationId,
  site,
  proposal,
  approvedPlan,
  retryRecordId,
  membershipId,
  preparedAfter,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  site: ActiveSiteContext;
  proposal: WorkspaceSetupProposal;
  approvedPlan?: MaturityAssessmentSetupPlan;
  retryRecordId?: string;
  membershipId?: string;
  preparedAfter?: number;
}) {
  const selected =
    site.mode === "site" && site.sites.find((s) => s.id === site.activeSiteId);
  if (!selected)
    return fail(
      "Choose a specific site before starting a Maturity assessment in chat.",
    );
  const entitlement = await assertPlanModuleWrite("maturity");
  if (!entitlement.ok) return fail(entitlement.error);
  const type = proposal.setup.name;
  if (
    proposal.type !== "maturity_assessment.start" ||
    (type !== "self" && type !== "formal")
  )
    return changed();
  if (
    !(await currentMemberHasScopedPermission(
      assessmentPermission(type),
      selected.id,
    ))
  )
    return fail(
      "You do not have permission to start this type of Maturity assessment at the selected site.",
    );
  if (!(await currentMemberHasScopedPermission("maturity.read", selected.id)))
    return fail(
      "Maturity read access at the site is required to verify that an assessment does not already exist.",
    );
  const versions = await loadSiteAssessmentFrameworks(supabase, organisationId);
  if (!versions.length)
    return fail(
      "Publish an organisation Maturity framework that allows site assessments first.",
      "/platform/maturity/models",
    );
  const requested = proposal.setup.names?.[0];
  const matches = requested
    ? versions.filter((v) => v.label === requested)
    : versions;
  if (
    matches.length !== 1 ||
    !matches[0] ||
    !safeFrameworkLabel(matches[0].label)
  )
    return fail(
      "Choose an unambiguous published Maturity framework from the assessment form.",
    );
  const framework = matches[0];
  const entities = await supabase.rpc(
    "list_maturity_assessment_scope_entities",
    {
      target_model_version_id: framework.id,
      target_scope_type: "site",
    },
  );
  if (entities.error || !entities.data?.some((e) => e.unit_id === selected.id))
    return fail(
      "The selected site is not eligible for this Maturity framework.",
    );
  const plan: MaturityAssessmentSetupPlan = {
    type: "maturity_assessment.start",
    assessmentType: type,
    modelVersionId: framework.id,
    frameworkLabel: framework.label,
    unitId: selected.id,
    scopeType: "site",
    leadAssessor: type === "formal" ? "actor" : null,
  };
  if (approvedPlan && JSON.stringify(approvedPlan) !== JSON.stringify(plan))
    return changed();
  if (retryRecordId && !approvedPlan) return changed();
  const existing = await findExistingSiteAssessments(
    supabase,
    organisationId,
    site,
    retryRecordId,
  );
  const recovered =
    approvedPlan &&
    membershipId &&
    preparedAfter !== undefined &&
    existing.length === 1 &&
    isMatchingStartedAssessment(
      existing[0]!,
      plan,
      membershipId,
      preparedAfter,
      retryRecordId,
    )
      ? existing[0]!.id
      : undefined;
  if ((existing.length || retryRecordId) && !recovered)
    return fail(
      retryRecordId
        ? "The saved assessment could not be verified. Open Maturity assessments to check it."
        : "A Maturity assessment already exists at this site.",
      MATURITY_ASSESSMENTS_HREF,
    );
  return {
    ok: true as const,
    plan,
    ...(recovered ? { recoveredAssessmentId: recovered } : {}),
    preview: {
      title: "Review site Maturity assessment",
      target: "Maturity assessments",
      changes: [
        { label: "Site", value: selected.name },
        {
          label: "Framework",
          value: `${framework.name} (Version ${framework.version})`,
        },
        {
          label: "Assessment type",
          value: type === "self" ? "Self assessment" : "Formal assessment",
        },
        { label: "Scope", value: "Site" },
        {
          label: "Lead assessor",
          value: type === "formal" ? "You" : "Not applicable",
        },
        { label: "Result", value: "Assessment started (in progress)" },
      ],
    },
  };
}
