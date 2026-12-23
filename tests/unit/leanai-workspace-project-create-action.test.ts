import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceProjectActionProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceProjectAction,
  applyWorkspaceProjectAction,
} from "@/app/(platform)/platform/leanai/assistant/project-action-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope } = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: vi.fn(),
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
type Draft = WorkspaceProjectActionProposal["project_action"];
function proposal(d: Partial<Draft> = {}): WorkspaceProjectActionProposal {
  return {
    type: "project.create_action",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    problem_solving_case: null,
    project: null,
    schedule: null,
    suggestion_review: null,
    recognition: null,
    suggestion_implementation: null,
    suggestion_project: null,
    suggestion_action: null,
    project_benefit: null,
    project_action: {
      target: "PROJ-2026-0007",
      due_date: null,
      title: "Fit guard",
      description: null,
      ...d,
    },
    why: "Create linked Action",
  };
}
function fixture(d: Partial<Draft> = {}) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    creator = randomUUID(),
    id = randomUUID(),
    unitId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row = {
    id,
    organisation_id: orgId,
    site_unit_id: siteId,
    unit_id: unitId,
    created_by_membership_id: creator,
    project_number: "PROJ-2026-0007",
    title: "Guard retrofit",
    status: "draft",
    updated_at: "2026-12-20T10:00:00Z",
  };
  const records = [row],
    actions: Record<string, unknown>[] = [],
    links: Record<string, unknown>[] = [];
  let detailFails = false,
    snapshotFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "ci_projects"
        ? [...records]
        : table === "organisation_units"
          ? [{ id: unitId, organisation_id: orgId, name: "Line 2" }]
          : table === "actions"
            ? visible
              ? [...actions]
              : []
            : table === "ci_project_action_context"
              ? [...links]
              : [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        data = data.filter((r) => v.includes(r[k]));
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error:
          (table === "ci_project_action_context" && snapshotFails) ||
          (table === "actions" && detailFails)
            ? { message: "snapshot failed" }
            : null,
      }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
    };
    return q;
  });
  const mutate = vi.fn(
    async (
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      const bid = randomUUID();
      const b = {
        id: bid,
        organisation_id: orgId,
        site_unit_id: siteId,
        unit_id: unitId,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
        title: args.target_title,
        description: args.target_description ?? null,
        due_at: args.target_due_at ?? null,
        priority: "normal",
        action_number: "ACT-2026-0001",
        status: "open",
      };
      actions.push(b);
      links.push({
        id: randomUUID(),
        organisation_id: orgId,
        project_id: id,
        action_id: bid,
        project_phase_id: null,
        created_by_membership_id: member,
        created_at: b.created_at,
      });
      return { data: bid, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "create_project_action") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(d),
    userTexts: ["Create an Action for PROJ-2026-0007: Fit guard"],
  };
  return {
    c,
    row,
    records,
    actions,
    links,
    mutate,
    rpc,
    id,
    siteId,
    unitId,
    creator,
    failDetail: () => {
      detailFails = true;
    },
    failSnapshot: () => {
      snapshotFails = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceProjectAction(f.c);
  if (!r.ok) throw Error(r.message);
  return r.projectActionPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("project.create_action", () => {
  it("strict parser and nullable schema preserve older proposals", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    const partial = proposal({ target: null, title: null });
    expect(parseWorkspaceRecordProposal(partial)).toEqual(partial);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("project_action");
    expect(schema.properties.type.enum).toContain("project.create_action");
    const legacy = {
      type: "action.create",
      suggestion: null,
      unit: null,
      why: "Create",
      action: {
        title: "Inspect",
        description: null,
        due_date: null,
        priority: "normal",
        assignee_membership_id: null,
      },
    };
    expect(
      parseWorkspaceRecordProposal({ ...legacy, project_action: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        project_action: proposal().project_action,
      }),
    ).toBeUndefined();
  });
  it.each([
    { target: randomUUID() },
    { target: "<id>" },
    { target: "x".repeat(161) },
    { title: "x".repeat(201) },
    { description: "x".repeat(501) },
    { description: "bad\ntext" },
    { due_date: "2027-02-30" },
    { title: "" },
    { owner: "me" },
  ])("rejects %j", (d) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        project_action: { ...proposal().project_action, ...d },
      }),
    ).toBeUndefined(),
  );
  it.each(["draft", "submitted", "approved", "active", "on_hold"])(
    "allows status %s",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      const p = await prepare(f);
      expect(p).toMatchObject({
        projectId: f.id,
        unitId: f.unitId,
        title: "Fit guard",
        description: null,
        dueAt: null,
        status,
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([
    "proj-2026-0007",
    "guard  retrofit",
    "PROJ-2026-0007 · Guard retrofit",
  ])("resolves %s", async (target) => {
    const f = fixture({ target });
    expect(await prepare(f)).toMatchObject({ projectId: f.id });
  });
  it("asks target, disambiguates title, refuses duplicate reference", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "project_reference",
            options: [{ value: "PROJ-2026-0007" }],
          },
        ],
      },
    });
    f.records.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
    });
    f.c.proposal = proposal({ target: "Guard retrofit" });
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            options: expect.arrayContaining([
              {
                value: "PROJ-2026-0008",
                label: "PROJ-2026-0008 · Guard retrofit",
              },
            ]),
          },
        ],
      },
    });
    f.records[1]!.project_number = f.row.project_number;
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it.each(["completed", "cancelled"])(
    "refuses closed status %s",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("completed or cancelled"),
      });
    },
  );
  it.each([null, "Invented title"])(
    "asks for user-provided title %s",
    async (title) => {
      const f = fixture({ title });
      expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
        questionCard: {
          questions: [{ field_key: "action_title", allow_custom: true }],
        },
      });
    },
  );
  it("asks for ungrounded description", async () => {
    const f = fixture({ description: "Invented description" });
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "action_description" }] },
    });
  });
  it("refuses unknown, another site and multiple references", async () => {
    const f = fixture({ target: "Unknown" });
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.c.proposal = proposal();
    f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
    f.row.site_unit_id = f.siteId;
    f.c.userTexts = ["Create Actions for PROJ-2026-0007 and PROJ-2026-0008"];
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one CI Project"),
    });
  });
  it("requires site, both entitlements, grant and jurisdiction permission", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceProjectAction({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    for (const mod of ["actions", "projects"]) {
      entitlement.mockImplementation(async (m) =>
        m === mod ? { ok: false, error: "Upgrade" } : { ok: true },
      );
      expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
        ok: false,
        message: "Upgrade",
      });
    }
    entitlement.mockResolvedValue({ ok: true });
    permission.mockResolvedValue(false);
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    permission.mockResolvedValue(true);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockImplementation(async (p) => p !== "actions.create");
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission to create Actions in"),
    });
    scoped.mockResolvedValue(true);
    f.row.unit_id = randomUUID();
    expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("outside this site"),
    });
  });
  it("allows existing linked Actions, lists them in preview, creates another with new approval", async () => {
    const f = fixture();
    await f.mutate({
      target_title: "Previous",
      target_priority: "normal",
    });
    const r = await prepareWorkspaceProjectAction(f.c);
    expect(r).toMatchObject({
      ok: true,
      preview: { note: expect.stringContaining("Previous") },
    });
    const p = await prepare(f);
    expect(p.linkedActionIds).toHaveLength(1);
    f.mutate.mockClear();
    const applied = await applyWorkspaceProjectAction(f.c, p);
    expect(applied).toMatchObject({
      ok: true,
      href: expect.stringContaining("/platform/actions/"),
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_project_id: f.id,
      target_title: "Fit guard",
      target_priority: "normal",
    });
    expect(f.actions).toHaveLength(2);
    expect(f.row.status).toBe("draft");
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("sends explicit description and due date only when supplied", async () => {
    const f = fixture({
      description: "Safer guarding",
      due_date: "2027-01-15",
    });
    f.c.userTexts.push(
      "Fit guard, description: Safer guarding, due 2027-01-15",
    );
    const p = await prepare(f);
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_project_id: f.id,
      target_title: "Fit guard",
      target_priority: "normal",
      target_description: "Safer guarding",
      target_due_at: "2027-01-15T12:00:00.000Z",
    });
  });
  it.each(["detail", "snapshot"])(
    "fails closed on %s read failure",
    async (which) => {
      const f = fixture();
      await f.mutate({ target_title: "Previous" });
      f.mutate.mockClear();
      if (which === "detail") f.failDetail();
      else f.failSnapshot();
      expect(await prepareWorkspaceProjectAction(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("verified safely"),
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["status", "updated_at"])("refuses stale %s", async (field) => {
    const f = fixture();
    const p = await prepare(f);
    if (field === "status") f.row.status = "active";
    else f.row.updated_at = "changed";
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("recovers lost response exactly once through new linked Action", async () => {
    const f = fixture();
    const p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("never retries when readback fails after uncertain write", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failSnapshot();
      throw Error("lost");
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect((await applyWorkspaceProjectAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses an unrelated new link without writing", async () => {
    const f = fixture();
    const p = await prepare(f);
    await f.mutate({
      target_title: "Other",
      target_priority: "normal",
    });
    f.mutate.mockClear();
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    ["42501", "permission"],
    ["P0002", "couldn't find"],
    ["22023", "could not be created"],
    ["23514", "could not be created"],
    ["55000", "completed or cancelled"],
  ])("maps %s", async (code, message) => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("returns overview on known success if unreadable", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.hide();
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/actions",
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("does not retry after a transport failure and empty link readback", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.mutate.mockRejectedValueOnce(new Error("lost"));
    expect((await applyWorkspaceProjectAction(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceProjectAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses disappearing planned link", async () => {
    const f = fixture();
    await f.mutate({ target_title: "Previous" });
    const p = await prepare(f);
    f.links.length = 0;
    f.mutate.mockClear();
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses two new matching links", async () => {
    const f = fixture(),
      p = await prepare(f);
    await f.mutate({ target_title: "Fit guard" });
    await f.mutate({ target_title: "Fit guard" });
    f.mutate.mockClear();
    expect((await applyWorkspaceProjectAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses a Project completed after preparation", async () => {
    const f = fixture(),
      p = await prepare(f);
    f.row.status = "completed";
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("completed or cancelled"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("reports known success with a warning when link verification fails", async () => {
    const f = fixture(),
      p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      const result = await orig(args);
      f.failSnapshot();
      return result;
    });
    expect(await applyWorkspaceProjectAction(f.c, p)).toMatchObject({
      ok: true,
      warning: expect.stringContaining("link could not be verified"),
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("binds signed approval and replays receipt", async () => {
    const f = fixture();
    const plan = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    try {
      const binding = {
        proposal: f.c.proposal,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
        siteMode: "site",
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, {
        projectActionPlan: plan,
      })!;
      expect(token).toBeTruthy();
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.c.organisationId,
        membershipId: f.c.membershipId,
      };
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        recordType: "action",
      });
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      expect(f.mutate).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
