import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  TRIAL_DIRECTORY_PATH,
  TRIAL_STATUS_OPTIONS,
  type TrialStatusFilter,
} from "@/modules/platform-admin/trial-query";

/**
 * Status filter for the platform owner Trials directory, on the shared
 * portfolio filter bar. Applying keeps `status` in the URL and resets paging
 * to the first page.
 */
export function TrialDirectoryFilters({
  status,
}: {
  status: TrialStatusFilter;
}) {
  return (
    <PortfolioFilterBar
      action={TRIAL_DIRECTORY_PATH}
      values={{ status }}
      submitLabel="Filter"
      testId="platform-trial-filters"
      submitTestId="platform-trial-filters-submit"
      fields={[
        {
          type: "select",
          name: "status",
          label: "Status",
          options: TRIAL_STATUS_OPTIONS,
          defaultValue: "all",
          testId: "platform-trial-status",
        },
      ]}
    />
  );
}
