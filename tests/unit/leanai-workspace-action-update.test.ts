import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceActionUpdate,
  type WorkspaceActionUpdateProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceActionUpdate,
  applyWorkspaceActionUpdate,
} from "@/app/(platform)/platform/leanai/assistant/action-update-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { grant, scope } = vi.hoisted(() => ({
  grant: vi.fn(async (...args: [string]) => args.length === 1),
  scope: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasGrantPermission: grant,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
const siteId = randomUUID(),
  otherSite = randomUUID(),
  orgId = randomUUID(),
  member = randomUUID(),
  sarah = randomUUID();
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteId,
  sites: [
    { id: siteId, name: "Packing site", code: "packing" },
    { id: otherSite, name: "Other", code: "other" },
  ],
  locked: false,
};
const change = (
  action = "ACT-000001",
  extra: Partial<WorkspaceActionUpdate> = {},
): WorkspaceActionUpdate => ({
  action,
  status: null,
  due_date: null,
  clear_due_date: false,
  priority: null,
  assignee: null,
  ...extra,
});
const proposal = (
  ...updates: WorkspaceActionUpdate[]
): WorkspaceActionUpdateProposal => ({
  type: "action.update",
  suggestion: null,
  unit: null,
  action: { updates },
  why: "Update requested Action",
});
type Row = {
  id: string;
  action_number: string;
  title: string;
  status: string;
  priority: string;
  due_at: string | null;
  unit_id: string;
  site_unit_id: string;
  version: number;
  assignees: { membership_id: string; display_name: string }[];
  permissions: Record<string, boolean>;
};
const row = (number: string, title: string, siteUnitId = siteId): Row => ({
  id: randomUUID(),
  action_number: number,
  title,
  status: "open",
  priority: "normal",
  due_at: null,
  unit_id: siteUnitId,
  site_unit_id: siteUnitId,
  version: 1,
  assignees: [],
  permissions: {
    can_update: true,
    can_assign: true,
    can_complete: true,
    can_start: true,
    can_reopen: true,
    can_cancel: true,
  },
});
function fixture() {
  const rows = [
    row("ACT-000001", "Guard   Line 2"),
    row("ACT-000002", "Check packing"),
    row("ACT-000003", "Other Action", otherSite),
  ];
  const directory = [
    { membership_id: sarah, display_name: "Sarah Jones", status: "active" },
  ];
  const from = vi.fn((table: string) => {
    expect(table).toBe("actions");
    let selected = [...rows];
    const q = {
      select: vi.fn(() => q),
      eq: vi.fn(() => q),
      in: vi.fn((_column: string, ids: string[]) => {
        selected = selected.filter((r) => ids.includes(r.site_unit_id));
        return q;
      }),
      order: vi.fn(() => q),
      range: vi.fn(async () => ({ data: selected, error: null })),
    };
    return q;
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_people_directory")
      return {
        data: {
          people: directory,
          total_count: directory.length,
          page_size: 100,
        },
        error: null,
      };
    const d = rows.find((r) => r.id === args.target_action_id);
    if (name === "get_action_detail")
      return { data: d ? structuredClone(d) : null, error: null };
    if (!d) throw Error("Missing Action");
    if (name !== "set_action_assignee")
      expect(args.target_expected_version).toBe(d.version);
    if (name === "update_action") {
      expect(args.target_title).toBeNull();
      expect(args.target_description).toBeNull();
      if (args.target_priority) d.priority = String(args.target_priority);
      if (args.target_clear_due_at) d.due_at = null;
      else if (args.target_due_at) d.due_at = String(args.target_due_at);
    } else if (name === "set_action_assignee") {
      d.assignees = args.target_membership_id
        ? [
            {
              membership_id: String(args.target_membership_id),
              display_name: "Assignee",
            },
          ]
        : [];
    } else if (name === "complete_action") d.status = "completed";
    else if (name === "reopen_action") d.status = "open";
    else if (name === "transition_action_status")
      d.status = String(args.target_to_status);
    else throw Error("Unexpected RPC " + name);
    d.version++;
    return { data: true, error: null };
  });
  const ctx = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
  };
  const prepare = (p: WorkspaceActionUpdateProposal) =>
    prepareWorkspaceActionUpdate({ ...ctx, proposal: p });
  const writes = () =>
    rpc.mock.calls.filter(
      ([name]) => !["get_action_detail", "get_people_directory"].includes(name),
    );
  return { rows, directory, rpc, ctx, prepare, writes };
}
beforeEach(() => {
  grant.mockReset().mockResolvedValue(true);
  scope.mockReset().mockResolvedValue({ unitIds: [siteId] });
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
});
afterEach(() => vi.unstubAllEnvs());
describe("action.update", () => {
  it("parses exact update shape and rejects invalid inputs without affecting create", () => {
    const valid = proposal(
      change("ACT-000001", {
        status: "completed",
        due_date: "2027-01-08",
        priority: "high",
        assignee: "Sarah Jones",
      }),
    );
    expect(parseWorkspaceRecordProposal(valid)).toEqual(valid);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.properties.type.enum).toContain("action.update");
    const updateShape = schema.properties.action.anyOf[1].anyOf.find(
      (shape) => "updates" in shape.properties,
    );
    if (!updateShape || !("updates" in updateShape.properties))
      throw Error("Missing update schema");
    expect(updateShape.properties.updates.items.required).toEqual([
      "action",
      "status",
      "due_date",
      "clear_due_date",
      "priority",
      "assignee",
    ]);
    for (const item of [
      change(),
      change(randomUUID(), { status: "completed" }),
      change("A", { status: "verified" as never }),
      change("A", { due_date: "2026-02-30" }),
      change("A", { due_date: "2026-01-02", clear_due_date: true }),
      change("<bad>", { status: "completed" }),
      change("A", { assignee: randomUUID() }),
      { ...change("A", { status: "completed" }), id: "bad" },
    ]) {
      expect(parseWorkspaceRecordProposal(proposal(item))).toBeUndefined();
    }
    expect(
      parseWorkspaceRecordProposal(
        proposal(
          change("A", { status: "open" }),
          change("a", { priority: "high" }),
        ),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        proposal(
          ...Array.from({ length: 6 }, (_, i) =>
            change("A" + i, { status: "open" }),
          ),
        ),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal({
        type: "action.create",
        suggestion: null,
        unit: null,
        action: {
          title: "Create",
          description: null,
          priority: "normal",
          due_date: null,
          assignee_membership_id: null,
        },
        why: "Create",
      }),
    ).toBeDefined();
  });
  it("uses fixed status choices and free-text references and assignees", () => {
    const result = groundWorkspaceQuestionCard(
      {
        questions: ["action_reference", "action_status", "action_assignee"].map(
          (field_key, i) => ({
            id: "q" + i,
            prompt: "Choose",
            field_key: field_key as "action_reference",
            options: [{ label: "Invented", value: "invented" }],
            allow_custom: false,
          }),
        ),
      },
      undefined,
    );
    expect(
      result.card?.questions.map((q) => [
        q.field_key,
        q.options.length,
        q.allow_custom,
      ]),
    ).toEqual([
      ["action_reference", 0, true],
      ["action_status", 4, false],
      ["action_assignee", 0, true],
    ]);
  });
  it("resolves exact number and normalised title, refuses other site and ambiguity", async () => {
    const f = fixture();
    expect(
      await f.prepare(proposal(change("act-000001", { status: "completed" }))),
    ).toMatchObject({ ok: true });
    expect(
      await f.prepare(
        proposal(change(" guard line 2 ", { status: "completed" })),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await f.prepare(proposal(change("ACT-000003", { status: "completed" }))),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.rows[1]!.title = "Guard Line 2";
    expect(
      await f.prepare(
        proposal(change("Guard Line 2", { status: "completed" })),
      ),
    ).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "action_reference",
            options: [
              { value: "ACT-000001", label: expect.any(String) },
              { value: "ACT-000002", label: expect.any(String) },
            ],
          },
        ],
      },
    });
    expect(
      await f.prepare(proposal(change("ACT-000002", { status: "completed" }))),
    ).toMatchObject({ ok: true });
    expect(
      await f.prepare(
        proposal(
          change("ACT-000002", { status: "completed" }),
          change("Guard Line 2", { status: "completed" }),
        ),
      ),
    ).toMatchObject({ ok: false });
    expect(f.writes()).toHaveLength(0);
  });
  it.each([
    ["open", "in_progress"],
    ["open", "completed"],
    ["in_progress", "completed"],
    ["open", "cancelled"],
    ["completed", "open"],
    ["cancelled", "open"],
    ["in_progress", "open"],
  ])("prepares %s → %s", async (from, to) => {
    const f = fixture();
    f.rows[0]!.status = from;
    expect(
      await f.prepare(
        proposal(
          change("ACT-000001", {
            status: to as WorkspaceActionUpdate["status"],
          }),
        ),
      ),
    ).toMatchObject({ ok: true });
  });
  it("refuses disallowed status, closed edits, verified and no-op", async () => {
    const f = fixture();
    expect(
      await f.prepare(proposal(change("ACT-000001", { status: "open" }))),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("up to date"),
    });
    f.rows[0]!.status = "completed";
    expect(
      await f.prepare(proposal(change("ACT-000001", { status: "cancelled" }))),
    ).toMatchObject({ ok: false });
    expect(
      await f.prepare(proposal(change("ACT-000001", { priority: "high" }))),
    ).toMatchObject({ ok: false, message: expect.stringContaining("closed") });
    expect(
      await f.prepare(
        proposal(
          change("ACT-000001", {
            status: "open",
            priority: "high",
            assignee: "me",
          }),
        ),
      ),
    ).toMatchObject({ ok: true });
    f.rows[0]!.status = "verified";
    expect(
      await f.prepare(proposal(change("ACT-000001", { status: "open" }))),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("Verified"),
    });
  });
  it("checks site and granular permissions", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceActionUpdate({
        ...f.ctx,
        site: { ...site, mode: "all", activeSiteId: null },
        proposal: proposal(change("ACT-000001", { status: "completed" })),
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    grant.mockResolvedValueOnce(false);
    expect(
      await f.prepare(proposal(change("ACT-000001", { status: "completed" }))),
    ).toMatchObject({ ok: false, message: expect.stringContaining("read") });
    for (const [flag, update] of [
      ["can_complete", { status: "completed" }],
      ["can_cancel", { status: "cancelled" }],
      ["can_update", { priority: "high" }],
      ["can_assign", { assignee: "me" }],
      ["can_start", { status: "in_progress" }],
    ] as const) {
      f.rows[0]!.permissions[flag] = false;
      expect(
        await f.prepare(proposal(change("ACT-000001", update))),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining("permission"),
      });
      f.rows[0]!.permissions[flag] = true;
    }
    f.rows[0]!.status = "completed";
    f.rows[0]!.permissions.can_reopen = false;
    expect(
      await f.prepare(proposal(change("ACT-000001", { status: "open" }))),
    ).toMatchObject({ ok: false });
  });
  it("resolves names through paged directory, me and unassigned; rejects missing/ambiguous people", async () => {
    const f = fixture();
    const p = await f.prepare(
      proposal(
        change("ACT-000001", {
          assignee: "Sarah Jones",
          due_date: "2027-01-08",
          priority: "high",
        }),
      ),
    );
    expect(p).toMatchObject({
      ok: true,
      actionUpdatePlan: {
        entries: [
          {
            after: {
              assignees: [sarah],
              dueAt: "2027-01-08T12:00:00.000Z",
              priority: "high",
            },
          },
        ],
      },
    });
    expect(f.rpc).toHaveBeenCalledWith(
      "get_people_directory",
      expect.objectContaining({
        target_site_unit_id: siteId,
        target_status: "active",
      }),
    );
    expect(
      await f.prepare(proposal(change("ACT-000001", { assignee: "Unknown" }))),
    ).toMatchObject({ ok: false });
    f.directory.push({
      membership_id: randomUUID(),
      display_name: "Sarah Jones",
      status: "active",
    });
    expect(
      await f.prepare(
        proposal(change("ACT-000001", { assignee: "Sarah Jones" })),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
    expect(
      await f.prepare(proposal(change("ACT-000001", { assignee: "me" }))),
    ).toMatchObject({
      ok: true,
      actionUpdatePlan: { entries: [{ after: { assignees: [member] } }] },
    });
    f.rows[0]!.assignees = [{ membership_id: sarah, display_name: "Sarah" }];
    f.rows[0]!.due_at = "2026-12-18T14:00:00.000Z";
    expect(
      await f.prepare(
        proposal(
          change("ACT-000001", {
            assignee: "unassigned",
            clear_due_date: true,
          }),
        ),
      ),
    ).toMatchObject({
      ok: true,
      actionUpdatePlan: {
        entries: [{ after: { assignees: [], dueAt: null } }],
      },
    });
  });
  it("keeps an existing due date on the same calendar day and searches every people page", async () => {
    const f = fixture();
    f.rows[0]!.due_at = "2027-01-08T08:00:00.000Z";
    expect(
      await f.prepare(
        proposal(change("ACT-000001", { due_date: "2027-01-08" })),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("up to date"),
    });
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async (name, args) => {
      if (name !== "get_people_directory") return original(name, args);
      const page = args.target_page;
      return {
        data: {
          people:
            page === 1
              ? [
                  {
                    membership_id: randomUUID(),
                    display_name: "Other person",
                    status: "active",
                  },
                ]
              : [
                  {
                    membership_id: sarah,
                    display_name: "Sarah Jones",
                    status: "active",
                  },
                ],
          total_count: 2,
          page_size: 1,
        },
        error: null,
      };
    });
    expect(
      await f.prepare(
        proposal(change("ACT-000001", { assignee: "Sarah Jones" })),
      ),
    ).toMatchObject({
      ok: true,
      actionUpdatePlan: { entries: [{ after: { assignees: [sarah] } }] },
    });
    expect(f.rpc).toHaveBeenCalledWith(
      "get_people_directory",
      expect.objectContaining({ target_page: 2, target_site_unit_id: siteId }),
    );
  });
  it("fields then assign then complete with fresh versions, explicit signed approval and replay", async () => {
    const f = fixture(),
      p = proposal(
        change("ACT-000001", {
          status: "completed",
          due_date: "2027-01-08",
          priority: "urgent",
          assignee: "me",
        }),
      );
    const prepared = await f.prepare(p);
    if (!prepared.ok) throw Error(prepared.message);
    expect(f.writes()).toHaveLength(0);
    const binding = {
      proposal: p,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
      organisationId: orgId,
      membershipId: member,
      siteMode: "site",
      siteUnitId: siteId,
    };
    const approvalToken = signWorkspaceApproval(binding, {
      actionUpdatePlan: prepared.actionUpdatePlan,
    })!;
    const input = { ...binding, approvalToken };
    const apply = (unitRetryToken?: string) =>
      applyValidatedWorkspaceProposal({
        ...f.ctx,
        input: { ...input, ...(unitRetryToken ? { unitRetryToken } : {}) },
      });
    expect(await apply()).toMatchObject({
      ok: true,
      recordType: "action",
      actionUpdated: true,
      href: "/platform/actions/" + f.rows[0]!.id,
    });
    expect(f.writes()).toEqual([
      [
        "update_action",
        {
          target_action_id: f.rows[0]!.id,
          target_title: null,
          target_description: null,
          target_due_at: "2027-01-08T12:00:00.000Z",
          target_priority: "urgent",
          target_clear_due_at: false,
          target_expected_version: 1,
        },
      ],
      [
        "set_action_assignee",
        { target_action_id: f.rows[0]!.id, target_membership_id: member },
      ],
      [
        "complete_action",
        { target_action_id: f.rows[0]!.id, target_expected_version: 3 },
      ],
    ]);
    expect(await apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.writes()).toHaveLength(3);
  });
  it("reopens first, verifies version, and refuses stale data before writing", async () => {
    const f = fixture();
    f.rows[0]!.status = "cancelled";
    f.rows[0]!.due_at = "2026-12-18T12:00:00.000Z";
    const p = await f.prepare(
      proposal(change("ACT-000001", { status: "open", clear_due_date: true })),
    );
    if (!p.ok) throw Error(p.message);
    const apply = () =>
      applyWorkspaceActionUpdate({
        ...f.ctx,
        plan: p.actionUpdatePlan,
        progress: [],
        rememberProgress: vi.fn(),
      });
    f.rows[0]!.version++;
    expect(await apply()).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.writes()).toHaveLength(0);
    f.rows[0]!.version--;
    expect(await apply()).toMatchObject({ ok: true });
    expect(f.writes().map(([name]) => name)).toEqual([
      "reopen_action",
      "update_action",
    ]);
    expect(f.writes()[1]?.[1]).toMatchObject({
      target_clear_due_at: true,
      target_due_at: null,
      target_expected_version: 2,
    });
    expect(await apply()).toMatchObject({ ok: true, already: true });
    expect(f.writes()).toHaveLength(2);
  });
  it("recovers a lost successful mutation using signed progress without duplicate writes", async () => {
    const f = fixture(),
      p = proposal(
        change("ACT-000001", { priority: "high", status: "completed" }),
        change("ACT-000002", { status: "in_progress" }),
      );
    const prepared = await f.prepare(p);
    if (!prepared.ok) throw Error(prepared.message);
    const binding = {
      proposal: p,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
      organisationId: orgId,
      membershipId: member,
      siteMode: "site",
      siteUnitId: siteId,
    };
    const token = signWorkspaceApproval(binding, {
      actionUpdatePlan: prepared.actionUpdatePlan,
    })!;
    const original = f.rpc.getMockImplementation()!;
    let lost = false;
    f.rpc.mockImplementation(async (name, args) => {
      const response = await original(name, args);
      if (name === "update_action" && !lost) {
        lost = true;
        throw Error("Lost response");
      }
      return response;
    });
    const apply = (unitRetryToken?: string) =>
      applyValidatedWorkspaceProposal({
        ...f.ctx,
        input: {
          ...binding,
          approvalToken: token,
          ...(unitRetryToken ? { unitRetryToken } : {}),
        },
      });
    const first = await apply();
    expect(first).toMatchObject({
      ok: false,
      unitRetryToken: expect.any(String),
      message: expect.stringContaining("Not attempted"),
    });
    if (first.ok || !first.unitRetryToken) throw Error("no retry");
    expect(await apply(first.unitRetryToken + "bad")).toMatchObject({
      ok: false,
    });
    expect(await apply(first.unitRetryToken)).toMatchObject({
      ok: true,
      multipleActions: true,
      href: "/platform/actions",
    });
    expect(f.writes().map(([name]) => name)).toEqual([
      "update_action",
      "complete_action",
      "transition_action_status",
    ]);
    expect(f.rows[0]!.version).toBe(3);
  });
});
