import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  emptyCiProjectBenefitProposal,
  type WorkspaceCiProjectBenefitProposal,
  parseWorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceCiProjectBenefit,
  ciProjectWriteIntent,
  applyWorkspaceCiProjectBenefit,
  validateCiProjectBenefitReceipt,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-benefit-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { permission, scoped, orgScoped, entitlement, scope, trial } = vi.hoisted(
  () => ({
    permission: vi.fn(),
    scoped: vi.fn(),
    orgScoped: vi.fn(),
    entitlement: vi.fn(),
    scope: vi.fn(),
    trial: vi.fn(),
  }),
);
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasOrganisationScopedPermission: orgScoped,
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: entitlement,
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: scope,
}));
type Row = Record<string, unknown>;
type Op = "assign_team_member" | "complete_phase";
function raw(op: Op, patch: Row = {}) {
  return {
    ...emptyCiProjectBenefitProposal("project." + op),
    type: "project." + op,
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
    project_action: null,
    ...(op === "assign_team_member"
      ? {
          project_team_member_assign: {
            target: "PROJ-2026-0007",
            person: "Ada Smith",
            role: "member",
            ...patch,
          },
          project_phase_complete: null,
        }
      : {
          project_team_member_assign: null,
          project_phase_complete: {
            target: "PROJ-2026-0007",
            phase: "Define",
            ...patch,
          },
        }),
    why: "Review project change",
  };
}
function proposal(op: Op, patch: Row = {}) {
  const p = parseWorkspaceRecordProposal(raw(op, patch));
  if (!p) throw Error("Fixture proposal did not parse");
  return p as WorkspaceCiProjectBenefitProposal;
}
function fixture(op: Op, patch: Row = {}) {
  const organisationId = randomUUID(),
    membershipId = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    projectId = randomUUID(),
    personId = randomUUID(),
    phaseId = randomUUID(),
    nextPhaseId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const row = {
    id: projectId,
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: unitId,
    created_by_membership_id: randomUUID(),
    project_number: "PROJ-2026-0007",
    title: "Guard retrofit",
    status: op === "assign_team_member" ? "draft" : "active",
    updated_at: "2026-12-19T12:00:00Z",
    methodology_version_id: randomUUID(),
  };
  const phase: Row = {
    id: phaseId,
    organisation_id: organisationId,
    project_id: projectId,
    phase_key_snapshot: "define",
    title_snapshot: "Define",
    description_snapshot: "Define scope",
    methodology_phase_id: randomUUID(),
    display_order: 1,
    status: "in_progress",
    started_at: "2026-12-19T12:00:00Z",
    completed_at: null,
    created_at: "2026-12-19T12:00:00Z",
  };
  const next: Row = {
    ...phase,
    id: nextPhaseId,
    phase_key_snapshot: "measure",
    title_snapshot: "Measure",
    display_order: 2,
    status: "not_started",
    started_at: null,
  };
  const owner: Row = {
    id: randomUUID(),
    organisation_id: organisationId,
    project_id: projectId,
    membership_id: randomUUID(),
    team_role: "owner",
    valid_from: "2026-12-19T12:00:00Z",
    valid_to: null,
    assigned_by_membership_id: membershipId,
    created_at: "2026-12-19T12:00:00Z",
  };
  const people: Row[] = [
    {
      membership_id: personId,
      id: personId,
      organisation_id: organisationId,
      display_name: "Ada Smith",
      status: "active",
      site_unit_id: siteId,
      unit_id: unitId,
    },
    {
      membership_id: owner.membership_id,
      id: owner.membership_id,
      organisation_id: organisationId,
      display_name: "Old Owner",
      status: "active",
      site_unit_id: siteId,
      unit_id: unitId,
    },
  ];
  const tables: Record<string, Row[]> = {
    ci_projects: [row],
    ci_project_phases: op === "complete_phase" ? [phase, next] : [],
    ci_project_team_assignments: [owner],
    organisation_units: [
      {
        id: siteId,
        organisation_id: organisationId,
        name: "Packing",
        status: "active",
      },
      {
        id: unitId,
        organisation_id: organisationId,
        name: "Line 2",
        status: "active",
      },
    ],
    organisation_memberships: people,
  };
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    if (!(table in tables)) throw Error(table);
    let rows = [...tables[table]!];
    const result = (data: unknown) => ({
      data: structuredClone(data),
      error: faults.has(table) ? { message: "read failed" } : null,
    });
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        rows = rows.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        rows = rows.filter((r) => v.includes(r[k]));
        return q;
      },
      is: (k: string, v: unknown) => {
        rows = rows.filter((r) => r[k] === v);
        return q;
      },
      order: () => q,
      limit: () => q,
      range: async (a: number, b: number) => result(rows.slice(a, b + 1)),
      maybeSingle: async () => result(rows[0] ?? null),
      single: async () => result(rows[0] ?? null),
      then: (resolve: (v: unknown) => void) =>
        Promise.resolve(result(rows)).then(resolve),
    };
    return q;
  });
  const write = vi.fn();
  const mode = { lost: false, invalid: false, noChange: false };
  let personError = false;
  const billing: Row = {
    organisation_id: organisationId,
    organisation_status: "active",
    plan_code: "professional",
    billing_state: "active",
    grace_expires_at: null,
  };
  const rpc = vi.fn(async (name: string, args: Row = {}) => {
    if (name === "get_current_organisation_billing")
      return { data: [billing], error: null };
    if (name === "get_people_directory") {
      const items = people.filter((r) => r.status === "active");
      return {
        data: {
          items,
          people: items,
          rows: items,
          total: items.length,
          total_count: items.length,
          page: 1,
          page_size: 100,
        },
        error: personError ? { message: "directory failed" } : null,
      };
    }
    if (name === "get_ci_project_detail")
      return {
        data: {
          ...row,
          team_members: tables.ci_project_team_assignments,
          phases: tables.ci_project_phases,
        },
        error: null,
      };
    write(name, args);
    const now = new Date(Date.now() + 1).toISOString();
    let data: unknown;
    if (name === "assign_ci_project_team_member") {
      const id = randomUUID();
      if (!mode.noChange) {
        if (args.target_team_role === "owner")
          for (const a of tables.ci_project_team_assignments!)
            if (a.team_role === "owner" && a.valid_to === null)
              a.valid_to = now;
        tables.ci_project_team_assignments!.push({
          id,
          organisation_id: organisationId,
          project_id: args.target_project_id,
          membership_id: args.target_membership_id,
          team_role: args.target_team_role,
          valid_from: now,
          valid_to: null,
          assigned_by_membership_id: membershipId,
          created_at: now,
        });
      }
      data = id;
    } else if (name === "complete_project_phase") {
      if (!mode.noChange) {
        phase.status = "completed";
        phase.completed_at = now;
        next.status = "in_progress";
        next.started_at = now;
      }
      data = true;
    } else throw Error(name);
    if (mode.lost) throw Error("lost response");
    return { data: mode.invalid ? false : data, error: null };
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal: proposal(op, patch),
    userTexts: [
      op === "assign_team_member"
        ? "Add Ada Smith to the team of PROJ-2026-0007 as member"
        : "Complete Define phase of PROJ-2026-0007",
    ],
  };
  return {
    c,
    row,
    phase,
    next,
    owner,
    people,
    tables,
    write,
    rpc,
    from,
    mode,
    billing,
    siteId,
    unitId,
    projectId,
    personId,
    phaseId,
    faults,
    failDirectory: () => {
      personError = true;
    },
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCiProjectBenefit(f.c);
  if (!r.ok) throw Error(r.message);
  return r.ciProjectBenefitPlan;
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  permission.mockResolvedValue(true);
  scoped.mockResolvedValue(true);
  orgScoped.mockResolvedValue(true);
  entitlement.mockResolvedValue({ ok: true });
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
});
afterEach(() => vi.unstubAllEnvs());

describe.each(["assign_team_member", "complete_phase"] as const)(
  "project.%s",
  (op) => {
    it("prepares without a write, then applies exactly one RPC and does not duplicate on replay", async () => {
      const f = fixture(op),
        p = await prepare(f);
      expect(f.write).not.toHaveBeenCalled();
      const token = randomUUID();
      const result = await applyWorkspaceCiProjectBenefit(f.c, p, token);
      expect(result).toMatchObject({
        ok: true,
        id: f.projectId,
        href: "/platform/projects/" + f.projectId,
      });
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.write).toHaveBeenCalledWith(
        op === "assign_team_member"
          ? "assign_ci_project_team_member"
          : "complete_project_phase",
        op === "assign_team_member"
          ? {
              target_project_id: f.projectId,
              target_membership_id: f.personId,
              target_team_role: "member",
            }
          : {
              target_project_id: f.projectId,
              target_phase_id: f.phaseId,
              target_mark_skipped: false,
            },
      );
      expect(await applyWorkspaceCiProjectBenefit(f.c, p, token)).toMatchObject(
        { ok: true, alreadyCreated: true },
      );
      expect(
        await validateCiProjectBenefitReceipt(f.c, p, f.projectId),
      ).toMatchObject({ ok: true });
      expect(f.write).toHaveBeenCalledTimes(1);
    });
    it("refuses aggregate sites, another site, and denial", async () => {
      const f = fixture(op);
      Object.assign(f.c.site, { mode: "all" });
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      Object.assign(f.c.site, { mode: "site" });
      f.row.site_unit_id = randomUUID();
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      f.row.site_unit_id = f.siteId;
      permission.mockResolvedValue(false);
      scoped.mockResolvedValue(false);
      orgScoped.mockResolvedValue(false);
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    });
    it("refuses a read-only trial, missing subscription and missing project entitlement", async () => {
      const f = fixture(op);
      trial.mockResolvedValue({
        active: true,
        readOnly: true,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      trial.mockResolvedValue({ active: false, readOnly: false });
      f.billing.billing_state = "none";
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      entitlement.mockResolvedValue({
        ok: false,
        error: "Missing Projects entitlement",
      });
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    });
    it("rejects stale state, a site switch and mismatched permission at apply", async () => {
      const f = fixture(op),
        p = await prepare(f);
      f.row.updated_at = "2026-12-21T12:00:00Z";
      expect(
        (await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID())).ok,
      ).toBe(false);
      f.row.updated_at = "2026-12-19T12:00:00Z";
      permission.mockResolvedValue(false);
      scoped.mockResolvedValue(false);
      expect(
        (await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID())).ok,
      ).toBe(false);
      permission.mockResolvedValue(true);
      scoped.mockResolvedValue(true);
      Object.assign(f.c.site, { activeSiteId: randomUUID() });
      expect(
        (await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID())).ok,
      ).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    });
    it("recovers a lost response only from trustworthy new state", async () => {
      const f = fixture(op),
        p = await prepare(f),
        token = randomUUID();
      f.mode.lost = true;
      expect(await applyWorkspaceCiProjectBenefit(f.c, p, token)).toMatchObject(
        { ok: true },
      );
      expect(await applyWorkspaceCiProjectBenefit(f.c, p, token)).toMatchObject(
        { ok: true, alreadyCreated: true },
      );
      expect(f.write).toHaveBeenCalledTimes(1);
    });
    it("never retries an uncertain write with no observable change", async () => {
      const f = fixture(op),
        p = await prepare(f),
        token = randomUUID();
      f.mode.lost = true;
      f.mode.noChange = true;
      expect((await applyWorkspaceCiProjectBenefit(f.c, p, token)).ok).toBe(
        false,
      );
      expect((await applyWorkspaceCiProjectBenefit(f.c, p, token)).ok).toBe(
        false,
      );
      expect(f.write).toHaveBeenCalledTimes(1);
    });
    it("binds approval token and rejects a bad token before writing", async () => {
      const f = fixture(op),
        p = await prepare(f);
      const binding = {
        ...f.c,
        siteMode: "site" as const,
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const approvalToken = signWorkspaceApproval(binding, {
        ciProjectBenefitPlan: p,
      });
      if (!approvalToken) throw Error("Could not sign the prepared proposal");
      const input = { ...binding, approvalToken: "bad" };
      expect(
        (await applyValidatedWorkspaceProposal({ ...f.c, input })).ok,
      ).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
      const signed = { ...binding, approvalToken };
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: { ...signed, proposalKey: randomUUID() },
          })
        ).ok,
      ).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
      expect(
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: signed,
        }),
      ).toMatchObject({ ok: true, id: f.projectId });
      expect(
        await applyValidatedWorkspaceProposal({
          ...f.c,
          input: signed,
        }),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(f.write).toHaveBeenCalledTimes(1);
    });
  },
);
describe("team assignment", () => {
  it.each(["active", "on_hold", "cancelled", "completed"])(
    "refuses project status %s",
    async (status) => {
      const f = fixture("assign_team_member");
      f.row.status = status;
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    },
  );
  it.each(["draft", "submitted", "approved"])(
    "accepts pre-active status %s",
    async (status) => {
      const f = fixture("assign_team_member");
      f.row.status = status;
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
    },
  );
  it("refuses an invented person or role, an ambiguous name, and an unavailable directory", async () => {
    const f = fixture("assign_team_member");
    f.c.userTexts = ["Add someone to PROJ-2026-0007"];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    f.c.userTexts = ["Add Ada Smith to PROJ-2026-0007 as member"];
    f.people.push({
      ...f.people[0],
      membership_id: randomUUID(),
      id: randomUUID(),
    });
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    f.people.pop();
    f.failDirectory();
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("does not prepare an already-active duplicate assignment", async () => {
    const f = fixture("assign_team_member");
    f.tables.ci_project_team_assignments!.push({
      ...f.owner,
      id: randomUUID(),
      membership_id: f.personId,
      team_role: "member",
    });
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it("shows and performs owner replacement, preserving ended assignments", async () => {
    const f = fixture("assign_team_member", { role: "owner" });
    f.c.userTexts = ["Assign Ada Smith as owner of PROJ-2026-0007"];
    const p = await prepare(f);
    expect(
      await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID()),
    ).toMatchObject({ ok: true });
    expect(f.owner.valid_to).not.toBeNull();
    expect(f.tables.ci_project_team_assignments).toHaveLength(2);
  });
});
describe("phase completion", () => {
  it.each([
    "draft",
    "submitted",
    "approved",
    "on_hold",
    "completed",
    "cancelled",
  ])("refuses project status %s", async (status) => {
    const f = fixture("complete_phase");
    f.row.status = status;
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it("refuses completing any other phase or skipping", async () => {
    const f = fixture("complete_phase", { phase: "Measure" });
    f.c.userTexts = ["Complete Measure phase of PROJ-2026-0007"];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    f.c.proposal = proposal("complete_phase");
    f.c.userTexts = ["Skip Define phase of PROJ-2026-0007"];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it("refuses an out-of-sequence or ambiguous current phase", async () => {
    const f = fixture("complete_phase");
    f.next.status = "in_progress";
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
});

describe("Step 34 proposal grounding and approval safeguards", () => {
  it("strictly parses only valid roles and human-readable selectors", () => {
    for (const role of ["owner", "sponsor", "facilitator", "member"])
      expect(
        parseWorkspaceRecordProposal(raw("assign_team_member", { role })),
      ).toBeDefined();
    for (const patch of [
      { role: "manager" },
      { person: randomUUID() },
      { target: "<project>" },
      { unknown: "anything" },
    ])
      expect(
        parseWorkspaceRecordProposal(raw("assign_team_member", patch)),
      ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(raw("complete_phase", { phase: null })),
    ).toBeDefined();
    expect(
      parseWorkspaceRecordProposal(
        raw("complete_phase", { phase: randomUUID() }),
      ),
    ).toBeUndefined();
  });
  it.each(["assign_team_member", "complete_phase"] as const)(
    "never uses a name generated solely in a Question Card prompt (%s)",
    async (op) => {
      const f = fixture(op);
      f.c.userTexts =
        op === "assign_team_member"
          ? [
              "Add a member to the CI Project team",
              "My answers: 1) PROJ-2026-0007 Ada Smith member → Something else",
            ]
          : [
              "Complete the phase of the CI Project",
              "My answers: 1) PROJ-2026-0007 Define → Something else",
            ];
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
  it("refuses two named projects, including when the proposal chooses one", async () => {
    const f = fixture("assign_team_member");
    f.tables.ci_projects!.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Other retrofit",
    });
    f.c.userTexts = [
      "Add Ada Smith as member to PROJ-2026-0007 and PROJ-2026-0008",
    ];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it.each(["assign_team_member", "complete_phase"] as const)(
    "honours a withdrawal after the original request (%s)",
    async (op) => {
      const f = fixture(op);
      f.c.userTexts.push("My answers: 1) Continue? → Cancel");
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
  it("allows an ended assignment but refuses inactive people", async () => {
    const f = fixture("assign_team_member");
    f.tables.ci_project_team_assignments!.push({
      ...f.owner,
      id: randomUUID(),
      membership_id: f.personId,
      team_role: "member",
      valid_to: "2026-12-20T10:00:00Z",
    });
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
    f.people[0]!.status = "inactive";
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it("rechecks people activity and entitlement at approval", async () => {
    const f = fixture("assign_team_member"),
      p = await prepare(f);
    f.people[0]!.status = "inactive";
    expect(
      (await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID())).ok,
    ).toBe(false);
    f.people[0]!.status = "active";
    entitlement.mockResolvedValue({
      ok: false,
      error: "Missing project entitlement",
    });
    expect(
      (await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID())).ok,
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("makes a current-phase completion explicit, without starting a project or skipping", async () => {
    const f = fixture("complete_phase", { phase: null });
    f.c.userTexts = ["Complete the current phase of PROJ-2026-0007"];
    const p = await prepare(f);
    expect(
      await applyWorkspaceCiProjectBenefit(f.c, p, randomUUID()),
    ).toMatchObject({ ok: true });
    expect(f.phase.status).toBe("completed");
    expect(f.next.status).toBe("in_progress");
    expect(f.row.status).toBe("active");
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it.each(["assign_team_member", "complete_phase"] as const)(
    "refuses unreadable project state (%s)",
    async (op) => {
      const f = fixture(op);
      f.faults.add("ci_project_team_assignments");
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      expect(f.write).not.toHaveBeenCalled();
    },
  );
});

describe("project mutation permission matrix", () => {
  it("denies a pre-active creator with product manage permission but no project-unit grant", async () => {
    const f = fixture("assign_team_member");
    scoped.mockResolvedValue(false);
    f.row.created_by_membership_id = f.c.membershipId;
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
    permission.mockResolvedValue(false);
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
  it.each(["assign_team_member", "complete_phase"] as const)(
    "requires the correct scoped manage grant (%s)",
    async (op) => {
      const f = fixture(op);
      scoped.mockResolvedValue(false);
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
      scoped.mockImplementation(
        async (key, unit) => key === "projects.manage" && unit === f.unitId,
      );
      expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
    },
  );
  it("does not give an active creator the pre-active team-edit exception to phase completion", async () => {
    const f = fixture("complete_phase");
    f.row.created_by_membership_id = f.c.membershipId;
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(false);
  });
});

describe("routing does not replace legacy proposals", () => {
  it.each([
    "Add a project action called Train team to CI Project Yield",
    "Create a linked Benefit for CI Project Yield",
    "Make a new CI project with owner Ada",
    "Complete the CI Project Yield after the phase",
    "Complete the action in the project phase",
  ])("does not take over %s", (text) => {
    expect(ciProjectWriteIntent(text)).toBeNull();
  });
  it("recognises an explicit project phase completion", () => {
    expect(ciProjectWriteIntent("Complete the project phase Define")).toBe(
      "complete_phase",
    );
  });
});

const nameVariants = (name: string) => [
  ...[
    "Phase Two",
    "Team B",
    "Project X",
    "Member Drive",
    "and more",
    "then before",
    "after",
    "owner",
    "sponsor",
    "facilitator",
    "role",
    "completed",
    "submitted",
    "5S",
    "Gemba",
    "maturity",
    "skill",
    "Extended",
    "(night)",
    ") North",
    '" North',
  ].map((x) => name + " " + x),
  ...["?", ".", "!", ":", ";", ",", "+", "→", "=", "|", "~", "/", "—"].flatMap(
    (x) => [name + x + " North", "North" + x + " " + name],
  ),
];
function assertQuestion(
  r: Awaited<ReturnType<typeof prepareWorkspaceCiProjectBenefit>>,
) {
  expect(r.ok).toBe(false);
  expect(r).toHaveProperty("questionCard");
  if ("questionCard" in r && r.questionCard) {
    const card = parseWorkspaceQuestionCard(r.questionCard);
    expect(card).toBeDefined();
    const labels = card!.questions.flatMap((q) =>
      q.options.map((o) => o.label.toLowerCase()),
    );
    expect(new Set(labels).size).toBe(labels.length);
  }
}
describe("generated write-name variants", () => {
  const records = [
    { kind: "target", name: "Guard retrofit", op: "assign_team_member" },
    { kind: "target", name: "PROJ-2026-0007", op: "assign_team_member" },
    { kind: "person", name: "Ada Smith", op: "assign_team_member" },
    { kind: "person", name: "Old Owner", op: "assign_team_member" },
    { kind: "phase", name: "Define", op: "complete_phase" },
    { kind: "phase", name: "Measure", op: "complete_phase" },
  ] as const;
  const request = (kind: string, name: string) =>
    kind === "target"
      ? "Add Ada Smith to the team of " + name + " as member"
      : kind === "person"
        ? "Add " + name + " to the team of PROJ-2026-0007 as member"
        : "Complete " + name + " phase of PROJ-2026-0007";
  const prompt = (kind: string) =>
    kind === "target"
      ? "Which CI Project?"
      : kind === "person"
        ? "Who should join the CI Project team?"
        : "Which current phase should be completed?";
  for (const { kind, name, op } of records) {
    for (const longer of nameVariants(name)) {
      for (const format of ["request", "quoted", "card"]) {
        it("rejects " + kind + " " + format + " " + longer, async () => {
          const f = fixture(op, { [kind]: name });
          if (kind === "phase" && name === "Measure") {
            f.phase.status = "completed";
            f.next.status = "in_progress";
          }
          f.c.userTexts =
            format === "card"
              ? [
                  request(kind, name),
                  "My answers: 1) " + prompt(kind) + " → " + longer,
                ]
              : [
                  request(
                    kind,
                    format === "quoted" ? '"' + longer + '"' : longer,
                  ),
                ];
          assertQuestion(await prepareWorkspaceCiProjectBenefit(f.c));
          expect(f.write).not.toHaveBeenCalled();
        });
      }
    }
    for (const exact of [
      name,
      name.toUpperCase(),
      '"' + name + '"',
      name + ".",
    ]) {
      it("accepts exact " + kind + " " + exact, async () => {
        const f = fixture(op, { [kind]: name });
        if (kind === "phase" && name === "Measure") {
          f.phase.status = "completed";
          f.next.status = "in_progress";
        }
        f.c.userTexts = [request(kind, exact)];
        expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
      });
    }
  }
});
describe("generated project withdrawals", () => {
  for (const op of ["assign_team_member", "complete_phase"] as const)
    for (const ending of [
      "Actually, leave it",
      "Actually, cancel that",
      "Cancel that",
      "Scratch that",
      "No, cancel",
      "Never mind",
      "Forget it",
      "Don't bother",
      "Stop",
      "Leave it",
      "Cancel",
    ])
      for (const format of ["same message", "card", "next turn"])
        it(op + " refuses " + ending + " " + format, async () => {
          const f = fixture(op);
          if (format === "same message") f.c.userTexts[0] += ". " + ending;
          else
            f.c.userTexts.push(
              format === "card"
                ? "My answers: 1) Continue? → " + ending
                : ending,
            );
          const r = await prepareWorkspaceCiProjectBenefit(f.c);
          expect(r).toMatchObject({
            ok: false,
            message: "OK, I won't make that change.",
          });
          expect(r).not.toHaveProperty("questionCard");
          expect(f.write).not.toHaveBeenCalled();
        });
  it("allows quoted cancellation words within a project name", async () => {
    const f = fixture("assign_team_member", {
      target: "Guard retrofit. Cancel that",
    });
    f.row.title = "Guard retrofit. Cancel that";
    f.c.userTexts = [
      'Add Ada Smith to the team of "Guard retrofit. Cancel that" as member',
    ];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
  });
});
describe("review phase messages and owner details", () => {
  it.each([
    "Move PROJ-2026-0007 to the next phase",
    "Close the Define phase of PROJ-2026-0007",
    "Complete the phase of PROJ-2026-0007",
  ])("accepts %s", async (text) => {
    const f = fixture("complete_phase", { phase: null });
    f.c.userTexts = [text];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
  });
  it("gives the other phase status and current phase, without a card", async () => {
    const f = fixture("complete_phase", { phase: "Measure" });
    f.c.userTexts = ["Complete Measure phase of PROJ-2026-0007"];
    const r = await prepareWorkspaceCiProjectBenefit(f.c);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Measure.*Not started.*Define/i),
    });
    expect(r).not.toHaveProperty("questionCard");
  });
  it("names the current owner", async () => {
    const f = fixture("assign_team_member", { role: "owner" });
    f.c.userTexts = ["Assign Ada Smith as owner of PROJ-2026-0007"];
    expect(await prepareWorkspaceCiProjectBenefit(f.c)).toMatchObject({
      ok: true,
      preview: {
        note: expect.stringContaining(
          "This replaces Old Owner as project owner",
        ),
      },
    });
  });
});
describe("scoped permissions at every write boundary", () => {
  for (const op of ["assign_team_member", "complete_phase"] as const)
    for (const grant of ["creator", "another unit", "org-wide", "none"])
      it(op + " " + grant, async () => {
        const f = fixture(op);
        if (grant === "creator")
          f.row.created_by_membership_id = f.c.membershipId;
        const grantPermission = () =>
          scoped.mockImplementation(
            async (_key, unit) => grant === "org-wide" && !unit,
          );
        const p = await prepare(f);
        grantPermission();
        expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(
          grant === "org-wide",
        );
        const token = randomUUID();
        expect((await applyWorkspaceCiProjectBenefit(f.c, p, token)).ok).toBe(
          grant === "org-wide",
        );
        scoped.mockResolvedValue(true);
        const lostToken = randomUUID();
        f.mode.lost = true;
        if (grant !== "org-wide")
          expect(
            (await applyWorkspaceCiProjectBenefit(f.c, p, lostToken)).ok,
          ).toBe(true);
        grantPermission();
        expect(
          (await validateCiProjectBenefitReceipt(f.c, p, f.projectId)).ok,
        ).toBe(grant === "org-wide");
        expect(
          (
            await applyWorkspaceCiProjectBenefit(
              f.c,
              p,
              grant === "org-wide" ? token : lostToken,
            )
          ).ok,
        ).toBe(grant === "org-wide");
        expect(f.write).toHaveBeenCalledTimes(1);
      });
});

describe("explicit corrections and unique project options", () => {
  it("accepts a corrected option for an originally unresolved project name", async () => {
    const f = fixture("assign_team_member", { target: "Guard retrofit" });
    f.c.userTexts = [
      "Add Ada Smith to the team of Guard retrofit Phase Two as member",
    ];
    const result = await prepareWorkspaceCiProjectBenefit(f.c);
    assertQuestion(result);
    if (!("questionCard" in result) || !result.questionCard)
      throw Error("Missing card");
    const option = parseWorkspaceQuestionCard(result.questionCard)!
      .questions[0]!.options[0]!.label;
    f.c.userTexts.push("My answers: 1) Which CI Project? → " + option);
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
  });
  it("disambiguates duplicate titles and accepts the selected label", async () => {
    const f = fixture("assign_team_member", { target: "Guard retrofit" });
    f.tables.ci_projects!.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      status: "submitted",
    });
    f.c.userTexts = ["Add Ada Smith to the team of Guard retrofit as member"];
    const result = await prepareWorkspaceCiProjectBenefit(f.c);
    assertQuestion(result);
    if (!("questionCard" in result) || !result.questionCard)
      throw Error("Missing card");
    const options = parseWorkspaceQuestionCard(result.questionCard)!
      .questions[0]!.options;
    expect(options).toHaveLength(2);
    const selected = options.find((o) => o.label.includes("0007"))!;
    f.c.userTexts.push("My answers: 1) Which CI Project? → " + selected.label);
    expect(await prepareWorkspaceCiProjectBenefit(f.c)).toMatchObject({
      ok: true,
      ciProjectBenefitPlan: { projectId: f.projectId },
    });
  });
  it("selects the current phase after a project card, without forcing a phase selection", async () => {
    const f = fixture("complete_phase", { phase: null });
    f.c.userTexts = [
      "Complete the current phase of the CI Project",
      "My answers: 1) Which CI Project? → PROJ-2026-0007",
    ];
    expect((await prepareWorkspaceCiProjectBenefit(f.c)).ok).toBe(true);
  });
});
