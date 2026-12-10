import "server-only";

import {
  AWAITING_VALIDATION_PAGE_SIZE,
  AWAITING_VALIDATION_REALISATION_STATUS,
  parseAttentionPage,
} from "@/lib/benefits/awaiting-validation";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";
import type { SupabaseClient } from "@supabase/supabase-js";

export type AwaitingValidationEntryItem = {
  id: string;
  benefitId: string;
  benefitNumber: string | null;
  benefitTitle: string;
  periodStart: string;
  periodEnd: string;
  financialAmount: number | null;
  measureValue: number | null;
  measureUnit: string | null;
  entryKind: string;
  submittedAt: string | null;
};

type BenefitParent = {
  id: string;
  title: string;
  benefit_number: string | null;
  site_unit_id: string | null;
};

type EntryQueryRow = {
  id: string;
  benefit_id: string;
  period_start: string;
  period_end: string;
  financial_amount: number | null;
  measure_value: number | null;
  measure_unit: string | null;
  entry_kind: string;
  submitted_at: string | null;
  status: string;
  improvement_benefits: BenefitParent | BenefitParent[] | null;
};

function parentBenefit(row: EntryQueryRow): BenefitParent | null {
  const parent = row.improvement_benefits;
  if (Array.isArray(parent)) {
    return parent[0] ?? null;
  }
  return parent;
}

/**
 * Submitted realisation entries in the active site, using the same read
 * rule as get_benefits_overview.awaiting_validation.realisation_entries.
 * RLS on benefit_realisation_entries calls can_read_improvement_benefit.
 * The parent site filter is the overview's site scope. Rows are not limited
 * to entries the member can validate.
 */
export async function loadAwaitingValidationEntries(
  supabase: SupabaseClient<Database>,
  context: ActiveSiteContext,
  page: number,
): Promise<{
  items: AwaitingValidationEntryItem[];
  totalCount: number;
  page: number;
  pageSize: number;
}> {
  const safePage = parseAttentionPage(String(page));
  const scope = await resolveActiveSiteScope(supabase, context);
  if (scope.unitIds?.length === 0) {
    return {
      items: [],
      totalCount: 0,
      page: 1,
      pageSize: AWAITING_VALIDATION_PAGE_SIZE,
    };
  }

  const columns = `
    id,
    benefit_id,
    period_start,
    period_end,
    financial_amount,
    measure_value,
    measure_unit,
    entry_kind,
    submitted_at,
    status,
    improvement_benefits!benefit_realisation_entries_benefit_fkey!inner (
      id,
      title,
      benefit_number,
      site_unit_id
    )
  `;
  let query = supabase
    .from("benefit_realisation_entries")
    .select(columns, { count: "exact" })
    .eq("status", AWAITING_VALIDATION_REALISATION_STATUS);

  if (scope.unitIds !== null) {
    query = query.in("improvement_benefits.site_unit_id", scope.unitIds);
  }

  const from = (safePage - 1) * AWAITING_VALIDATION_PAGE_SIZE;
  const to = from + AWAITING_VALIDATION_PAGE_SIZE - 1;
  const { data, error, count } = await query
    .order("submitted_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: true })
    .range(from, to);

  if (error) {
    throw new Error("Unable to load realisation entries awaiting validation.");
  }

  const items = ((data ?? []) as unknown as EntryQueryRow[]).flatMap((row) => {
    const benefit = parentBenefit(row);
    if (!benefit) return [];
    return [
      {
        id: row.id,
        benefitId: row.benefit_id,
        benefitNumber: benefit.benefit_number,
        benefitTitle: benefit.title,
        periodStart: row.period_start,
        periodEnd: row.period_end,
        financialAmount: row.financial_amount,
        measureValue: row.measure_value,
        measureUnit: row.measure_unit,
        entryKind: row.entry_kind,
        submittedAt: row.submitted_at,
      },
    ];
  });

  return {
    items,
    totalCount: count ?? items.length,
    page: safePage,
    pageSize: AWAITING_VALIDATION_PAGE_SIZE,
  };
}
