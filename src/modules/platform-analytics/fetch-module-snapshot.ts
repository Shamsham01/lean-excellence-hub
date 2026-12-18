"use server";

import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { createServerSupabaseClient } from "@/platform/supabase/server";

import { loadActionsAnalytics } from "./actions";
import { loadBenefitsAnalytics } from "./benefits";
import { buildAnalyticsDateRangeForOrganisation } from "./date-range.server";
import { loadFiveSAnalytics } from "./five-s";
import { loadGembaAnalytics } from "./gemba";
import { canFetchModulePageInsights } from "./module-insights-access";
import {
  emptyModuleAnalyticsSnapshot,
  parseModuleInsightsKey,
  parseTrustedModuleInsightsRange,
} from "./module-insights-request";
import { loadProblemSolvingAnalytics } from "./problem-solving";
import { loadProjectsAnalytics } from "./projects";
import { loadSkillsAnalytics } from "./skills";
import { loadSuggestionsAnalytics } from "./suggestions";
import { loadTrainingAnalytics } from "./training";
import type { ModuleAnalyticsSnapshot } from "./types";

export type { ModuleInsightsKey } from "./module-insights-request";

export async function fetchModulePageInsightsSnapshot(
  moduleInput: unknown,
  daysInput: unknown,
): Promise<ModuleAnalyticsSnapshot> {
  const insightsModule = parseModuleInsightsKey(moduleInput);
  const rangeKey = parseTrustedModuleInsightsRange(daysInput);
  if (!insightsModule || rangeKey === null) {
    return emptyModuleAnalyticsSnapshot();
  }

  if (!(await canFetchModulePageInsights(insightsModule))) {
    return emptyModuleAnalyticsSnapshot();
  }

  const range = await buildAnalyticsDateRangeForOrganisation(rangeKey);
  const supabase = await createServerSupabaseClient();

  switch (insightsModule) {
    case "actions": {
      const { context } = await loadActiveSiteContext();
      const scope = await resolveActiveSiteScope(supabase, context);
      return loadActionsAnalytics(supabase, range, scope);
    }
    case "benefits": {
      const { context } = await loadActiveSiteContext();
      const scope = await resolveActiveSiteScope(supabase, context);
      return loadBenefitsAnalytics(supabase, range, scope);
    }
    case "five-s":
    case "gemba": {
      const { context } = await loadActiveSiteContext();
      const scope = await resolveActiveSiteScope(supabase, context);
      return insightsModule === "five-s"
        ? loadFiveSAnalytics(supabase, range, scope)
        : loadGembaAnalytics(supabase, range, scope);
    }
    case "problem-solving":
    case "projects": {
      const { context } = await loadActiveSiteContext();
      const { target_site_unit_id } = withActiveSiteRpcArgs({}, context);
      return insightsModule === "projects"
        ? loadProjectsAnalytics(supabase, range, target_site_unit_id)
        : loadProblemSolvingAnalytics(supabase, range, target_site_unit_id);
    }
    case "skills":
      return loadSkillsAnalytics(supabase);
    case "suggestions": {
      const { context } = await loadActiveSiteContext();
      const scope = await resolveActiveSiteScope(supabase, context);
      return loadSuggestionsAnalytics(supabase, range, scope);
    }
    case "training":
      return loadTrainingAnalytics(supabase, range);
    default: {
      return emptyModuleAnalyticsSnapshot();
    }
  }
}
