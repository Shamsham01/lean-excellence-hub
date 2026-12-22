import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceScheduleUpdateDraft,
  type WorkspaceScheduleUpdateProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceScheduleUpdate,
  applyWorkspaceScheduleUpdate,
} from "@/app/(platform)/platform/leanai/assistant/schedule-update-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { buildUpdateScheduleRpcArgs } from "@/lib/schedule/rpc-args";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { manage, grant, scoped, entitlement, scope, templates } = vi.hoisted(
  () => ({
    manage: vi.fn(),
    grant: vi.fn(),
    scoped: vi.fn(),
    entitlement: vi.fn(),
    scope: vi.fn(),
    templates: vi.fn(),
  }),
);
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: manage,
  currentMemberHasGrantPermission: grant,
  currentMemberHasScopedPermission: scoped,
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
vi.mock("@/modules/leanai-context/workspace/shopfloor-start-options", () => ({
  loadShopfloorTemplates: templates,
}));
const siteId = randomUUID(),
  unitId = randomUUID(),
  unit2 = randomUUID(),
  activityId = randomUUID(),
  orgId = randomUUID(),
  member = randomUUID(),
  sarah = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [{ id: siteId, name: "Packing", code: "PACK" }],
  locked: false,
};
const template = {
  id: activityId,
  label: "Workplace 5S",
  version: 1,
  versionId: randomUUID(),
  units: [
    { id: unitId, name: "Line 2" },
    { id: unit2, name: "Line 3" },
  ],
};
function proposal(
  overrides: Partial<WorkspaceScheduleUpdateDraft> = {},
): WorkspaceScheduleUpdateProposal {
  return {
    type: "schedule.update",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    project: null,
    problem_solving_case: null,
    why: "Change schedule",
    schedule: {
      operation: "update",
      target: "Weekly 5S",
      target_unit: null,
      activity_kind: null,
      activity: null,
      unit: null,
      title: null,
      frequency: null,
      interval: null,
      weekdays: ["tuesday"],
      monthly_day: null,
      start_date: null,
      local_time: null,
      all_day: null,
      end_date: null,
      clear_end_date: false,
      owner: null,
      description: null,
      clear_description: false,
      ...overrides,
    },
  };
}
type Row = Database["public"]["Tables"]["schedule_definitions"]["Row"];
function fixture(overrides: Partial<WorkspaceScheduleUpdateDraft> = {}) {
  const row: Row = {
    id: randomUUID(),
    organisation_id: orgId,
    site_unit_id: siteId,
    unit_id: unitId,
    activity_resource_id: activityId,
    title: "Weekly 5S",
    description: "Keep this description",
    owner_membership_id: member,
    recurrence: { frequency: "weekly", interval: 1, weekdays: ["monday"] },
    start_date: "2020-01-01",
    end_date: "2099-12-31",
    is_all_day: true,
    local_time: null,
    timezone: "Europe/London",
    status: "active",
    created_by_membership_id: member,
    created_at: "2020-01-01T00:00:00Z",
    updated_at: "2020-01-01T00:00:00Z",
    version_number: 1,
    calendar_state: null,
  };
  const rows = [row];
  const people = [
    { membership_id: sarah, display_name: "Sarah Jones", status: "active" },
  ];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_people_directory")
      return {
        data: { people, total_count: people.length, page_size: 100 },
        error: null,
      };
    if (name === "update_schedule_definition")
      Object.assign(row, {
        title: args.target_title,
        description: args.target_description ?? null,
        unit_id: args.target_unit_id,
        owner_membership_id: args.target_owner_membership_id,
        recurrence: args.target_recurrence,
        start_date: args.target_start_date,
        end_date: args.target_end_date ?? null,
        is_all_day: args.target_is_all_day,
        local_time: args.target_local_time ?? null,
      });
    else if (name === "deactivate_schedule_definition") row.status = "inactive";
    else if (name === "reactivate_schedule_definition") row.status = "active";
    else throw Error(name);
    row.version_number++;
    return { data: true, error: null };
  });
  const from = vi.fn((table: string) => {
    let filtered: Record<string, unknown>[] =
      table === "schedule_definitions"
        ? (rows as unknown as Record<string, unknown>[])
        : table === "five_s_standards"
          ? [
              {
                id: activityId,
                display_name: "Workplace 5S",
                organisation_id: orgId,
              },
            ]
          : table === "organisation_units"
            ? template.units.map((u) => ({ ...u, organisation_id: orgId }))
            : table === "organisation_memberships"
              ? [
                  {
                    id: member,
                    status: "active",
                    organisation_id: orgId,
                    display_name: "Me",
                  },
                  {
                    id: sarah,
                    status: "active",
                    organisation_id: orgId,
                    display_name: "Sarah Jones",
                  },
                ]
              : [];
    const q = {
      select: vi.fn(() => q),
      eq: vi.fn((k: string, v: unknown) => {
        filtered = filtered.filter((r) => r[k] === v);
        return q;
      }),
      in: vi.fn((k: string, v: unknown[]) => {
        filtered = filtered.filter((r) => v.includes(r[k]));
        return q;
      }),
      order: vi.fn(() => q),
      range: vi.fn(async () => ({ data: filtered, error: null })),
      maybeSingle: vi.fn(async () => ({
        data: filtered[0] ?? null,
        error: null,
      })),
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: filtered, error: null }).then(resolve),
    };
    return q;
  });
  const c = {
    supabase: { rpc, from } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(overrides),
  };
  return { c, row, rows, rpc, people };
}
beforeEach(() => {
  manage.mockReset().mockResolvedValue(true);
  grant.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset().mockResolvedValue({ unitIds: [siteId, unitId, unit2] });
  templates.mockReset().mockResolvedValue([template]);
});
describe("schedule.update", () => {
  it("parses lifecycle and edits strictly with existing shape", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    for (const operation of ["deactivate", "reactivate"] as const)
      expect(
        parseWorkspaceRecordProposal(proposal({ operation, weekdays: null })),
      ).toBeDefined();
    for (const d of [
      { target: randomUUID() },
      { unit: "<id>" },
      { operation: "delete" },
      { start_date: "2027-02-30" },
      { clear_end_date: true, end_date: "2099-01-01" },
      { clear_description: true, description: "text" },
      { operation: "deactivate" },
      { frequency: "once", interval: 2 },
      { all_day: true, local_time: "09:00" },
      { extra: "id" },
    ])
      expect(
        parseWorkspaceRecordProposal(
          proposal(d as Partial<WorkspaceScheduleUpdateDraft>),
        ),
      ).toBeUndefined();
  });
  it("preserves full payload and participants; recovery is version checked", async () => {
    const f = fixture({ owner: "Sarah Jones", all_day: false, unit: "Line 3" });
    const prep = await prepareWorkspaceScheduleUpdate(f.c);
    expect(prep.ok).toBe(true);
    if (!prep.ok) throw Error(prep.message);
    const p = prep.scheduleUpdatePlan;
    expect(p.after).toMatchObject({
      description: f.row.description,
      endDate: f.row.end_date,
      unitId: unit2,
      ownerMembershipId: sarah,
      localTime: "09:00:00",
      recurrence: { frequency: "weekly", weekdays: ["tuesday"] },
    });
    expect(await applyWorkspaceScheduleUpdate(f.c, p)).toMatchObject({
      ok: true,
      scheduleUpdated: "updated",
    });
    expect(f.rpc).toHaveBeenLastCalledWith(
      "update_schedule_definition",
      buildUpdateScheduleRpcArgs(f.row.id, p.after),
    );
    expect(f.rpc.mock.calls.at(-1)?.[1]).not.toHaveProperty(
      "target_participant_membership_ids",
    );
    expect(await applyWorkspaceScheduleUpdate(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(
      f.rpc.mock.calls.filter(([n]) => n === "update_schedule_definition"),
    ).toHaveLength(1);
  });
  it.each(["deactivate", "reactivate"] as const)(
    "performs %s once",
    async (operation) => {
      const f = fixture({ operation, weekdays: null });
      if (operation === "reactivate") f.row.status = "inactive";
      const p = await prepareWorkspaceScheduleUpdate(f.c);
      if (!p.ok) throw Error(p.message);
      expect(
        await applyWorkspaceScheduleUpdate(f.c, p.scheduleUpdatePlan),
      ).toMatchObject({ ok: true });
      expect(f.rpc).toHaveBeenCalledWith(operation + "_schedule_definition", {
        target_schedule_definition_id: f.row.id,
      });
      expect(
        await applyWorkspaceScheduleUpdate(f.c, p.scheduleUpdatePlan),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects a stale version", async () => {
    const f = fixture();
    const p = await prepareWorkspaceScheduleUpdate(f.c);
    if (!p.ok) throw Error(p.message);
    f.row.version_number++;
    expect(
      await applyWorkspaceScheduleUpdate(f.c, p.scheduleUpdatePlan),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("asks for target, operation, change and weekdays", async () => {
    for (const [d, field] of [
      [{ target: null }, "schedule_target"],
      [{ operation: null, weekdays: null }, "schedule_operation"],
      [{ weekdays: null }, "schedule_change"],
      [{ frequency: "weekly", weekdays: null }, "schedule_weekdays"],
    ] as const) {
      const f = fixture(d);
      if (field === "schedule_weekdays")
        f.row.recurrence = { frequency: "daily", interval: 1 };
      expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
        ok: false,
        questionCard: { questions: [{ field_key: field }] },
      });
    }
  });
  it.each([
    { target: "unknown" },
    { unit: "wrong site" },
    { start_date: "2020-02-01" },
    { owner: "Unknown" },
    { weekdays: ["monday"] },
    { operation: "reactivate", weekdays: null },
  ] as Partial<WorkspaceScheduleUpdateDraft>[])(
    "refuses invalid edits %j",
    async (d) =>
      expect(await prepareWorkspaceScheduleUpdate(fixture(d).c)).toMatchObject({
        ok: false,
      }),
  );
  it("uses exact title + current unit, not new unit, and excludes other site or training", async () => {
    const f = fixture({
      target: " weekly 5S ",
      target_unit: "Line 2",
      unit: "Line 3",
    });
    f.rows.push(
      { ...f.row, id: randomUUID(), unit_id: unit2 },
      { ...f.row, id: randomUUID(), site_unit_id: randomUUID() },
      { ...f.row, id: randomUUID(), activity_resource_id: randomUUID() },
    );
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: true,
      scheduleUpdatePlan: { scheduleId: f.row.id },
    });
    f.c.proposal = proposal();
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "schedule_target" }] },
    });
  });
  it("refuses permissions and entitlement", async () => {
    const f = fixture();
    manage.mockResolvedValue(false);
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    manage.mockResolvedValue(true);
    grant.mockResolvedValue(false);
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    entitlement.mockResolvedValue({ ok: false, error: "Not entitled" });
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: false,
      message: "Not entitled",
    });
  });
  it("clears fields and preserves recurrence when only fields change", async () => {
    const f = fixture({
      weekdays: null,
      clear_description: true,
      clear_end_date: true,
      title: "Renamed",
    });
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: true,
      scheduleUpdatePlan: {
        after: {
          description: null,
          endDate: null,
          title: "Renamed",
          recurrence: f.row.recurrence,
        },
      },
    });
  });
  it("refuses overlapping active duplicates", async () => {
    const f = fixture();
    f.rows.push({
      ...f.row,
      id: randomUUID(),
      title: "Duplicate recurrence",
      recurrence: { frequency: "weekly", interval: 1, weekdays: ["tuesday"] },
    });
    expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already exists"),
    });
  });
  it("normalises 2-week and monthly rules", async () => {
    for (const [d, expected] of [
      [
        { frequency: "biweekly" },
        { frequency: "weekly", interval: 2, weekdays: ["tuesday"] },
      ],
      [
        { frequency: "monthly", weekdays: null },
        { frequency: "monthly", monthly_day: 1 },
      ],
    ] as const) {
      const f = fixture(d as Partial<WorkspaceScheduleUpdateDraft>);
      expect(await prepareWorkspaceScheduleUpdate(f.c)).toMatchObject({
        ok: true,
        scheduleUpdatePlan: { after: { recurrence: expected } },
      });
    }
  });
  it("replays a signed approval and recovers a lost response", async () => {
    const f = fixture();
    const p = await prepareWorkspaceScheduleUpdate(f.c);
    if (!p.ok) throw Error(p.message);
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      throw Error("connection lost");
    });
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: orgId,
        membershipId: member,
        siteUnitId: siteId,
        siteMode: "site",
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const approvalToken = signWorkspaceApproval(binding, {
        scheduleUpdatePlan: p.scheduleUpdatePlan,
      })!;
      const args = {
        input: { ...binding, approvalToken },
        supabase: f.c.supabase,
        site,
        organisationId: orgId,
        membershipId: member,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
        recordType: "schedule",
        scheduleUpdated: "updated",
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each(["42501", "55000"])("maps RPC error %s", async (code) => {
    const f = fixture();
    const p = await prepareWorkspaceScheduleUpdate(f.c);
    if (!p.ok) throw Error(p.message);
    f.rpc.mockResolvedValueOnce({
      data: null,
      error: { code, message: "schedule definition is not active" },
    } as never);
    expect(
      await applyWorkspaceScheduleUpdate(f.c, p.scheduleUpdatePlan),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        code === "42501" ? "permission" : "active schedule",
      ),
    });
  });
  it("signs schedule updates distinctly", async () => {
    const f = fixture();
    const p = await prepareWorkspaceScheduleUpdate(f.c);
    if (!p.ok) throw Error(p.message);
    const binding = {
      proposal: f.c.proposal,
      organisationId: orgId,
      membershipId: member,
      siteUnitId: siteId,
      siteMode: "site" as const,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    expect(
      signWorkspaceApproval(binding, {
        scheduleUpdatePlan: p.scheduleUpdatePlan,
      }),
    ).toBeTruthy();
    expect(signWorkspaceApproval(binding)).toBeNull();
  });
});
