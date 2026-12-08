import type { Metadata } from "next";

import { commandTrial } from "@/app/org_admin/(console)/trials/actions";
import styles from "@/components/platform-admin/directory-table.module.css";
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
  convert: "Trial marked converted. Paid access is recorded.",
  expire: "Trial expired. The organisation is read-only.",
  extend: "Trial extended.",
  failed: "That trial command could not be applied.",
  invalid: "That trial command was not valid.",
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
  }).format(new Date(value));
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
          {directory.total} trial requests. Extend, expire and convert are
          audited.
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
                  <td className={styles.cell}>
                    {row.status === "provisioned" ||
                    row.status === "expired" ? (
                      <div className="flex flex-col gap-2">
                        <form action={commandTrial} className="flex gap-2">
                          <input name="command" type="hidden" value="extend" />
                          <input name="status" type="hidden" value={status} />
                          <input name="trialId" type="hidden" value={row.id} />
                          <input
                            aria-label={`Extend ${row.company} by days`}
                            className="w-16 rounded-md border border-border bg-elevated px-2 text-sm"
                            defaultValue={14}
                            max={366}
                            min={1}
                            name="extendDays"
                            type="number"
                          />
                          <button className="text-sm underline" type="submit">
                            Extend
                          </button>
                        </form>
                        <form action={commandTrial}>
                          <input name="command" type="hidden" value="expire" />
                          <input name="status" type="hidden" value={status} />
                          <input name="trialId" type="hidden" value={row.id} />
                          <button className="text-sm underline" type="submit">
                            Expire now
                          </button>
                        </form>
                        <form action={commandTrial}>
                          <input name="command" type="hidden" value="convert" />
                          <input name="status" type="hidden" value={status} />
                          <input name="trialId" type="hidden" value={row.id} />
                          <button className="text-sm underline" type="submit">
                            Mark converted
                          </button>
                        </form>
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
