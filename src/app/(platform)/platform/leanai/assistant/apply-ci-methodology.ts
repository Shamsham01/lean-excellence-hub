import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ApplyWorkspaceProposalResult } from "./apply-proposal";
import {
  CI_METHODOLOGY_HREF,
  prepareCiMethodologyProposal,
  type CiMethodologySetupPlan,
} from "./ci-methodology-proposal";

function refresh(href: string) {
  for (const path of [
    CI_METHODOLOGY_HREF,
    "/platform/projects/new",
    "/platform/projects",
    "/platform/setup",
    "/platform/leanai",
    href,
  ])
    revalidatePath(path);
}

/** All writes are dispatched by the existing setup approval and receipt guards. */
export async function applyCiMethodology({
  supabase,
  organisationId,
  site,
  proposal,
  approvedPlan,
  plan,
  rememberDraft,
  signRetry,
}: Omit<
  Parameters<typeof prepareCiMethodologyProposal>[0],
  "approvedPlan" | "retryRecordId"
> & {
  approvedPlan: CiMethodologySetupPlan;
  plan: CiMethodologySetupPlan;
  rememberDraft: (id: string) => void;
  signRetry: (id: string) => string | null;
}): Promise<ApplyWorkspaceProposalResult> {
  let recordId = plan.methodologyId;
  // A signed retry or a verified existing draft is the only way to reuse an id.
  if (recordId) rememberDraft(recordId);
  const failedDraft = () => {
    const token = recordId && signRetry(recordId);
    if (recordId) refresh(`${CI_METHODOLOGY_HREF}/${recordId}`);
    return {
      ok: false as const,
      message:
        "The methodology draft could not be completed and published. Retry to finish the same draft.",
      ...(token ? { setupRetryToken: token } : {}),
    };
  };
  const success = (id: string, alreadyCreated = false) => {
    const href = `${CI_METHODOLOGY_HREF}/${id}`;
    refresh(href);
    return {
      ok: true as const,
      recordType: "ci_project_methodology" as const,
      id,
      label: plan.name,
      href,
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    };
  };

  if (plan.published && recordId) return success(recordId, true);

  try {
    if (!recordId) {
      const created = await supabase.rpc(
        "create_ci_project_methodology_draft",
        {
          target_name: plan.name,
          target_code: plan.code,
        },
      );
      if (
        created.error ||
        !created.data ||
        !z.string().uuid().safeParse(created.data).success
      )
        return {
          ok: false,
          message:
            "The CI methodology draft could not be created. Request a fresh proposal to check for an existing draft.",
        };
      recordId = created.data;
      rememberDraft(recordId);
      const fresh = await prepareCiMethodologyProposal({
        supabase,
        organisationId,
        site,
        proposal,
        approvedPlan,
        retryRecordId: recordId,
      });
      if (!fresh.ok) return failedDraft();
      plan = fresh.plan;
    }

    if (plan.published) return success(recordId, true);
    if (!plan.versionId) return failedDraft();
    for (const phase of plan.phases) {
      if (plan.existingPhaseKeys.includes(phase.phase_key)) continue;
      const added = await supabase.rpc("add_ci_project_methodology_phase", {
        target_methodology_version_id: plan.versionId,
        target_phase_key: phase.phase_key,
        target_title: phase.title,
        target_display_order: phase.display_order,
      });
      if (added.error || !added.data) return failedDraft();
    }

    // Freshly inspect the complete phase list and catalogue again before publishing.
    // This also handles a previous successful publish whose response was lost.
    const fresh = await prepareCiMethodologyProposal({
      supabase,
      organisationId,
      site,
      proposal,
      approvedPlan,
      retryRecordId: recordId,
    });
    if (
      !fresh.ok ||
      !fresh.plan.versionId ||
      fresh.plan.versionId !== plan.versionId ||
      fresh.plan.existingPhaseKeys.length !== plan.phases.length
    )
      return failedDraft();
    if (fresh.plan.published) return success(recordId, true);

    const published = await supabase.rpc(
      "publish_ci_project_methodology_version",
      {
        target_methodology_version_id: fresh.plan.versionId,
      },
    );
    if (published.error || published.data !== true) return failedDraft();
    return success(recordId);
  } catch {
    return recordId
      ? failedDraft()
      : {
          ok: false,
          message:
            "The CI methodology draft could not be verified. Request a fresh proposal to check for an existing draft.",
        };
  }
}
