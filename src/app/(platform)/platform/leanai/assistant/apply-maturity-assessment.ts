import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ApplyWorkspaceProposalResult } from "./apply-proposal";
import {
  findExistingSiteAssessments,
  isMatchingStartedAssessment,
  MATURITY_ASSESSMENTS_HREF,
  type MaturityAssessmentSetupPlan,
  type prepareMaturityAssessmentProposal,
} from "./maturity-assessment-proposal";

const uuid = z.string().uuid();
const pending = new Set<string>();
// The RPC has no database idempotency key. Serialize same-site starts within this process
// and fail closed after an ambiguous response, even for a new approval in this process.
export async function applyMaturityAssessment({
  supabase,
  organisationId,
  site,
  plan,
  recoveredAssessmentId,
  membershipId,
  preparedAfter,
  rememberDraft,
  signRetry,
}: Pick<
  Parameters<typeof prepareMaturityAssessmentProposal>[0],
  "supabase" | "organisationId" | "site"
> & {
  plan: MaturityAssessmentSetupPlan;
  recoveredAssessmentId?: string;
  membershipId: string;
  preparedAfter: number;
  rememberDraft: (id: string) => void;
  signRetry: (id: string) => string | null;
}): Promise<ApplyWorkspaceProposalResult> {
  const key = `${organisationId}/${plan.unitId}`;
  let recordId: string | undefined;
  const success = (id: string, alreadyCreated = false) => {
    recordId = id;
    rememberDraft(id);
    const href = MATURITY_ASSESSMENTS_HREF + "/" + id;
    for (const path of [
      MATURITY_ASSESSMENTS_HREF,
      MATURITY_ASSESSMENTS_HREF + "/new",
      "/platform/maturity",
      "/platform/setup",
      "/platform/leanai",
      href,
    ])
      revalidatePath(path);
    return {
      ok: true as const,
      recordType: "maturity_assessment" as const,
      id,
      label: plan.frameworkLabel,
      href,
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    };
  };
  const failure = () => ({
    ok: false as const,
    message:
      "The assessment start could not be verified. Check Maturity assessments before trying again.",
    assessmentHref: MATURITY_ASSESSMENTS_HREF,
  });

  const recover = async () => {
    const rows = await findExistingSiteAssessments(
      supabase,
      organisationId,
      site,
    );
    const row = rows.length === 1 ? rows[0] : undefined;
    if (
      row &&
      uuid.safeParse(row.id).success &&
      isMatchingStartedAssessment(row, plan, membershipId, preparedAfter)
    )
      return success(row.id, true);
    return null;
  };
  let dispatched = false;
  let acquired = false;
  try {
    if (
      recoveredAssessmentId &&
      uuid.safeParse(recoveredAssessmentId).success
    ) {
      pending.delete(key);
      return success(recoveredAssessmentId, true);
    }
    if (pending.has(key)) return (await recover()) ?? failure();
    pending.add(key);
    acquired = true;
    // Re-check after the process-local site lock, before dispatch.
    const rows = await findExistingSiteAssessments(
      supabase,
      organisationId,
      site,
    );
    if (rows.length) {
      pending.delete(key);
      return (await recover()) ?? failure();
    }
    dispatched = true;
    const response = await supabase.rpc("start_maturity_assessment", {
      target_model_version_id: plan.modelVersionId,
      target_unit_id: plan.unitId,
      target_assessment_type: plan.assessmentType,
      target_assessment_scope_type: "site",
    });
    if (!response.error && uuid.safeParse(response.data).success) {
      recordId = response.data;
      const saved = success(recordId);
      pending.delete(key);
      return saved;
    }
    const recovered = await recover();
    if (
      recovered ||
      (response.error && /^(22|23|42|55)/.test(response.error.code))
    )
      pending.delete(key);
    return recovered ?? failure();
  } catch {
    if (acquired && !dispatched) pending.delete(key);
    if (recordId) {
      const token = signRetry(recordId);
      return { ...failure(), ...(token ? { setupRetryToken: token } : {}) };
    }
    try {
      const recovered = await recover();
      if (recovered) pending.delete(key);
      return recovered ?? failure();
    } catch {
      return failure();
    }
  }
}
