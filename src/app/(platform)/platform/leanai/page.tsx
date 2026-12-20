import { notFound } from "next/navigation";

import { leanAiAllowanceStatus } from "@/modules/billing/leanai-credit-policy";
import { LeanAiWorkspace } from "@/components/leanai/leanai-workspace";
import { resolveLeanAiConversationPermission } from "@/modules/leanai-context/assistant/access";
import { loadLeanAiAssistantView } from "@/modules/leanai-context/assistant/load";
import { loadLeanAiSiteSetupReadiness } from "@/modules/leanai-context/workspace/site-setup-readiness";
import { AI_PERMISSIONS } from "@/modules/operational/permissions";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export const metadata = { title: "LeanAI Workspace" };

export default async function LeanAiWorkspacePage() {
  const [view, site, supabase, canUse] = await Promise.all([
    loadLeanAiAssistantView({ pathname: "/platform/leanai" }),
    loadActiveSiteContext(),
    createServerSupabaseClient(),
    currentMemberHasPermission(AI_PERMISSIONS.use),
  ]);
  if (!view) notFound();
  if (
    !(await resolveLeanAiConversationPermission(
      supabase,
      view.organisationId,
      view.membershipId,
      canUse,
    ))
  ) {
    notFound();
  }
  const [siteSetupReadiness, { data: creditRows, error: creditError }] =
    await Promise.all([
      loadLeanAiSiteSetupReadiness({
        supabase,
        site: site.context,
        organisationId: view.organisationId,
        membershipId: view.membershipId,
      }),
      supabase.rpc("get_organisation_ai_credit_period_summary"),
    ]);
  const creditSummary = !creditError ? creditRows?.[0] : undefined;
  // Only send the threshold state, not balances or ledger details.
  const usageStatus = creditSummary
    ? leanAiAllowanceStatus(
        creditSummary.allowance_credits,
        creditSummary.consumed_credits,
      )
    : undefined;
  const siteUnitId =
    site.context.mode === "site" ? site.context.activeSiteId : null;
  return (
    <LeanAiWorkspace
      key={JSON.stringify([
        view.organisationId,
        view.membershipId,
        site.context.mode,
        siteUnitId,
      ])}
      view={view}
      usageStatus={usageStatus}
      siteUnitId={siteUnitId}
      siteSetupReadiness={siteSetupReadiness}
    />
  );
}
