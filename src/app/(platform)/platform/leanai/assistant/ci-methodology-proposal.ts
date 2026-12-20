import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  getCiMethodologyStarter,
  type CiMethodologyStarterKey,
} from "@/modules/leanai-context/workspace/ci-methodology-starters";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { WorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

export const CI_METHODOLOGY_HREF = "/platform/projects/methodologies";

type Phase = {
  phase_key: string;
  title: string;
  display_order: number;
};

export type CiMethodologySetupPlan = {
  type: "ci_methodology_starter.publish";
  code: CiMethodologyStarterKey;
  name: string;
  phases: Phase[];
  methodologyId: string | null;
  versionId: string | null;
  existingPhaseKeys: string[];
  published: boolean;
};

const fail = (message: string, href = CI_METHODOLOGY_HREF) => ({
  ok: false as const,
  message,
  href,
});
const changed = () =>
  fail("This setup plan changed. Request a new proposal before approving.");

async function allRows<T>(
  load: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    const result = await load(from, from + 499);
    if (result.error || !result.data)
      throw result.error ?? new Error("Missing methodology rows");
    rows.push(...result.data);
    if (result.data.length < 500) return rows;
  }
}

function matchesPhase(expected: Phase, actual: Phase) {
  return (
    expected.phase_key === actual.phase_key &&
    expected.title === actual.title &&
    expected.display_order === actual.display_order
  );
}

export async function prepareCiMethodologyProposal({
  supabase,
  organisationId,
  site,
  proposal,
  approvedPlan,
  retryRecordId,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  site: ActiveSiteContext;
  proposal: WorkspaceSetupProposal;
  approvedPlan?: CiMethodologySetupPlan;
  retryRecordId?: string;
}) {
  if (
    site.mode !== "site" ||
    !site.activeSiteId ||
    !site.sites.some(({ id }) => id === site.activeSiteId)
  )
    return fail(
      "Choose a specific site before setting up a CI methodology in chat.",
    );
  const entitlement = await assertPlanModuleWrite("projects");
  if (!entitlement.ok) return fail(entitlement.error);
  if (!(await currentMemberHasScopedPermission("projects.manage", null)))
    return fail(
      "Organisation-wide Projects management permission is required to publish a methodology.",
    );

  const starter = getCiMethodologyStarter(proposal.setup.name);
  if (!starter || proposal.type !== "ci_methodology_starter.publish")
    return changed();
  const phases = starter.phases.map((title, index) => ({
    phase_key: `${starter.code}-${index + 1}`,
    title,
    display_order: index + 1,
  }));
  if (
    approvedPlan &&
    (approvedPlan.code !== starter.code ||
      JSON.stringify(approvedPlan.phases) !== JSON.stringify(phases) ||
      approvedPlan.published)
  )
    return changed();
  if (
    retryRecordId &&
    (!approvedPlan ||
      (approvedPlan.methodologyId &&
        approvedPlan.methodologyId !== retryRecordId))
  )
    return changed();

  const [methodologies, versions] = await Promise.all([
    allRows((from, to) =>
      supabase
        .from("ci_project_methodologies")
        .select("id,name,code,status")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
    allRows((from, to) =>
      supabase
        .from("ci_project_methodology_versions")
        .select("id,methodology_id,version_number,status,published_at")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
  ]);

  if (
    versions.some(
      (v) => v.status === "published" && v.methodology_id !== retryRecordId,
    )
  )
    return fail("A published CI methodology already exists.");

  const matching = methodologies.find((row) => row.code === starter.code);
  if (retryRecordId && matching?.id !== retryRecordId) return changed();
  if (!matching) {
    const otherDraft = methodologies.find((row) => {
      const ownVersions = versions.filter((v) => v.methodology_id === row.id);
      return (
        ownVersions.some((v) => v.status === "draft") &&
        !ownVersions.some((v) => v.published_at || v.status !== "draft")
      );
    });
    if (otherDraft)
      return fail(
        "Another unpublished CI methodology draft already exists. Finish it or choose its starter instead.",
        `${CI_METHODOLOGY_HREF}/${otherDraft.id}`,
      );
  }

  let versionId: string | null = null;
  let existingPhaseKeys: string[] = [];
  let published = false;
  if (matching) {
    const editor = `${CI_METHODOLOGY_HREF}/${matching.id}`;
    const ownVersions = versions.filter(
      (v) => v.methodology_id === matching.id,
    );
    const version = ownVersions[0];
    if (
      matching.status !== "active" ||
      ownVersions.length !== 1 ||
      !version ||
      version.version_number !== 1 ||
      (version.status !== "draft" &&
        !(retryRecordId && version.status === "published")) ||
      (version.status === "draft" && version.published_at !== null)
    )
      return fail(
        "The existing methodology is inactive or is not an unpublished version 1 draft of this starter. Review it in the methodology editor.",
        editor,
      );

    const existing = await allRows((from, to) =>
      supabase
        .from("ci_project_methodology_phases")
        .select("phase_key,title,display_order")
        .eq("organisation_id", organisationId)
        .eq("methodology_version_id", version.id)
        .order("display_order")
        .range(from, to),
    );
    if (
      existing.some((row) => !phases.some((phase) => matchesPhase(phase, row)))
    )
      return fail(
        "The existing methodology draft has phases that conflict with this starter. Review it in the methodology editor.",
        editor,
      );

    published = version.status === "published";
    if (published && existing.length !== phases.length)
      return fail(
        "The published methodology does not match the starter. Review it in the methodology editor.",
        editor,
      );
    versionId = version.id;
    existingPhaseKeys = existing.map(({ phase_key }) => phase_key);
  }

  const plan: CiMethodologySetupPlan = {
    type: "ci_methodology_starter.publish",
    code: starter.code,
    name: matching?.name ?? starter.name,
    phases,
    methodologyId: matching?.id ?? null,
    versionId,
    existingPhaseKeys,
    published,
  };
  if (approvedPlan) {
    if (retryRecordId) {
      if (
        approvedPlan.name !== plan.name ||
        (approvedPlan.versionId && approvedPlan.versionId !== plan.versionId) ||
        !approvedPlan.existingPhaseKeys.every((key) =>
          plan.existingPhaseKeys.includes(key),
        )
      )
        return changed();
    } else if (JSON.stringify(approvedPlan) !== JSON.stringify(plan))
      return changed();
  }
  return {
    ok: true as const,
    plan,
    preview: {
      title: "Review CI methodology starter",
      target: "CI project methodologies",
      changes: [
        { label: "Scope", value: "Organisation-wide (shared across sites)" },
        { label: "Starter", value: starter.name },
        { label: "Code", value: starter.code },
        { label: "Phases", value: starter.phases.join(" → ") },
        ...(matching
          ? [{ label: "Existing draft", value: matching.name }]
          : []),
        {
          label: "Result",
          value: matching
            ? "Complete and publish existing draft"
            : "Created and published",
        },
      ],
    },
  };
}
