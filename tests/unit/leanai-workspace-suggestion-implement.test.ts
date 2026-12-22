import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceSuggestionImplementationDraft,
  type WorkspaceSuggestionImplementationProposal,
} from "@/platform/ai/workspace-interactive";
import { COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA } from "@/platform/ai/prompts/coach-explain";
import {
  prepareWorkspaceSuggestionImplement,
  applyWorkspaceSuggestionImplement,
} from "@/app/(platform)/platform/leanai/assistant/suggestion-implement-plan";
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
  overrides: Partial<WorkspaceSuggestionImplementationDraft> = {},
): WorkspaceSuggestionImplementationProposal {
  return {
    type: "suggestion.implement",
    suggestion: null,
    action: null,
    unit: null,
    setup: null,
    problem_solving_case: null,
    project: null,
    schedule: null,
    suggestion_review: null,
    recognition: null,
    suggestion_implementation: {
      target: "IDEA-2026-0007",
      implementation_summary: null,
      employee_outcome: "Installed the board.",
      ...overrides,
    },
    why: "Mark implemented",
  };
}
function fixture(
  overrides: Partial<WorkspaceSuggestionImplementationDraft> = {},
) {
  const siteId = randomUUID(),
    orgId = randomUUID(),
    member = randomUUID(),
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
    review_jurisdiction_unit_id: unitId,
    suggestion_number: "IDEA-2026-0007",
    title: "Shadow board",
    status: "accepted",
    updated_at: "2026-12-20T10:00:00Z",
    implementation_summary: null as string | null,
    employee_outcome: null as string | null,
    implementation_outcome: null as string | null,
    implemented_by_membership_id: null as string | null,
    implemented_at: null as string | null,
  };
  const records = [row];
  let failReads = false,
    visible = true;
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    if (table !== "improvement_suggestions") throw Error(table);
    let data = visible ? [...records] : [];
    const q = {
      select: () => q,
      eq: (k: keyof typeof row, v: unknown) => {
        data = data.filter((r) => r[k] === v);
        return q;
      },
      in: (k: keyof typeof row, v: unknown[]) => {
        data = data.filter((r) => v.includes(r[k]));
        return q;
      },
      neq: (k: keyof typeof row, v: unknown) => {
        data = data.filter((r) => r[k] !== v);
        return q;
      },
      order: () => q,
      range: async (a: number, b: number) => ({
        data: failReads ? null : data.slice(a, b + 1),
        error: failReads ? { message: "read failed" } : null,
      }),
      maybeSingle: async () => ({
        data: failReads ? null : (data[0] ?? null),
        error: failReads ? { message: "read failed" } : null,
      }),
    };
    return q;
  });
  const rpc = vi.fn(
    async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<{
      data: unknown;
      error: { code: string; message: string } | null;
    }> => {
      if (name !== "mark_suggestion_implemented") throw Error(name);
      Object.assign(row, {
        status: "implemented",
        implementation_summary: args.target_implementation_summary,
        employee_outcome: args.target_employee_outcome,
        implementation_outcome: args.target_implementation_outcome,
        implemented_at: new Date(Date.now() + 1).toISOString(),
        implemented_by_membership_id: member,
      });
      return { data: true, error: null };
    },
  );
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: orgId,
    membershipId: member,
    proposal: proposal(overrides),
    userTexts: [
      "Mark IDEA-2026-0007 implemented. Outcome: Installed the board. Summary: Completed on Line 2.",
    ],
  };
  return {
    c,
    row,
    records,
    rpc,
    siteId,
    unitId,
    id,
    failReads: () => {
      failReads = true;
    },
    hide: () => {
      visible = false;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const p = await prepareWorkspaceSuggestionImplement(f.c);
  if (!p.ok) throw Error(p.message);
  return p.suggestionImplementPlan;
}
beforeEach(() => {
  permission.mockReset().mockResolvedValue(true);
  scoped.mockReset().mockResolvedValue(true);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
});
describe("suggestion.implement", () => {
  it("strictly parses full/partial proposals and requires the nullable schema key", () => {
    for (const p of [
      proposal(),
      proposal({
        target: null,
        employee_outcome: null,
        implementation_summary: null,
      }),
    ])
      expect(parseWorkspaceRecordProposal(p)).toEqual(p);
    const schema =
      COACH_WORKSPACE_ENVELOPE_JSON_SCHEMA.properties.record_proposal.anyOf[1];
    expect(schema.required).toContain("suggestion_implementation");
    expect(schema.properties.type.enum).toContain("suggestion.implement");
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
      parseWorkspaceRecordProposal({
        ...legacy,
        suggestion_implementation: null,
      }),
    ).toEqual(parseWorkspaceRecordProposal(legacy));
    expect(
      parseWorkspaceRecordProposal({
        ...legacy,
        suggestion_implementation: proposal().suggestion_implementation,
      }),
    ).toBeUndefined();
  });
  it.each([
    { target: randomUUID() },
    { target: "<id>" },
    { target: ["a", "b"] },
    { target: "x".repeat(161) },
    { employee_outcome: "" },
    { employee_outcome: "bad\ntext" },
    { implementation_summary: "x".repeat(501) },
    { employee_outcome: "x".repeat(501) },
    { follow_up_note: "no" },
    { implementation_outcome: "partial_implementation" },
  ])("rejects invalid payload %j", (d) =>
    expect(
      parseWorkspaceRecordProposal(
        proposal(d as Partial<WorkspaceSuggestionImplementationDraft>),
      ),
    ).toBeUndefined(),
  );
  it.each(["accepted", "implementing"])(
    "prepares %s suggestions with default summary and no write",
    async (status) => {
      const f = fixture();
      f.row.status = status;
      const r = await prepareWorkspaceSuggestionImplement(f.c);
      expect(r).toMatchObject({
        ok: true,
        suggestionImplementPlan: {
          suggestionId: f.id,
          summary: "Improvement completed on the floor.",
          employeeOutcome: "Installed the board.",
        },
        preview: { note: expect.stringContaining("shared with the person") },
      });
      expect(f.rpc).not.toHaveBeenCalled();
    },
  );
  it.each(["shadow  board", "idea-2026-0007", "IDEA-2026-0007 · Shadow board"])(
    "resolves exact reference %s",
    async (target) => {
      const f = fixture({ target });
      expect(await prepare(f)).toMatchObject({ suggestionId: f.id });
    },
  );
  it("asks for missing and ambiguous targets with verified numbers", async () => {
    const f = fixture({ target: null });
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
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
    f.c.proposal = proposal({ target: "Shadow board" });
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "suggestion_reference",
            options: expect.arrayContaining([
              {
                label: "IDEA-2026-0008 · Shadow board",
                value: "IDEA-2026-0008",
              },
            ]),
          },
        ],
      },
    });
  });
  it.each(["draft", "other-site", "unknown"])(
    "refuses %s target",
    async (which) => {
      const f = fixture(which === "unknown" ? { target: "Unknown" } : {});
      if (which === "draft") f.row.status = "draft";
      if (which === "other-site") f.row.site_unit_id = randomUUID();
      expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("couldn't find"),
      });
    },
  );
  it.each([
    "submitted",
    "under_review",
    "rejected",
    "parked",
    "withdrawn",
    "implemented",
  ])("refuses %s status", async (status) => {
    const f = fixture();
    f.row.status = status;
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        status === "implemented" ? "already marked" : "must be accepted",
      ),
    });
  });
  it("requires site, entitlement and scoped manage permission", async () => {
    const f = fixture();
    expect(
      await prepareWorkspaceSuggestionImplement({
        ...f.c,
        site: { ...f.c.site, mode: "all", activeSiteId: null },
      }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("specific site"),
    });
    entitlement.mockResolvedValueOnce({ ok: false, error: "Upgrade" });
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: "Upgrade",
    });
    permission.mockResolvedValueOnce(false);
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
    scoped.mockResolvedValue(false);
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("permission"),
    });
  });
  it.each([null, "Invented outcome"])(
    "asks for missing or ungrounded outcome %s",
    async (employee_outcome) => {
      const f = fixture({ employee_outcome });
      expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
        ok: false,
        questionCard: {
          questions: [
            { field_key: "suggestion_employee_outcome", options: [] },
          ],
        },
      });
    },
  );
  it("refuses a request naming several Suggestions even when the model picks one", async () => {
    const f = fixture();
    f.c.userTexts = ["Mark IDEA-2026-0007 and IDEA-2026-0008 implemented."];
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: "Mark one Suggestion implemented per proposal.",
    });
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("requires user-provided summary when given", async () => {
    const f = fixture({ implementation_summary: "Invented summary" });
    expect(await prepareWorkspaceSuggestionImplement(f.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("own words"),
    });
    f.c.proposal = proposal({ implementation_summary: "Completed on Line 2." });
    expect(await prepare(f)).toMatchObject({ summary: "Completed on Line 2." });
  });
  it("calls exact product RPC once and recovers matching repeat", async () => {
    const f = fixture();
    const p = await prepare(f);
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: true,
      suggestionImplemented: true,
      href: "/platform/suggestions/" + f.id,
    });
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(
      "mark_suggestion_implemented",
      {
        target_suggestion_id: f.id,
        target_implementation_summary: p.summary,
        target_employee_outcome: p.employeeOutcome,
        target_implementation_outcome: "implemented_as_proposed",
      },
    );
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it("recovers a lost response by exact stored state", async () => {
    const f = fixture();
    const p = await prepare(f);
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      throw Error("lost");
    });
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: true,
      alreadyCreated: true,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    "status",
    "updated_at",
    "implementation_summary",
    "employee_outcome",
    "implemented_by_membership_id",
    "implemented_at",
    "implementation_outcome",
  ] as const)(
    "refuses stale or mismatched implementation: %s",
    async (field) => {
      const f = fixture();
      const p = await prepare(f);
      if (field === "status") f.row.status = "implementing";
      else if (field === "updated_at")
        f.row.updated_at = "2026-12-21T00:00:00Z";
      else {
        await f.rpc("mark_suggestion_implemented", {
          target_implementation_summary: p.summary,
          target_employee_outcome: p.employeeOutcome,
          target_implementation_outcome: "implemented_as_proposed",
        });
        f.rpc.mockClear();
        f.row[field] = "different";
      }
      expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
        ok: false,
      });
      expect(f.rpc).not.toHaveBeenCalled();
    },
  );
  it("fails closed if readback fails after RPC error", async () => {
    const f = fixture();
    const p = await prepare(f);
    f.rpc.mockImplementationOnce(async () => {
      f.failReads();
      throw Error("lost");
    });
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining("verified safely"),
    });
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: false,
    });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["42501", "permission"],
    ["55000", "must be accepted"],
    ["22023", "not valid"],
    ["23514", "not valid"],
    ["XX000", "could not be marked"],
  ])("maps %s", async (code, message) => {
    const f = fixture();
    const p = await prepare(f);
    f.rpc.mockResolvedValueOnce({
      data: null,
      error: { code, message: "failed" },
    });
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: false,
      message: expect.stringContaining(message),
    });
  });
  it("returns overview link when successful RPC is no longer readable", async () => {
    const f = fixture();
    const p = await prepare(f);
    const original = f.rpc.getMockImplementation()!;
    f.rpc.mockImplementationOnce(async (name, args) => {
      const r = await original(name, args);
      f.hide();
      return r;
    });
    expect(await applyWorkspaceSuggestionImplement(f.c, p)).toMatchObject({
      ok: true,
      href: "/platform/suggestions",
    });
  });
  it("binds signed plan and replays approval receipt", async () => {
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
        suggestionImplementPlan: plan,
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
        recordType: "suggestion",
        suggestionImplemented: true,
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
});
