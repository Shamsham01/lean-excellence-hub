/** @vitest-environment node */

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  loadWorkspaceOperationalSchedules,
  WORKSPACE_SCHEDULE_READ_CAP,
} from "@/modules/leanai-context/workspace/operational-schedules";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));
const { grant } = vi.hoisted(() => ({
  grant: vi.fn<(_permission: string) => Promise<boolean>>(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasGrantPermission: grant,
}));

const now = "2026-12-18T23:30:00.000Z";
function occurrence(
  date: string,
  activity: string,
  timezone = "Europe/London",
) {
  return {
    planned_local_date: date,
    schedule_definitions: {
      activity_resource_id: activity,
      timezone,
      site_unit_id: "site-a",
    },
  };
}
type Row = ReturnType<typeof occurrence>;
function setup({
  rows = [],
  count = rows.length,
  occurrenceError = null,
  gembaError = null,
  statusError = null,
  unitIds = ["site-a"],
}: {
  rows?: Array<Row | { schedule_definitions: null }>;
  count?: number;
  occurrenceError?: { code: string } | null;
  gembaError?: { code: string } | null;
  statusError?: { code: string } | null;
  unitIds?: string[] | null;
} = {}) {
  const occurrences = {
    select: vi.fn(() => occurrences),
    eq: vi.fn(() => occurrences),
    in: vi.fn(() => occurrences),
    order: vi.fn(() => occurrences),
    limit: vi.fn(async () => ({ data: rows, count, error: occurrenceError })),
  };
  const catalogues: Record<string, string> = {
    five_s_standards: "five-a",
    gemba_definitions: "gemba-a",
    training_courses: "course-a",
  };
  const lookupIn = vi.fn(
    async (table: string, _key: string, ids: string[]) => ({
      data: ids.includes(catalogues[table] ?? "")
        ? [{ id: catalogues[table] }]
        : [],
      error: table === "gemba_definitions" ? gembaError : null,
    }),
  );
  const from = vi.fn((table: string) => {
    if (table === "schedule_occurrences") return occurrences;
    const catalogue = {
      select: vi.fn(() => catalogue),
      eq: vi.fn(() => catalogue),
      in: (key: string, ids: string[]) => lookupIn(table, key, ids),
    };
    return catalogue;
  });
  const rpc = vi.fn(
    async (
      _name: string,
      args: { target_planned_local_date: string; target_timezone: string },
    ) => {
      // At 23:30 UTC, London is on the 18th and Berlin is already on the 19th.
      const today =
        args.target_timezone === "Europe/Berlin" ? "2026-12-19" : "2026-12-18";
      return {
        data:
          args.target_planned_local_date < today
            ? "missed"
            : args.target_planned_local_date === today
              ? "due"
              : "scheduled",
        error: statusError,
      };
    },
  );
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  return {
    from,
    lookupIn,
    occurrences,
    rpc,
    load: () =>
      loadWorkspaceOperationalSchedules({
        supabase,
        scope: { unitIds },
        organisationId: "org-a",
        now,
      }),
  };
}

describe("LeanAI workspace schedule occurrence summaries", () => {
  beforeEach(() => {
    grant.mockReset();
    grant.mockResolvedValue(true);
  });

  it("splits verified activity catalogues and counts only missed open occurrences in each timezone", async () => {
    const { load, occurrences, rpc, lookupIn } = setup({
      rows: [
        occurrence("2026-12-18", "five-a"),
        occurrence("2026-12-18", "gemba-a", "Europe/Berlin"),
        occurrence("2026-12-17", "five-a"),
        occurrence("2026-12-19", "five-a"),
        occurrence("2026-12-01", "course-a"),
      ],
    });
    expect(await load()).toEqual({
      fiveS: { scheduledOpen: 3, missedOrOverdue: 1 },
      gemba: { scheduledOpen: 1, missedOrOverdue: 1 },
    });
    expect(grant).toHaveBeenCalledWith("schedules.read");
    expect(occurrences.eq).toHaveBeenCalledWith("organisation_id", "org-a");
    expect(occurrences.eq).toHaveBeenCalledWith("lifecycle_status", "open");
    expect(occurrences.in).toHaveBeenCalledWith("site_unit_id", ["site-a"]);
    expect(lookupIn).toHaveBeenCalledWith(
      "training_courses",
      "id",
      expect.arrayContaining(["course-a"]),
    );
    expect(rpc).toHaveBeenCalledWith("derive_schedule_occurrence_status", {
      target_lifecycle_status: "open",
      target_planned_local_date: "2026-12-18",
      target_timezone: "Europe/Berlin",
      target_now: now,
    });
    expect(rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ target_planned_local_date: "2026-12-01" }),
    );
  });

  it("uses RLS without a site predicate for All sites, and remembers failed status derivation separately", async () => {
    const { load, occurrences } = setup({
      unitIds: null,
      rows: [occurrence("2026-12-18", "five-a")],
      statusError: { code: "XX000" },
    });
    expect(await load()).toEqual({
      fiveS: { scheduledOpen: 1, missedOrOverdue: "unavailable" },
      gemba: { scheduledOpen: 0, missedOrOverdue: 0 },
    });
    expect(occurrences.in).not.toHaveBeenCalled();
  });

  it("fails closed when the schedule table or parent definition is hidden", async () => {
    grant.mockResolvedValueOnce(false);
    const denied = setup();
    expect(await denied.load()).toEqual({
      fiveS: "restricted",
      gemba: "restricted",
    });
    expect(denied.from).not.toHaveBeenCalled();
    const hidden = setup({ rows: [{ schedule_definitions: null }] });
    expect(await hidden.load()).toEqual({
      fiveS: "restricted",
      gemba: "restricted",
    });
    expect(await setup({ occurrenceError: { code: "42501" } }).load()).toEqual({
      fiveS: "restricted",
      gemba: "restricted",
    });
  });

  it("does not guess activity type or publish partial counts above the bound", async () => {
    expect(
      await setup({ rows: [occurrence("2026-12-18", "unknown")] }).load(),
    ).toEqual({ fiveS: "unavailable", gemba: "unavailable" });
    const capped = setup({ count: WORKSPACE_SCHEDULE_READ_CAP + 1 });
    expect(await capped.load()).toEqual({
      fiveS: "unavailable",
      gemba: "unavailable",
    });
    expect(capped.occurrences.limit).toHaveBeenCalledWith(
      WORKSPACE_SCHEDULE_READ_CAP,
    );
    expect(capped.rpc).not.toHaveBeenCalled();
  });

  it("keeps an authorized empty scope distinct from probe failure", async () => {
    expect(await setup().load()).toEqual({
      fiveS: { scheduledOpen: 0, missedOrOverdue: 0 },
      gemba: { scheduledOpen: 0, missedOrOverdue: 0 },
    });
    expect(await setup({ occurrenceError: { code: "XX000" } }).load()).toEqual({
      fiveS: "unavailable",
      gemba: "unavailable",
    });
  });
});
