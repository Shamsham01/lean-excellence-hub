import { filterHref } from "@/lib/filters/portfolio-filters";

export const TRIAL_STATUSES = [
  "all",
  "requested",
  "provisioned",
  "expired",
  "converted",
  "rejected",
] as const;

export type TrialStatusFilter = (typeof TRIAL_STATUSES)[number];

export const TRIAL_DIRECTORY_PATH = "/org_admin/trials";

/** Status filter options; "all" is the default and stays out of the URL. */
export const TRIAL_STATUS_OPTIONS: ReadonlyArray<{
  label: string;
  value: TrialStatusFilter;
}> = [
  { label: "All", value: "all" },
  { label: "Requested", value: "requested" },
  { label: "Provisioned", value: "provisioned" },
  { label: "Expired", value: "expired" },
  { label: "Converted", value: "converted" },
  { label: "Rejected", value: "rejected" },
];

export function parseTrialStatus(value: string | undefined): TrialStatusFilter {
  return TRIAL_STATUSES.includes(value as TrialStatusFilter)
    ? (value as TrialStatusFilter)
    : "all";
}

/** Trials href with `status` (omitted when "all") and `page` (omitted when 1). */
export function trialDirectoryHref(status: string, page: number) {
  return filterHref(TRIAL_DIRECTORY_PATH, {
    status: status === "all" ? null : status,
    page: page > 1 ? String(page) : null,
  });
}
