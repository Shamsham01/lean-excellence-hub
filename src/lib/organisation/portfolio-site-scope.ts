import type { ActiveSiteContext } from "@/modules/organisation/site-context";

export type PortfolioSiteScope = {
  /** A null list is unscoped. An empty list matches no rows. */
  unitIds: string[] | null;
};

type SiteRpcArg = { target_site_unit_id?: string };

export function withActiveSiteRpcArgs<T extends object>(
  args: T,
  context: ActiveSiteContext,
): Omit<T, keyof SiteRpcArg> & SiteRpcArg {
  const rest: T & SiteRpcArg = { ...args };
  delete rest.target_site_unit_id;
  return context.mode === "site" && context.activeSiteId
    ? { ...rest, target_site_unit_id: context.activeSiteId }
    : rest;
}

type ClosureFilter = {
  eq(column: "ancestor_unit_id" | "organisation_id", id: string): ClosureFilter;
  order(column: "descendant_unit_id"): ClosureFilter;
  range(
    from: number,
    to: number,
  ): PromiseLike<{
    data: { descendant_unit_id: string }[] | null;
    error: unknown;
  }>;
};

type ClosureClient = {
  from(table: "organisation_unit_closure"): {
    select(columns: "descendant_unit_id"): ClosureFilter;
  };
};

const CLOSURE_PAGE_SIZE = 500;

/** Resolve the inclusive subtree through the caller's existing hierarchy RLS. */
export async function resolvePortfolioSiteUnitIds(
  supabase: ClosureClient,
  siteUnitId?: string | null,
  organisationId?: string,
): Promise<PortfolioSiteScope> {
  if (!siteUnitId) return { unitIds: null };

  const unitIds = new Set([siteUnitId]);
  for (let offset = 0; ; offset += CLOSURE_PAGE_SIZE) {
    let query = supabase
      .from("organisation_unit_closure")
      .select("descendant_unit_id")
      .eq("ancestor_unit_id", siteUnitId);
    if (organisationId) query = query.eq("organisation_id", organisationId);

    const { data, error } = await query
      .order("descendant_unit_id")
      .range(offset, offset + CLOSURE_PAGE_SIZE - 1);

    // Never retry an unreadable scope as an unfiltered operational query.
    if (error) throw new Error("The active site scope could not be loaded.");
    for (const row of data ?? []) unitIds.add(row.descendant_unit_id);
    if (!data || data.length < CLOSURE_PAGE_SIZE) break;
  }

  return { unitIds: [...unitIds] };
}

export async function resolveActiveSiteScope(
  supabase: ClosureClient,
  context: ActiveSiteContext,
  organisationId?: string,
): Promise<PortfolioSiteScope> {
  if (context.mode !== "site") return { unitIds: null };
  if (!context.activeSiteId) return { unitIds: [] };

  return resolvePortfolioSiteUnitIds(
    supabase,
    context.activeSiteId,
    organisationId,
  );
}

/** Add a predicate before fetching/counting/paging; never replace a query's RLS. */
export function narrowToActiveSite<
  T extends {
    in(column: "site_unit_id", values: readonly string[]): T;
  },
>(query: T, scope: PortfolioSiteScope): T {
  return scope.unitIds === null
    ? query
    : query.in("site_unit_id", scope.unitIds);
}
