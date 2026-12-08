import type { Metadata } from "next";

import styles from "@/components/platform-admin/directory-table.module.css";
import { TrialRowActions } from "@/components/platform-admin/trial-row-actions";
import { AppLink } from "@/components/ui/app-link";
import { Label } from "@/components/ui/label";
import { resolvePlatformConsoleAccess } from "@/modules/platform-admin/gate";
import {
  loadPlatformTrialDirectory,
  TRIAL_STATUSES,
  type TrialStatusFilter,
} from "@/modules/platform-admin/trials";
import { readRequestPathname } from "@/platform/http/request-path";

export const metadata: Metadata = {
  title: "Trials",
};

const FILTERS: Array<{ label: string; value: TrialStatusFilter }> = [
  { label: "All", value: "all" },
  { label: "Requested", value: "requested" },
  { label: "Provisioned", value: "provisioned" },
  { label: "Expired", value: "expired" },
  { label: "Converted", value: "converted" },
  { label: "Rejected", value: "rejected" },
];

const NOTICES: Record<string, string> = {
  convert:
    "Manual paid period recorded. No payment was recorded. Access ends on the date you entered unless a real subscription exists.",
  expire: "Trial expired. The organisation is read-only.",
  extend: "Trial extended.",
  failed: "That trial command could not be applied.",
  invalid: "That trial command was not valid.",
  reject: "Trial rejected. The email and domain can be used again.",
};

function parseStatus(value: string | undefined): TrialStatusFilter {
  return TRIAL_STATUSES.includes(value as TrialStatusFilter)
    ? (value as TrialStatusFilter)
    : "all";
}

function formatWhen(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
    timeZoneName: "short",
  }).format(new Date(value));
}

function formatOwnerNotify(row: {
  ownerNotifyAt: string | null;
  ownerNotifyHttpStatus: number | null;
  ownerNotifyStatus: "sent" | "not_configured" | "failed" | null;
}) {
  if (!row.ownerNotifyStatus) return "—";
  const when = formatWhen(row.ownerNotifyAt);
  if (row.ownerNotifyStatus === "sent") return `Sent · ${when}`;
  if (row.ownerNotifyStatus === "not_configured") {
    return `Not configured · ${when}`;
  }
  const http =
    row.ownerNotifyHttpStatus == null
      ? ""
      : ` HTTP ${row.ownerNotifyHttpStatus}`;
  return `Failed${http} · ${when}`;
}

function trialsHref(status: TrialStatusFilter, page: number) {
  const params = new URLSearchParams();
  if (status !== "all") params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/org_admin/trials?${query}` : "/org_admin/trials";
}

export default async function PlatformTrialsPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; page?: string; status?: string }>;
}) {
  const params = await searchParams;
  const access = await resolvePlatformConsoleAccess();
  if (access.kind !== "allowed") {
    return null;
  }

  const status = parseStatus(params.status);
  const page = Math.max(1, Number(params.page) || 1);
  const limit = 50;
  const directory = await loadPlatformTrialDirectory({
    limit,
    offset: (page - 1) * limit,
    requestPath: await readRequestPathname(),
    status,
    userId: access.userId,
  });
  const notice = params.notice ? NOTICES[params.notice] : undefined;

  return (
    <div className="flex flex-col gap-5" data-testid="platform-trial-directory">
      <div>
        <h2 className="text-lg font-semibold">Trials</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {directory.total} trial requests. Extend, expire, paid period and
          reject are audited. Dates are Europe/London.
        </p>
      </div>
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}
      <form
        action="/org_admin/trials"
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        method="get"
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="trial-status">Status</Label>
          <select
            className="min-h-11 rounded-md border border-border bg-elevated px-3 text-sm"
            defaultValue={status}
            id="trial-status"
            name="status"
          >
            {FILTERS.map((filter) => (
              <option key={filter.value} value={filter.value}>
                {filter.label}
              </option>
            ))}
          </select>
        </div>
        <button
          className="min-h-11 rounded-md bg-primary px-4 text-sm text-primary-foreground"
          type="submit"
        >
          Filter
        </button>
      </form>
      {directory.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No trials match.</p>
      ) : (
        <div className={styles.wrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                {[
                  "Applicant",
                  "Organisation",
                  "Status",
                  "Created",
                  "Provisioned",
                  "Expires",
                  "Days left",
                  "Owner email",
                  "Actions",
                ].map((heading) => (
                  <th key={heading} className={styles.headCell} scope="col">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {directory.rows.map((row) => (
                <tr key={row.id}>
                  <th className={styles.rowHeader} scope="row">
                    {row.fullName}
                    <span className="mt-1 block font-normal text-muted-foreground">
                      {row.workEmail}
                    </span>
                    <span className="mt-1 block font-normal text-muted-foreground">
                      {row.company}
                    </span>
                  </th>
                  <td className={styles.cell}>{row.organisationName ?? "—"}</td>
                  <td className={styles.cell}>{row.status}</td>
                  <td className={styles.cell}>{formatWhen(row.createdAt)}</td>
                  <td className={styles.cell}>
                    {formatWhen(row.provisionedAt)}
                  </td>
                  <td className={styles.cell}>{formatWhen(row.expiresAt)}</td>
                  <td className={styles.cell}>
                    {row.daysLeft == null ? "—" : row.daysLeft}
                  </td>
                  <td className={styles.cell}>{formatOwnerNotify(row)}</td>
                  <td className={styles.cell}>
                    <TrialRowActions
                      company={row.company}
                      page={page}
                      status={status}
                      trialId={row.id}
                      trialStatus={row.status}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Trial pages" className="flex items-center gap-3 text-sm">
        {page > 1 ? (
          <AppLink href={trialsHref(status, page - 1)}>Previous</AppLink>
        ) : (
          <span className="text-muted-foreground">Previous</span>
        )}
        <span className="tabular-nums">
          Page {page} of {Math.max(1, Math.ceil(directory.total / limit))}
        </span>
        {page * limit < directory.total ? (
          <AppLink href={trialsHref(status, page + 1)}>Next</AppLink>
        ) : (
          <span className="text-muted-foreground">Next</span>
        )}
      </nav>
    </div>
  );
}
