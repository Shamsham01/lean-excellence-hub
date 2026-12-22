import type { SupabaseClient } from "@supabase/supabase-js";

import {
  narrowToActiveSite,
  withActiveSiteRpcArgs,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";

/** Overdue-actions attention count, narrowed before the count runs. */
export async function homeOverdueActionsCountQuery(
  supabase: SupabaseClient,
  scope: PortfolioSiteScope,
  nowIso: string,
): Promise<{ count: number | null }> {
  const query = supabase
    .from("actions")
    .select("id", { count: "exact", head: true })
    .in("status", ["open", "in_progress"])
    .lt("due_at", nowIso);
  // The count builder is too deep for this generic; the cast does not change the query.
  const { count } = await narrowToActiveSite(query as never, scope);
  return { count: count ?? null };
}

/** Site argument for the Home suggestions and benefits overview RPCs. */
export function homeAttentionOverviewArgs(context: ActiveSiteContext) {
  return withActiveSiteRpcArgs({}, context);
}

/** Narrow before ordering and limiting, so recent assessments cannot leak across sites. */
export function homeRecentAssessmentsQuery(
  supabase: SupabaseClient<Database>,
  scope: PortfolioSiteScope,
) {
  return narrowToActiveSite(
    supabase.from("maturity_assessments").select("id, status, assessment_type"),
    scope,
  )
    .order("updated_at", { ascending: false })
    .limit(3);
}
