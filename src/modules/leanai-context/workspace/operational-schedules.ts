import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  narrowToActiveSite,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { SCHEDULE_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasGrantPermission } from "@/modules/platform-shell/permissions";
import type { Database } from "@/platform/supabase/database.types";

export const WORKSPACE_SCHEDULE_READ_CAP = 500;
const LOOKUP_BATCH_SIZE = 80;
const TIMEZONE_CONCURRENCY = 8;

type ScheduleModule = "fiveS" | "gemba";
type ActivityType = ScheduleModule | "training";
type RestrictedOrUnavailable = "restricted" | "unavailable";
export type WorkspaceScheduleOps =
  | RestrictedOrUnavailable
  | {
      scheduledOpen: number;
      missedOrOverdue: number | RestrictedOrUnavailable;
    };
type ScheduleSummaries = Record<ScheduleModule, WorkspaceScheduleOps>;
type ScheduleOccurrence = {
  date: string;
  timezone: string;
  key: ScheduleModule;
};

const CATALOGUES = [
  ["five_s_standards", "fiveS"],
  ["gemba_definitions", "gemba"],
  ["training_courses", "training"],
] as const;

function errorKind(error: unknown): RestrictedOrUnavailable {
  return error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "42501"
    ? "restricted"
    : "unavailable";
}

function sameResult(value: WorkspaceScheduleOps): ScheduleSummaries {
  return { fiveS: value, gemba: value };
}

// For open occurrences all dates observed as missed precede all scheduled/due
// dates in the same timezone. Find the boundary with the Schedule page's own
// RPC, not planned_at, which may be earlier than the end of the local day.
async function countMissed(
  supabase: SupabaseClient<Database>,
  rows: ScheduleOccurrence[],
  now: string,
): Promise<Partial<Record<ScheduleModule, number | RestrictedOrUnavailable>>> {
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const result: Partial<
    Record<ScheduleModule, number | RestrictedOrUnavailable>
  > = {};
  for (const { key } of rows) result[key] = 0;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const row = rows[mid]!;
    try {
      const { data, error } = await supabase.rpc(
        "derive_schedule_occurrence_status",
        {
          target_lifecycle_status: "open",
          target_planned_local_date: row.date,
          target_timezone: row.timezone,
          target_now: now,
        },
      );
      if (
        error ||
        (data !== "missed" && data !== "due" && data !== "scheduled")
      ) {
        for (const { key } of rows) result[key] = errorKind(error);
        return result;
      }
      if (data === "missed") low = mid + 1;
      else high = mid;
    } catch (error) {
      for (const { key } of rows) result[key] = errorKind(error);
      return result;
    }
  }
  for (const { key } of rows.slice(0, low)) {
    const count = result[key];
    if (typeof count === "number") result[key] = count + 1;
  }
  return result;
}

export async function loadWorkspaceOperationalSchedules({
  supabase,
  scope,
  organisationId,
  now,
  modules = ["fiveS", "gemba"],
}: {
  supabase: SupabaseClient<Database>;
  scope: PortfolioSiteScope;
  organisationId: string;
  now: string;
  modules?: readonly ScheduleModule[];
}): Promise<ScheduleSummaries> {
  try {
    if (
      !modules.length ||
      !(await currentMemberHasGrantPermission(SCHEDULE_PERMISSIONS.read))
    )
      return sameResult("restricted");

    const { data, count, error } = await narrowToActiveSite(
      supabase
        .from("schedule_occurrences")
        .select(
          "planned_local_date,schedule_definitions!schedule_occurrences_schedule_fkey(activity_resource_id,timezone,site_unit_id)",
          { count: "exact" },
        )
        .eq("organisation_id", organisationId)
        .eq("lifecycle_status", "open"),
      scope,
    )
      .order("id")
      .limit(WORKSPACE_SCHEDULE_READ_CAP);
    if (error) return sameResult(errorKind(error));
    if (!data || count !== data.length || count > WORKSPACE_SCHEDULE_READ_CAP)
      return sameResult("unavailable");
    if (!data.length)
      return sameResult({ scheduledOpen: 0, missedOrOverdue: 0 });

    const siteUnits = scope.unitIds === null ? null : new Set(scope.unitIds);
    const occurrences = [];
    const activityIds = new Set<string>();
    for (const row of data) {
      const def = row.schedule_definitions;
      // Keep the outer join: an RLS-hidden or out-of-scope parent must not
      // quietly disappear and be reported as zero.
      if (
        !def ||
        (siteUnits && (!def.site_unit_id || !siteUnits.has(def.site_unit_id)))
      )
        return sameResult("restricted");
      activityIds.add(def.activity_resource_id);
      occurrences.push({ ...row, def });
    }
    // The registry is not SELECTable by authenticated callers. Resolve the
    // same IDs against the concrete RLS-protected catalogues instead.
    const ids = [...activityIds];
    const kinds = new Map<string, ActivityType>();
    let catalogueError: RestrictedOrUnavailable | undefined;
    for (let offset = 0; offset < ids.length; offset += LOOKUP_BATCH_SIZE) {
      const batch = ids.slice(offset, offset + LOOKUP_BATCH_SIZE);
      await Promise.all(
        CATALOGUES.map(async ([table, kind]) => {
          const { data, error } = await supabase
            .from(table)
            .select("id")
            .eq("organisation_id", organisationId)
            .in("id", batch);
          if (error) {
            const reason = errorKind(error);
            if (reason === "restricted" || !catalogueError)
              catalogueError = reason;
            return;
          }
          for (const { id } of data ?? []) kinds.set(id, kind);
        }),
      );
    }
    // An unknown resource could be a hidden 5S/Gemba catalogue row. Don't
    // undercount either module or guess the type from names/status.
    if (kinds.size !== activityIds.size)
      return sameResult(catalogueError ?? "unavailable");

    const summaries: Record<
      ScheduleModule,
      {
        scheduledOpen: number;
        missedOrOverdue: number | RestrictedOrUnavailable;
      }
    > = {
      fiveS: { scheduledOpen: 0, missedOrOverdue: 0 },
      gemba: { scheduledOpen: 0, missedOrOverdue: 0 },
    };
    const byTimezone = new Map<string, ScheduleOccurrence[]>();
    for (const { def, planned_local_date: date } of occurrences) {
      const key = kinds.get(def.activity_resource_id)!;
      if (key === "training" || !modules.includes(key)) continue;
      const group = byTimezone.get(def.timezone) ?? [];
      group.push({ date, timezone: def.timezone, key });
      byTimezone.set(def.timezone, group);
      summaries[key].scheduledOpen++;
    }
    const groups = [...byTimezone.values()];
    for (
      let offset = 0;
      offset < groups.length;
      offset += TIMEZONE_CONCURRENCY
    ) {
      const counts = await Promise.all(
        groups
          .slice(offset, offset + TIMEZONE_CONCURRENCY)
          .map((group) => countMissed(supabase, group, now)),
      );
      for (const count of counts) {
        for (const key of modules) {
          const missed = count[key];
          if (missed === undefined) continue;
          const current = summaries[key].missedOrOverdue;
          if (typeof missed === "string") {
            if (missed === "restricted" || typeof current === "number")
              summaries[key].missedOrOverdue = missed;
          } else if (typeof current === "number") {
            summaries[key].missedOrOverdue = current + missed;
          }
        }
      }
    }
    return {
      fiveS: modules.includes("fiveS") ? summaries.fiveS : "restricted",
      gemba: modules.includes("gemba") ? summaries.gemba : "restricted",
    };
  } catch (error) {
    return sameResult(errorKind(error));
  }
}
