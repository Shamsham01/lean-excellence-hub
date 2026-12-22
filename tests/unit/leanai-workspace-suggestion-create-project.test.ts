import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceSuggestionProjectProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceSuggestionProject,
  applyWorkspaceSuggestionProject,
} from "@/app/(platform)/platform/leanai/assistant/suggestion-project-plan";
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
function proposal(
  target: string | null = "IDEA-2026-0007",
): WorkspaceSuggestionProjectProposal {
  return {
    type: "suggestion.create_project",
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
    suggestion_project: { target },
    why: "Create linked Project",
  };
}
function fixture(target: string | null = "IDEA-2026-0007") {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
    id = randomUUID(),
    unitId = randomUUID(),
    projectId = randomUUID();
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
      project_number: string;
      title: string;
      can_open: boolean;
    }[] = [];
  let detailFails = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let data: Record<string, unknown>[] =
      table === "improvement_suggestions"
        ? [...records]
        : table === "organisation_units"
          ? [{ id: unitId, organisation_id: orgId, name: "Line 2" }]
          : table === "ci_projects"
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
        error: null,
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
      void _args;
      projects.push({
        id: projectId,
        organisation_id: orgId,
        site_unit_id: siteId,
        project_number: "PROJ-0007",
        title: row.title,
        created_by_membership_id: member,
        created_at: new Date(Date.now() + 1).toISOString(),
      });
      linked.push({
        id: projectId,
        project_number: "PROJ-0007",
        title: row.title,
        can_open: visible,
      });
      return { data: projectId, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "get_suggestion_detail")
      return detailFails
        ? { data: null, error: { code: "XX000", message: "failed" } }
        : { data: { id, linked_projects: linked }, error: null };
    if (name === "create_improvement_project_from_suggestion")
      return mutate(args);
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(target),
    userTexts: ["Create a project from IDEA-2026-0007"],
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
    projectId,
    failDetail: () => {
      detailFails = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceSuggestionProject(f.c);
  if (!r.ok) throw Error(r.message);
  return r.suggestionProjectPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("suggestion.create_project", () => {
  it("strict payload and nullable required schema property", () => {
    expect(parseWorkspaceRecordProposal(proposal())).toEqual(proposal());
    expect(parseWorkspaceRecordProposal(proposal(null))).toEqual(
      proposal(null),
    );
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("suggestion_project");
    expect(schema.properties.type.enum).toContain("suggestion.create_project");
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
      parseWorkspaceRecordProposal({ ...legacy, suggestion_project: null }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        suggestion_project: { target: "Idea" },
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
  ])("rejects %j", (suggestion_project) =>
    expect(
      parseWorkspaceRecordProposal({ ...proposal(), suggestion_project }),
    ).toBeUndefined(),
  );
  it.each(["accepted", "implementing"])(
    "prepares %s draft using Suggestion fields",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
        ok: true,
        suggestionProjectPlan: {
          suggestionId: f.id,
          jurisdictionUnitId: f.unitId,
          status,
          linkedProjectIds: [],
        },
        preview: {
          changes: expect.arrayContaining([
            { label: "Project status", value: "Draft" },
            { label: "Problem statement", value: "Missing tools" },
            { label: "Project unit", value: "Line 2" },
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
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("ambiguous"),
    });
  });
  it.each(["unknown", "draft", "other site"])("excludes %s", async (which) => {
    const f = fixture(which === "unknown" ? "Unknown" : undefined);
    if (which === "draft") f.row.status = "draft";
    if (which === "other site") f.row.site_unit_id = randomUUID();
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("couldn't find"),
    });
  });
  it("refuses multiple numbers even if model chooses one", async () => {
    const f = fixture();
    f.c.userTexts = ["Create projects from IDEA-2026-0007 and IDEA-2026-0008"];
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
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
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("must be accepted"),
    });
  });
  it("requires site, both entitlements and both manage permissions", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceSuggestionProject({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    for (const mod of ["projects", "suggestions"]) {
      entitlement.mockImplementation(async (m) =>
        m === mod ? { ok: false, error: "Upgrade" } : { ok: true },
      );
      expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
        ok: false,
        message: "Upgrade",
      });
    }
    entitlement.mockResolvedValue({ ok: true });
    for (const perm of ["projects.manage", "suggestions.manage"]) {
      permission.mockImplementation(async (p) => p !== perm);
      expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("permission"),
      });
    }
    permission.mockResolvedValue(true);
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
  });
  it("refuses cross-site jurisdiction", async () => {
    const f = fixture();
    f.row.review_jurisdiction_unit_id = randomUUID();
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("outside this site"),
    });
  });
  it("refuses existing linked Project with readable link, or fail-closed when detail fails", async () => {
    const f = fixture();
    f.linked.push({
      id: f.projectId,
      title: "Existing",
      project_number: "PROJ-0001",
      can_open: true,
    });
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      href: "/platform/projects/" + f.projectId,
      message: expect.stringContaining("already has a linked"),
    });
    f.linked[0]!.can_open = false;
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      href: "/platform/suggestions/" + f.id,
    });
    f.failDetail();
    expect(await prepareWorkspaceSuggestionProject(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("creates exactly one linked Project and does not change Suggestion status", async () => {
    const f = fixture();
    const p = await prepare(f);
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: true,
      id: f.projectId,
      label: "PROJ-0007",
      href: "/platform/projects/" + f.projectId,
    });
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith({
      target_suggestion_id: f.id,
    });
    expect(f.row.status).toBe("accepted");
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect((await applyWorkspaceSuggestionProject(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("refuses a link created by another member", async () => {
    const f = fixture();
    const p = await prepare(f);
    await f.mutate({});
    f.projects[0]!.created_by_membership_id = randomUUID();
    f.mutate.mockClear();
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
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
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("returns overview when new Project is unreadable", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.hide();
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/projects",
    });
    expect(await applyWorkspaceSuggestionProject(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
      href: "/platform/projects",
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
        suggestionProjectPlan: plan,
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
        recordType: "project",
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
