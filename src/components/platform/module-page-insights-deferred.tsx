"use client";

import { useCallback, useState } from "react";

import { MODULE_INSIGHTS_ICON_MAP } from "@/components/platform/module-analytics-icons-client";
import { AnalyticsInsightsCollapsible } from "@/components/platform/analytics-insights-collapsible";
import {
  ModuleAnalyticsDashboard,
  type ModuleAnalyticsTrendVariant,
} from "@/components/platform/module-analytics-dashboard";
import type { AnalyticsRangeDays } from "@/modules/platform-analytics/date-range";
import { fetchModulePageInsightsSnapshot } from "@/modules/platform-analytics/fetch-module-snapshot";
import type { ModuleInsightsKey } from "@/modules/platform-analytics/module-insights-request";
import type { ModuleAnalyticsSnapshot } from "@/modules/platform-analytics/types";

type ModulePageInsightsDeferredProps = {
  module: ModuleInsightsKey;
  rangeDays: AnalyticsRangeDays;
  testId: string;
  showDateRange?: boolean;
  showAgeingTable?: boolean;
  donutCenterLabel?: string;
  trendVariant?: ModuleAnalyticsTrendVariant;
  trendDescription?: string;
};

export function ModulePageInsightsDeferred({
  module,
  rangeDays,
  testId,
  showDateRange = true,
  showAgeingTable = true,
  donutCenterLabel = "Total",
  trendVariant = "line",
  trendDescription,
}: ModulePageInsightsDeferredProps) {
  const [snapshot, setSnapshot] = useState<ModuleAnalyticsSnapshot | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    if (snapshot || loading) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchModulePageInsightsSnapshot(module, rangeDays);
      setSnapshot(data);
    } catch {
      setError("Performance data could not be loaded. Try again.");
    } finally {
      setLoading(false);
    }
  }, [loading, module, rangeDays, snapshot]);

  return (
    <AnalyticsInsightsCollapsible
      title="Performance"
      testId={`${testId}-insights`}
      onOpenChange={(open) => {
        if (open) {
          void loadSnapshot();
        }
      }}
    >
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : loading && !snapshot ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Loading performance…
        </p>
      ) : snapshot ? (
        <ModuleAnalyticsDashboard
          snapshot={snapshot}
          icons={MODULE_INSIGHTS_ICON_MAP[module]}
          testId={testId}
          showSectionHeading={false}
          showDateRange={showDateRange}
          showAgeingTable={showAgeingTable}
          donutCenterLabel={donutCenterLabel}
          trendVariant={trendVariant}
          {...(trendDescription ? { trendDescription } : {})}
        />
      ) : null}
    </AnalyticsInsightsCollapsible>
  );
}
