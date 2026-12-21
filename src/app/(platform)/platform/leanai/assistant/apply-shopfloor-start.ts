import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { findResumableGembaWalkId } from "@/modules/operational/gemba-active-walks";
import type { ApplyWorkspaceProposalResult } from "./apply-proposal";
import {
  findStartedShopfloorRecords,
  shopfloorHref,
  type ShopfloorStartPlan,
  type prepareShopfloorStartProposal,
} from "./shopfloor-start-proposal";

const uuid = z.string().uuid();
const pending = new Set<string>();
export async function applyShopfloorStart({
  supabase,
  organisationId,
  plan,
  membershipId,
  preparedAfter,
  recoveredShopfloorId,
  rememberDraft,
  signRetry,
}: Pick<
  Parameters<typeof prepareShopfloorStartProposal>[0],
  "supabase" | "organisationId"
> & {
  plan: ShopfloorStartPlan;
  membershipId: string;
  preparedAfter: number;
  recoveredShopfloorId?: string;
  rememberDraft: (id: string) => void;
  signRetry: (id: string) => string | null;
}): Promise<ApplyWorkspaceProposalResult> {
  const key = `${organisationId}/${plan.type}/${plan.templateId}/${plan.unitId}`;
  const fiveS = plan.type === "five_s_audit.start";
  const base = shopfloorHref(plan.type);
  let recordId: string | undefined;
  const failure = () => ({
    ok: false as const,
    message: `The ${fiveS ? "audit" : "walk"} start could not be verified. Check the activity page before trying again.`,
    shopfloorHref: base,
  });
  const success = (id: string, alreadyCreated = false) => {
    recordId = id;
    rememberDraft(id);
    const href = base + (fiveS ? "/audits/" : "/walks/") + id;
    for (const path of [
      "/platform/5s",
      "/platform/5s/history",
      "/platform/gemba",
      "/platform/gemba/history",
      "/platform/leanai",
      href,
    ])
      revalidatePath(path);
    return {
      ok: true as const,
      recordType: fiveS ? ("five_s_audit" as const) : ("gemba_walk" as const),
      id,
      label: plan.templateLabel,
      href,
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    };
  };
  const find = () =>
    findStartedShopfloorRecords(
      supabase,
      organisationId,
      plan,
      membershipId,
      preparedAfter,
    );
  const recover = async () => {
    const rows = await find();
    return rows.length === 1 && uuid.safeParse(rows[0]?.id).success
      ? success(rows[0]!.id, true)
      : null;
  };
  let acquired = false,
    dispatched = false;
  try {
    if (recoveredShopfloorId && uuid.safeParse(recoveredShopfloorId).success) {
      pending.delete(key);
      return success(recoveredShopfloorId, true);
    }
    if (plan.resumeWalkId) {
      const id = await findResumableGembaWalkId(
        supabase,
        plan.templateId,
        plan.unitId,
      );
      return id === plan.resumeWalkId && uuid.safeParse(id).success
        ? success(id, true)
        : failure();
    }
    if (pending.has(key)) return (await recover()) ?? failure();
    pending.add(key);
    acquired = true;
    const rows = await find();
    if (rows.length) {
      pending.delete(key);
      return rows.length === 1 && uuid.safeParse(rows[0]?.id).success
        ? success(rows[0]!.id, true)
        : failure();
    }
    if (
      !fiveS &&
      (await findResumableGembaWalkId(supabase, plan.templateId, plan.unitId))
    ) {
      pending.delete(key);
      return failure();
    }
    dispatched = true;
    const response = fiveS
      ? await supabase.rpc("start_five_s_audit", {
          target_standard_id: plan.templateId,
          target_unit_id: plan.unitId,
        })
      : await supabase.rpc("start_gemba_walk", {
          target_definition_id: plan.templateId,
          target_unit_id: plan.unitId,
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
