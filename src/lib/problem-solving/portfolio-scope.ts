import { withActiveSiteRpcArgs } from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";

export const PROBLEM_SOLVING_PORTFOLIO_PATH = "/platform/problem-solving";

type CaseFilters = {
  search?: string;
  status?: string;
  severity?: string;
  range?: string;
};

export function problemSolvingPortfolioFilters(
  context: ActiveSiteContext,
  params: CaseFilters,
) {
  return withActiveSiteRpcArgs(
    {
      ...(params.search ? { target_search: params.search } : {}),
      ...(params.status ? { target_status: params.status } : {}),
      ...(params.severity ? { target_severity: params.severity } : {}),
    },
    context,
  );
}

export function readProblemSolvingPortfolioPage(raw: string | undefined) {
  if (!raw || !/^\d+$/.test(raw)) return 1;
  return Math.min(100_000, Math.max(1, Number(raw)));
}

export function problemSolvingPortfolioHref(params: CaseFilters, page = 1) {
  const query = new URLSearchParams();
  for (const key of ["status", "search", "severity", "range"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }
  if (page > 1) query.set("page", String(page));
  const search = query.toString();
  return search
    ? `${PROBLEM_SOLVING_PORTFOLIO_PATH}?${search}`
    : PROBLEM_SOLVING_PORTFOLIO_PATH;
}
