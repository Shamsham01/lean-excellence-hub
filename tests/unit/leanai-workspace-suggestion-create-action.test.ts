import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceSuggestionActionProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceSuggestionAction,
  applyWorkspaceSuggestionAction,
} from "@/app/(platform)/platform/leanai/assistant/suggestion-action-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, entitlement, scope, grant } = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
  grant: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: grant,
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
function proposal(
  target: string | null = "IDEA-2026-0007",
): WorkspaceSuggestionActionProposal {
  return {
    type: "suggestion.create_action",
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
    suggestion_action: {
      target,
      title: null,
      description: null,
      due_date: null,
    },
    why: "Create linked Action",
  };
}
function fixture(target: string | null = "IDEA-2026-0007") {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    id = randomUUID(),
    unitId = randomUUID(),
    actionId = randomUUID();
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
    review_jurisdiction_unit_id: unitId,
    suggestion_number: "IDEA-2026-0007",
    title: "Shadow board",
    status: "accepted",
    updated_at: "2026-12-20T10:00:00Z",
    problem_or_opportunity: "Missing tools",
    proposed_idea: "Install a board",
    expected_benefit_summary: "Less searching",
  };
  const records = [row],
    projects: Record<string, unknown>[] = [],
    linked: {
      id: string;
      action_number: string;
      title: string;
      can_open: boolean;
    }[] = [];
  let snapshotFails = false,
    detailFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "improvement_suggestions"
        ? [...records]
        : table === "organisation_units"
          ? [{ id: unitId, organisation_id: orgId, name: "Line 2" }]
          : table === "actions"
            ? visible
              ? [...projects]
              : []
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
      neq: (k: string, v: unknown) => {
        data = data.filter((r) => r[k] !== v);
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: data.slice(a, b + 1),
        error:
          table === "actions" && snapshotFails ? { message: "failed" } : null,
      }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
    };
    return q;
  });
  const mutate = vi.fn(
    async (
      _args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      projects.push({
        id: actionId,
        organisation_id: orgId,
        site_unit_id: siteId,
        action_number: "ACT-0007",
        title: _args.target_title ?? "Action: " + row.title,
        description: _args.target_description ?? row.proposed_idea,
        due_at: _args.target_due_at ?? null,
        priority: _args.target_priority ?? "normal",
        unit_id: unitId,
        source_resource_id: id,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
      });
      linked.push({
        id: actionId,
        action_number: "ACT-0007",
        title: String(_args.target_title ?? "Action: " + row.title),
        can_open: visible,
      });
      return { data: actionId, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_suggestion_detail")
      return detailFails
        ? { data: null, error: { code: "XX000", message: "failed" } }
        : { data: { id, linked_actions: linked }, error: null };
    if (name === "create_suggestion_action") return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(target),
    userTexts: ["Create an action for IDEA-2026-0007"],
  };
  return {
    c,
    row,
    records,
    projects,
    linked,
    mutate,
    rpc,
    id,
    siteId,
    unitId,
    actionId,
    failSnapshot: () => {
      snapshotFails = true;
    },
    failDetail: () => {
      detailFails = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceSuggestionAction(f.c);
  if (!r.ok) throw Error(r.message);
  return r.suggestionActionPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  grant.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("suggestion.create_action", () => {
  it("strict payload and nullable required schema property", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(parseWorkspaceRecordProposal(proposal(null))).toEqual(
      proposal(null),
    );
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("suggestion_action");
    expect(schema.properties.type.enum).toContain("suggestion.create_action");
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
      parseWorkspaceRecordProposal({ ...legacy, suggestion_action: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        suggestion_action: { target: "Idea" },
      }),
    ).toBeUndefined();
  });
  it.each([
    { target: randomUUID() },
    { target: "<id>" },
    { target: "bad\ntext" },
    { target: "x".repeat(161) },
    { target: "" },
    { target: ["a", "b"] },
    { target: "IDEA-0007", owner: "me" },
    { title: "x".repeat(121) },
    { description: "x".repeat(501) },
    { due_date: "2026-02-30" },
    { title: randomUUID() },
    { description: "<bad>" },
    { due_date: "tomorrow" },
  ])("rejects %j", (suggestion_action) =>
    expect(
      parseWorkspaceRecordProposal({
        ...proposal(),
        suggestion_action: {
          ...proposal().suggestion_action,
          ...suggestion_action,
        },
      }),
    ).toBeUndefined(),
  );
  it.each(["accepted", "implementing"])(
    "prepares %s draft using Suggestion fields",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
        ok: true,
        suggestionActionPlan: {
          suggestionId: f.id,
          jurisdictionUnitId: f.unitId,
          status,
          linkedActionIds: [],
        },
        preview: {
          changes: expect.arrayContaining([
            { label: "Action status", value: "Open" },
            { label: "Description", value: "Install a board" },
            { label: "Action unit", value: "Line 2" },
          ]),
        },
      });
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["idea-2026-0007", "shadow  board", "IDEA-2026-0007 · Shadow board"])(
    "resolves %s",
    async (target) => {
      const f = fixture(target);
      expect(await prepare(f)).toMatchObject({ suggestionId: f.id });
    },
  );
  it("asks for missing target and ambiguous titles", async () => {
    const f = fixture(null);
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            field_key: "suggestion_reference",
            options: [{ value: "IDEA-2026-0007" }],
          },
        ],
      },
    });
    f.records.push({
      ...f.row,
      id: randomUUID(),
      suggestion_number: "IDEA-2026-0008",
    });
    f.c.proposal = proposal("Shadow board");
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      questionCard: {
        questions: [
          {
            options: expect.arrayContaining([
              {
                value: "IDEA-2026-0008",
                label: "IDEA-2026-0008 · Shadow board",
              },
            ]),
          },
        ],
      },
    });
    f.records[1]!.suggestion_number = f.row.suggestion_number;
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it.each(["unknown", "draft", "other site"])("excludes %s", async (which) => {
    const f = fixture(which === "unknown" ? "Unknown" : undefined);
    if (which === "draft") f.row.status = "draft";
    if (which === "other site") f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
  });
  it("refuses multiple numbers even if model chooses one", async () => {
    const f = fixture();
    f.c.userTexts = ["Create actions for IDEA-2026-0007 and IDEA-2026-0008"];
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("one Suggestion"),
    });
  });
  it.each([
    "submitted",
    "under_review",
    "parked",
    "rejected",
    "withdrawn",
    "implemented",
  ])("refuses %s", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("must be accepted"),
    });
  });
  it("requires site, both entitlements and both manage permissions", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceSuggestionAction({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    for (const mod of ["actions", "suggestions"]) {
      entitlement.mockImplementation(async (m) =>
        m === mod ? { ok: false, error: "Upgrade" } : { ok: true },
      );
      expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
        ok: false,
        message: "Upgrade",
      });
    }
    entitlement.mockResolvedValue({ ok: true });
    for (const perm of ["suggestions.manage"]) {
      permission.mockImplementation(async (p) => p !== perm);
      expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("permission"),
      });
    }
    permission.mockResolvedValue(true);
    grant.mockResolvedValue(false);
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    grant.mockResolvedValue(true);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
  });
  it("refuses cross-site jurisdiction", async () => {
    const f = fixture();
    f.row.review_jurisdiction_unit_id = randomUUID();
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("outside this site"),
    });
  });
  it("refuses existing linked Action with readable link, or fail-closed when detail fails", async () => {
    const f = fixture();
    f.linked.push({
      id: f.actionId,
      title: "Existing",
      action_number: "ACT-0001",
      can_open: true,
    });
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      href: "/platform/actions/" + f.actionId,
      message: expect.stringContaining("already has a linked"),
    });
    f.linked[0]!.can_open = false;
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      href: "/platform/suggestions/" + f.id,
    });
    f.failDetail();
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("creates exactly one linked Action and does not change Suggestion status", async () => {
    const f = fixture();
    const p = await prepare(f);
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
      id: f.actionId,
      label: "ACT-0007",
      href: "/platform/actions/" + f.actionId,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_suggestion_id: f.id,
      target_title: "Action: Shadow board",
      target_description: "Install a board",
      target_priority: "normal",
    });
    expect(f.row.status).toBe("accepted");
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(["status", "updated_at"])("refuses stale %s", async (field) => {
    const f = fixture();
    const p = await prepare(f);
    if (field === "status") f.row.status = "implementing";
    else f.row.updated_at = "changed";
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("recovers lost response by matching creator and timestamp of new link", async () => {
    const f = fixture();
    const p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      await orig(args);
      throw Error("lost");
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("fails closed after lost response when link lookup fails", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockImplementationOnce(async () => {
      f.failDetail();
      throw Error("lost");
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect((await applyWorkspaceSuggestionAction(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses a link created by another member", async () => {
    const f = fixture();
    const p = await prepare(f);
    await f.mutate({});
    f.projects[0]!.created_by_membership_id = randomUUID();
    f.mutate.mockClear();
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already has a linked"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    ["42501", "permission"],
    ["55000", "must be accepted"],
    ["P0002", "couldn't find"],
    ["22023", "could not be created"],
    ["23514", "could not be created"],
  ])("maps %s", async (code, message) => {
    const f = fixture();
    const p = await prepare(f);
    f.mutate.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("returns overview when new Action is unreadable", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.hide();
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/actions",
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already has a linked"),
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("uses supplied Action details and noon UTC due date", async () => {
    const f = fixture();
    f.c.proposal.suggestion_action = {
      target: "IDEA-2026-0007",
      title: "Fit guard",
      description: "Fit guard on Line 2",
      due_date: "2026-12-25",
    };
    const parsed = parseWorkspaceRecordProposal(f.c.proposal);
    expect(parsed).toEqual(f.c.proposal);
    const p = await prepare(f);
    expect(p).toMatchObject({
      title: "Fit guard",
      description: "Fit guard on Line 2",
      dueAt: "2026-12-25T12:00:00.000Z",
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: true,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_suggestion_id: f.id,
      target_title: "Fit guard",
      target_description: "Fit guard on Line 2",
      target_due_at: "2026-12-25T12:00:00.000Z",
      target_priority: "normal",
    });
  });
  it("uses long existing Suggestion title without prefix and fails closed on source snapshot error", async () => {
    const f = fixture();
    f.row.title = "x".repeat(198);
    expect(await prepare(f)).toMatchObject({ title: f.row.title });
    f.failSnapshot();
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses an existing source Action even when the context link is absent", async () => {
    const f = fixture();
    await f.mutate({});
    f.linked.length = 0;
    f.mutate.mockClear();
    expect(await prepareWorkspaceSuggestionAction(f.c)).toMatchObject({
      ok: false,
      href: "/platform/actions/" + f.actionId,
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses another member's concurrent idempotent RPC result rather than claiming creation", async () => {
    const f = fixture();
    const p = await prepare(f);
    const orig = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (args) => {
      const result = await orig(args);
      f.projects[0]!.created_by_membership_id = randomUUID();
      return result;
    });
    expect(await applyWorkspaceSuggestionAction(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already has a linked"),
    });
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("replays the signed approval receipt", async () => {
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
        suggestionActionPlan: plan,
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
