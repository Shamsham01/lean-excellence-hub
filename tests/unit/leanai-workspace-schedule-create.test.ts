import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceScheduleDraft,
  type WorkspaceScheduleProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceScheduleCreate,
  applyWorkspaceScheduleCreate,
} from "@/app/(platform)/platform/leanai/assistant/schedule-create-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { buildCreateScheduleRpcArgs } from "@/lib/schedule/rpc-args";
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
  otherId = randomUUID(),
  activityId = randomUUID(),
  orgId = randomUUID(),
  member = randomUUID(),
  sarah = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [{ id: siteId, name: "Packing Bakery", code: "PACK" }],
  locked: false,
};
const defaultTemplate = {
  id: activityId,
  versionId: randomUUID(),
  version: 1,
  label: "Workplace 5S",
  units: [{ id: unitId, name: "Line 2" }],
};
function proposal(
  overrides: Partial<WorkspaceScheduleDraft> = {},
): WorkspaceScheduleProposal {
  return {
    type: "schedule.create",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    problem_solving_case: null,
    project: null,
    why: "Schedule audit",
    schedule: {
      activity_kind: "five_s",
      activity: null,
      unit: null,
      title: null,
      frequency: "weekly",
      interval: null,
      weekdays: ["monday"],
      monthly_day: null,
      start_date: "2099-01-04",
      local_time: "09:00",
      all_day: null,
      end_date: null,
      owner: null,
      description: null,
      ...overrides,
    },
  };
}
type Row = Database["public"]["Tables"]["schedule_definitions"]["Row"];
function fixture(overrides: Partial<WorkspaceScheduleDraft> = {}) {
  const rows: Row[] = [];
  const people = [
    { membership_id: sarah, display_name: "Sarah Jones", status: "active" },
  ];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_people_directory")
      return {
        data: { people, total_count: people.length, page_size: 100 },
        error: null,
      };
    if (name !== "create_schedule_definition") throw new Error(name);
    const row: Row = {
      id: randomUUID(),
      organisation_id: orgId,
      site_unit_id: siteId,
      unit_id: args.target_unit_id as string,
      activity_resource_id: args.target_activity_resource_id as string,
      title: args.target_title as string,
      description: (args.target_description as string) ?? null,
      owner_membership_id: args.target_owner_membership_id as string,
      recurrence: args.target_recurrence as Row["recurrence"],
      start_date: args.target_start_date as string,
      end_date: (args.target_end_date as string) ?? null,
      is_all_day: args.target_is_all_day as boolean,
      local_time: (args.target_local_time as string) ?? null,
      timezone: "Europe/London",
      status: "active",
      created_by_membership_id: member,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      version_number: 1,
      calendar_state: null,
    };
    rows.push(row);
    return { data: row.id, error: null };
  });
  const from = vi.fn((table: string) => {
    let filtered = rows.slice();
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((field: string, value: unknown) => {
        if (table === "schedule_definitions")
          filtered = filtered.filter(
            (row) => row[field as keyof Row] === value,
          );
        return query;
      }),
      order: vi.fn(() => query),
      range: vi.fn(async () => ({ data: filtered, error: null })),
      maybeSingle: vi.fn(async () => ({
        data:
          table === "organisations"
            ? { time_zone: "Europe/London" }
            : { id: member, status: "active" },
        error: null,
      })),
    };
    return query;
  });
  const c = {
    supabase: { rpc, from } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(overrides),
  };
  return { c, rpc, people, rows };
}
beforeEach(() => {
  manage.mockReset().mockResolvedValue(true);
  grant.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset().mockResolvedValue({ unitIds: [siteId, unitId] });
  templates.mockReset().mockResolvedValue([defaultTemplate]);
});
describe("schedule.create", () => {
  it("strictly parses valid schedule payloads and preserves legacy signing shape", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(
      parseWorkspaceRecordProposal(
        proposal({
          activity_kind: "gemba",
          frequency: "monthly",
          weekdays: null,
          monthly_day: 31,
        }),
      ),
    ).toBeDefined();
    const legacy = {
      type: "action.create",
      suggestion: null,
      unit: null,
      action: {
        title: "Fix",
        description: null,
        priority: "normal",
        due_date: null,
        assignee_membership_id: null,
      },
      why: "Fix it",
    };
    expect(parseWorkspaceRecordProposal({ ...legacy, schedule: null })).toEqual(
      parseWorkspaceRecordProposal(legacy),
    );
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        schedule: proposal().schedule,
      }),
    ).toBeUndefined();
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("schedule");
    expect(schema.properties.type.enum).toContain("schedule.create");
  });
  it.each([
    { activity: randomUUID() },
    { unit: "<script>" },
    { owner: "A\u0000B" },
    { activity_kind: "training" },
    { start_date: "2027-02-29" },
    { end_date: "2098-01-01" },
    { local_time: "24:00" },
    { all_day: true },
    { weekdays: ["funday"] },
    { weekdays: ["monday", "monday"] },
    { frequency: "once", interval: 1, weekdays: null },
    { monthly_day: 31 },
    { frequency: "monthly", weekdays: null, monthly_day: 32 },
    { frequency: "biweekly", interval: 3 },
    { id: randomUUID() },
  ])("rejects invalid schedule: %j", (overrides) => {
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        schedule: { ...proposal().schedule, ...overrides },
      }),
    ).toBeUndefined();
  });
  it("rejects All sites, no entitlement, or missing permissions", async () => {
    const { c } = fixture();
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        site: { ...site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    entitlement.mockResolvedValueOnce({ ok: false, error: "Upgrade billing" });
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      message: "Upgrade billing",
    });
    manage.mockResolvedValueOnce(false);
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    grant.mockResolvedValueOnce(false);
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("read"),
    });
  });
  it("selects single published activity and applicable unit, builds preview and exact RPC args", async () => {
    const { c, rpc } = fixture();
    const prepared = await prepareWorkspaceScheduleCreate(c);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error(prepared.message);
    expect(templates).toHaveBeenCalledWith(
      c.supabase,
      orgId,
      site,
      "fiveS",
      "schedule",
    );
    expect(prepared.scheduleCreatePlan).toMatchObject({
      unitId,
      activityResourceId: activityId,
      ownerMembershipId: member,
      recurrence: { frequency: "weekly", interval: 1, weekdays: ["monday"] },
      localTime: "09:00:00",
      title: "Workplace 5S – Line 2",
    });
    expect(prepared.preview.changes).toContainEqual({
      label: "Time",
      value: "09:00, Europe/London",
    });
    expect(rpc).not.toHaveBeenCalled();
    const result = await applyWorkspaceScheduleCreate(
      c,
      prepared.scheduleCreatePlan,
      prepared.scheduleCreatePlan.preparedAt,
    );
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith(
      "create_schedule_definition",
      buildCreateScheduleRpcArgs(prepared.scheduleCreatePlan),
    );
    expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty(
      "target_participant_membership_ids",
    );
  });
  it("asks grounded questions rather than inventing names", async () => {
    const { c } = fixture({ activity_kind: null });
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "schedule_activity_kind" }] },
    });
    const other = {
      ...defaultTemplate,
      id: randomUUID(),
      label: "Second standard",
    };
    templates.mockResolvedValue([defaultTemplate, other]);
    expect(
      await prepareWorkspaceScheduleCreate({ ...c, proposal: proposal() }),
    ).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "schedule_activity",
            options: [
              { label: "Workplace 5S", value: "Workplace 5S" },
              { label: "Second standard", value: "Second standard" },
            ],
          },
        ],
      },
    });
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ activity: "Unknown" }),
      }),
    ).toMatchObject({ ok: false, message: expect.stringContaining("Unknown") });
    templates.mockResolvedValue([
      defaultTemplate,
      { ...other, label: "workplace 5s" },
    ]);
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ activity: "Workplace 5S" }),
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    templates.mockResolvedValue([
      { ...defaultTemplate, units: [{ id: otherId, name: "Other" }] },
    ]);
    expect(
      await prepareWorkspaceScheduleCreate({ ...c, proposal: proposal() }),
    ).toMatchObject({ ok: false });
    templates.mockResolvedValue([defaultTemplate]);
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ unit: "Wrong" }),
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("not applicable"),
    });
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ weekdays: null }),
      }),
    ).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "schedule_weekdays" }] },
    });
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ start_date: null }),
      }),
    ).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "schedule_start_date" }] },
    });
  });
  it.each([
    [
      { frequency: "once", weekdays: null },
      { frequency: "once", interval: 1 },
    ],
    [
      { frequency: "daily", weekdays: null, interval: 3 },
      { frequency: "daily", interval: 3 },
    ],
    [
      { frequency: "biweekly" },
      { frequency: "weekly", interval: 2, weekdays: ["monday"] },
    ],
    [
      { frequency: "monthly", weekdays: null },
      { frequency: "monthly", interval: 1, monthly_day: 4 },
    ],
    [
      { frequency: "monthly", weekdays: null, monthly_day: 31 },
      { frequency: "monthly", interval: 1, monthly_day: 31 },
    ],
  ] as const)("normalises recurrence %j", async (input, expected) => {
    const { c } = fixture({
      ...input,
      local_time: null,
      all_day: null,
    } as Partial<WorkspaceScheduleDraft>);
    const p = await prepareWorkspaceScheduleCreate(c);
    expect(p).toMatchObject({
      ok: true,
      scheduleCreatePlan: {
        recurrence: expected,
        isAllDay: true,
        localTime: null,
      },
    });
  });
  it("rejects past dates and verifies owners against current directory", async () => {
    const { c, people } = fixture({
      owner: "Sarah Jones",
      end_date: "2099-01-30",
    });
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: true,
      scheduleCreatePlan: { ownerMembershipId: sarah, endDate: "2099-01-30" },
    });
    people.push({ ...people[0]!, membership_id: randomUUID() });
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ owner: "Unknown" }),
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    expect(
      await prepareWorkspaceScheduleCreate({
        ...c,
        proposal: proposal({ start_date: "2000-01-01" }),
      }),
    ).toMatchObject({ ok: false, message: "The start date is in the past." });
  });
  it("recovers a lost response, refuses a duplicate, and revalidates stale plans", async () => {
    const { c, rpc } = fixture();
    const p = await prepareWorkspaceScheduleCreate(c);
    if (!p.ok) throw new Error(p.message);
    const original = rpc.getMockImplementation()!;
    rpc.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      throw new Error("connection lost");
    });
    const result = await applyWorkspaceScheduleCreate(
      c,
      p.scheduleCreatePlan,
      p.scheduleCreatePlan.preparedAt,
    );
    expect(result).toMatchObject({ ok: true, alreadyCreated: true });
    expect(
      await applyWorkspaceScheduleCreate(
        c,
        p.scheduleCreatePlan,
        p.scheduleCreatePlan.preparedAt,
      ),
    ).toMatchObject({ ok: true, alreadyCreated: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await prepareWorkspaceScheduleCreate(c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already exists"),
      href: expect.stringMatching(/\/platform\/schedule\//),
    });
    templates.mockResolvedValue([{ ...defaultTemplate, id: randomUUID() }]);
    expect(
      await applyWorkspaceScheduleCreate(
        c,
        p.scheduleCreatePlan,
        p.scheduleCreatePlan.preparedAt,
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("plan changed"),
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("maps a definite RPC error and signs/replays exactly one approval", async () => {
    const { c, rpc } = fixture();
    const p = await prepareWorkspaceScheduleCreate(c);
    if (!p.ok) throw new Error(p.message);
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501" },
    } as never);
    expect(
      await applyWorkspaceScheduleCreate(
        c,
        p.scheduleCreatePlan,
        p.scheduleCreatePlan.preparedAt,
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: c.proposal,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
        organisationId: orgId,
        membershipId: member,
        siteUnitId: siteId,
        siteMode: "site",
      };
      const approvalToken = signWorkspaceApproval(binding, {
        scheduleCreatePlan: p.scheduleCreatePlan,
      })!;
      const args = {
        input: { ...binding, approvalToken },
        supabase: c.supabase,
        site,
        organisationId: orgId,
        membershipId: member,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "schedule",
        href: expect.stringMatching(/\/platform\/schedule\//),
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(rpc).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("does not redispatch an unconfirmed save before recovery", async () => {
    const { c, rpc } = fixture();
    const p = await prepareWorkspaceScheduleCreate(c);
    if (!p.ok) throw new Error(p.message);
    rpc.mockRejectedValueOnce(new Error("lost response"));
    expect(
      await applyWorkspaceScheduleCreate(
        c,
        p.scheduleCreatePlan,
        p.scheduleCreatePlan.preparedAt,
      ),
    ).toMatchObject({ ok: false });
    expect(
      await applyWorkspaceScheduleCreate(
        c,
        p.scheduleCreatePlan,
        p.scheduleCreatePlan.preparedAt,
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("could not be confirmed"),
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
