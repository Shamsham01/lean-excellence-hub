import { PortfolioFilterBar } from "@/components/ui/portfolio-filter-bar";
import {
  PLATFORM_DIRECTORY_PATH,
  PLATFORM_DIRECTORY_STATUS_OPTIONS,
  type PlatformDirectoryStatus,
} from "@/modules/platform-admin/directory-query";

/**
 * Search and status filters for the platform owner Organisations directory,
 * on the shared portfolio filter bar. Applying keeps `q` and `status` in the
 * URL and resets paging to the first page.
 */
export function OrganisationDirectoryFilters({
  search,
  status,
}: {
  search: string | null;
  status: PlatformDirectoryStatus;
}) {
  return (
    <PortfolioFilterBar
      action={PLATFORM_DIRECTORY_PATH}
      values={{ q: search, status }}
      submitLabel="Search"
      testId="platform-organisation-filters"
      submitTestId="platform-organisation-filters-submit"
      fields={[
        {
          type: "search",
          name: "q",
          label: "Search",
          testId: "platform-organisation-search",
        },
        {
          type: "select",
          name: "status",
          label: "Status",
          options: PLATFORM_DIRECTORY_STATUS_OPTIONS,
          defaultValue: "all",
          testId: "platform-organisation-status",
        },
      ]}
    />
  );
}
