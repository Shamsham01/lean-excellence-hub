import { workspaceTextLimit } from "@/modules/leanai-context/assistant/project-completion-text";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  emptyProjectLifecycleProposal,
  type WorkspaceProjectLifecycleProposal,
  type WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceCiProjectLifecycle,
  applyWorkspaceCiProjectLifecycle,
  validateCiProjectLifecycleReceipt,
  ciProjectLifecycleIntent,
  ciProjectLifecycleRoutingIntent,
  ciProjectLifecyclePendingReadTarget,
  ciProjectLifecycleCorrection,
  ciProjectLifecycleOutOfScope,
  ciProjectLifecycleCancelledSince,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-lifecycle-plan";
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
type Op =
  | "submit_charter"
  | "approve"
  | "start"
  | "return_to_draft"
  | "hold"
  | "resume"
  | "complete"
  | "cancel";
const statusFor = {
  submit_charter: "draft",
  approve: "submitted",
  start: "approved",
  return_to_draft: "approved",
  hold: "active",
  resume: "on_hold",
  complete: "active",
  cancel: "draft",
};
const resultFor = {
  submit_charter: "submitted",
  approve: "approved",
  start: "active",
  return_to_draft: "draft",
  hold: "on_hold",
  resume: "active",
  complete: "completed",
  cancel: "cancelled",
};
const rpcFor = {
  submit_charter: "submit_project",
  approve: "approve_project",
  start: "start_project",
  return_to_draft: "return_project_to_draft",
  hold: "hold_project",
  resume: "resume_project",
  complete: "complete_project",
  cancel: "cancel_project",
};
const requestFor = (op: Op, name: string) =>
  op === "submit_charter"
    ? "Submit the charter for " + name
    : op === "return_to_draft"
      ? "Return " + name + " to draft"
      : op === "approve"
        ? "Approve " + name
        : op === "start"
          ? "Start " + name
          : op === "complete"
            ? "Complete " + name + ": Scrap reduced by 20%."
            : op[0]!.toUpperCase() + op.slice(1) + " " + name;
function raw(op: Op, patch: Row = {}) {
  return {
    ...emptyProjectLifecycleProposal("project." + op),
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
    project_lifecycle: { action: op, target: "PROJ-2026-0007", ...patch },
    why: "Review project change",
  };
}
function proposal(op: Op, patch: Row = {}) {
  const p = parseWorkspaceRecordProposal(raw(op, patch));
  if (!p) throw Error("Fixture proposal did not parse");
  return p as WorkspaceProjectLifecycleProposal;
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
    status: statusFor[op],
    problem_statement: "Leaks",
    objective: "Resolve leaks",
    charter_submitted_at: (op === "submit_charter"
      ? null
      : "2026-12-19T12:00:00Z") as string | null,
    charter_submitted_by_membership_id: (op === "submit_charter"
      ? null
      : personId) as string | null,
    actual_start_at: null as string | null,
    actual_end_at: null as string | null,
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
    ci_project_phases: [],
    ci_project_status_history: [],
    ci_project_completion_snapshots: [],
    ci_project_methodology_versions: [
      {
        id: row.methodology_version_id,
        organisation_id: organisationId,
        methodology_id: phaseId,
        version_number: 1,
        status: "published",
      },
    ],
    ci_project_methodologies: [
      { id: phaseId, organisation_id: organisationId, name: "DMAIC" },
    ],
    ci_project_methodology_phases: [
      {
        id: phase.methodology_phase_id,
        organisation_id: organisationId,
        methodology_version_id: row.methodology_version_id,
        title: "Define",
        phase_key: "define",
        display_order: 1,
      },
      {
        id: next.methodology_phase_id,
        organisation_id: organisationId,
        methodology_version_id: row.methodology_version_id,
        title: "Measure",
        phase_key: "measure",
        display_order: 2,
      },
    ],
    ci_project_metrics: [],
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
  const rpc = vi.fn(
    async (
      name: string,
      args: Row = {},
    ): Promise<{
      data: unknown;
      error: { message: string; code?: string } | null;
    }> => {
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
      if (name === rpcFor[op]) {
        if (!mode.noChange) {
          const old = row.status;
          row.status = resultFor[op];
          row.updated_at = now;
          if (op === "submit_charter") {
            row.charter_submitted_at = now;
            row.charter_submitted_by_membership_id = membershipId;
          }
          if (op === "start") {
            row.actual_start_at = now;
            tables.ci_project_phases = [
              { ...phase, started_at: now, created_at: now },
              { ...next, created_at: now },
            ];
          }
          if (op === "complete" || op === "cancel") row.actual_end_at = now;
          if (op === "complete")
            tables.ci_project_completion_snapshots!.push({
              id: randomUUID(),
              organisation_id: organisationId,
              project_id: projectId,
              captured_by_membership_id: membershipId,
              captured_at: now,
              outcome_summary: args.target_outcome_summary,
              lessons_learned: args.target_lessons_learned,
              sustainment_summary: args.target_sustainment_summary,
            });
          tables.ci_project_status_history!.push({
            id: randomUUID(),
            organisation_id: organisationId,
            project_id: projectId,
            from_status: old,
            to_status: row.status,
            changed_by_membership_id: membershipId,
            changed_at: now,
            reason: null,
          });
        }
        data = true;
      } else throw Error(name);
      if (mode.lost) throw Error("lost response");
      return { data: mode.invalid ? false : data, error: null };
    },
  );
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal: proposal(op, patch),
    userTexts: [requestFor(op, "PROJ-2026-0007")],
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

async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCiProjectLifecycle(f.c);
  if (!r.ok) throw Error(r.message);
  return r.ciProjectLifecyclePlan;
}
describe.each([
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
] as const)("project.%s", (op) => {
  it("prepares, applies once, validates receipt and recovers lost response", async () => {
    for (const lost of [false, true]) {
      const f = fixture(op),
        p = await prepare(f),
        token = randomUUID();
      expect(f.write).not.toHaveBeenCalled();
      f.mode.lost = lost;
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, p, token),
      ).toMatchObject({ ok: true, id: f.projectId });
      expect(f.write).toHaveBeenCalledExactlyOnceWith(rpcFor[op], {
        target_project_id: f.projectId,
      });
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, p, token),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(
        await validateCiProjectLifecycleReceipt(f.c, p, f.projectId),
      ).toMatchObject({ ok: true });
      expect(f.write).toHaveBeenCalledTimes(1);
    }
  });
  it("refuses false and unverified result", async () => {
    for (const invalid of [true, false]) {
      const f = fixture(op),
        p = await prepare(f),
        token = randomUUID();
      f.mode.invalid = invalid;
      f.mode.noChange = !invalid;
      expect((await applyWorkspaceCiProjectLifecycle(f.c, p, token)).ok).toBe(
        false,
      );
      expect((await applyWorkspaceCiProjectLifecycle(f.c, p, token)).ok).toBe(
        false,
      );
      expect(f.write).toHaveBeenCalledTimes(1);
    }
  });
  it("checks status, permission, entitlement and staleness", async () => {
    for (const status of [
      "draft",
      "submitted",
      "approved",
      "active",
      "on_hold",
      "completed",
      "cancelled",
    ]) {
      const f = fixture(op);
      f.row.status = status;
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(
        status === statusFor[op] ||
          (op === "return_to_draft" && status === "submitted"),
      );
      expect(f.write).not.toHaveBeenCalled();
    }
    const f = fixture(op),
      p = await prepare(f);
    scoped.mockResolvedValue(false);
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    expect(
      (await applyWorkspaceCiProjectLifecycle(f.c, p, randomUUID())).ok,
    ).toBe(false);
    scoped.mockResolvedValue(true);
    entitlement.mockResolvedValue({ ok: false, error: "Missing projects" });
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    entitlement.mockResolvedValue({ ok: true });
    f.row.updated_at = new Date().toISOString();
    expect(
      (await applyWorkspaceCiProjectLifecycle(f.c, p, randomUUID())).ok,
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it("generates valid everyday wording", async () => {
    const f = fixture(op, { target: "Guard retrofit" });
    const forms = {
      submit_charter: [
        "Submit the charter for Guard retrofit",
        "Submit Guard retrofit for approval",
      ],
      approve: [
        "Approve Guard retrofit",
        "Approve the charter of Guard retrofit",
      ],
      start: ["Start Guard retrofit", "Start the project Guard retrofit"],
      return_to_draft: [
        "Return Guard retrofit to draft",
        "Send Guard retrofit back to draft",
      ],
    }[op];
    const separators = [" ", ", ", ". ", " - ", "… ", "? ", "! ", "\n"];
    const rows = forms.flatMap((base) => [
      ...LIFECYCLE_REQUEST_OPENINGS.map(
        (w, i) => w + separators[i % separators.length] + base,
      ),
      ...LIFECYCLE_REQUEST_ENDINGS.map(
        (w, i) =>
          base +
          separators[i % separators.length] +
          w +
          (i % 3 === 0 ? "?" : i % 3 === 1 ? "!" : ""),
      ),
    ]);
    rows.push(
      "Hi, could you " +
        requestFor(op, "Guard retrofit").toLowerCase() +
        " please?",
      requestFor(op, '"Guard retrofit"'),
      requestFor(op, "GUARD RETROFIT"),
      requestFor(op, "Guard retrofit") + " today, thanks",
    );
    for (const msg of rows) {
      f.c.userTexts = [msg];
      const r = await prepareWorkspaceCiProjectLifecycle(f.c);
      expect(r, msg).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: { projectId: f.projectId, operation: op },
      });
    }
    console.info("Step 35 valid-phrasing", op, rows.length, "passed");
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("generates longer name and withdrawn request controls", async () => {
    const f = fixture(op, { target: "Guard retrofit" });
    const base = requestFor(op, "Guard retrofit");
    const suffixes = [
      " Phase Two",
      " Extended",
      " Team B",
      " Project X",
      " Member Drive",
      " owner",
      " sponsor",
      " facilitator",
      " role",
      " and more",
      " then before",
      " before",
      " after",
      " in progress",
      " 5S",
      " Gemba",
      " maturity",
      " skill",
      "? North",
      ". North",
      "! North",
      ": North",
      "; North",
      ", North",
      " (night)",
      " + North",
      " → North",
      " = North",
      " | North",
      " ~ North",
      "/North",
      "—North",
    ];
    let nameRows = 0;
    for (const name of ["Guard retrofit", "PROJ-2026-0007"]) {
      f.c.proposal = proposal(op, { target: name });
      for (const suffix of suffixes)
        for (const msg of [
          requestFor(op, name + suffix),
          requestFor(op, '"' + name + suffix + '"'),
          "My answers: 1) Which CI Project? → " + name + suffix,
        ]) {
          nameRows++;
          f.c.userTexts = msg.startsWith("My answers")
            ? [requestFor(op, name), msg]
            : [msg];
          const r = await prepareWorkspaceCiProjectLifecycle(f.c);
          expect(r.ok, msg).toBe(false);
          if ("questionCard" in r && r.questionCard) {
            for (const q of (r.questionCard as WorkspaceQuestionCard).questions)
              expect(new Set(q.options.map((o) => o.label)).size).toBe(
                q.options.length,
              );
          }
        }
    }
    f.c.proposal = proposal(op, { target: "Guard retrofit" });
    console.info("Step 35 longer names", op, nameRows, "passed");
    let cancellationRows = 0;
    for (const phrase of [
      "Actually, leave it",
      "Actually, cancel that",
      "Cancel that",
      "Cancel that please",
      "Cancel that, thanks",
      "Scratch that",
      "No, cancel",
      "Never mind",
      "Forget it",
      "Don't bother",
      "Stop",
      "Leave it",
      "No",
    ]) {
      for (const texts of [
        [base + ". " + phrase],
        [base, phrase],
        [base, "My answers: 1) Confirm? → " + phrase],
      ]) {
        cancellationRows++;
        f.c.userTexts = texts;
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          texts.join(" / "),
        ).toEqual({ ok: false, message: "OK, I won't make that change." });
      }
    }
    console.info(
      "Step 35 withdrawal without courtesy",
      op,
      cancellationRows,
      "passed",
    );
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("later corrections never select old project, unrelated followups keep it", async () => {
    const f = fixture(op, { target: "Guard retrofit" }),
      base = requestFor(op, "Guard retrofit");
    f.tables.ci_projects!.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Other project",
    });
    for (const word of [
      "Actually use",
      "No, use",
      "Actually",
      "Make it",
      "Rather",
      "Sorry",
      "I meant",
      "I mean",
      "Switch to",
      "Change to",
      "Use",
      "Select",
    ]) {
      for (const target of [
        "PROJ-2026-0008",
        "PROJ-2026-0099",
        "Other project",
      ]) {
        f.c.userTexts = [base, word + " " + target];
        expect(
          (await prepareWorkspaceCiProjectLifecycle(f.c)).ok,
          word + " " + target,
        ).toBe(false);
      }
    }
    f.c.userTexts = [base, "My answers: 1) Confirm? → PROJ-2026-0008"];
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    for (const msg of ["Use gloves", "Change gloves", "Select gloves"]) {
      f.c.userTexts = [base, msg];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, msg).toBe(
        true,
      );
    }
    expect(f.write).not.toHaveBeenCalled();
  });
});

describe.each([
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
  "hold",
  "resume",
  "complete",
  "cancel",
] as const)("lifecycle token %s", (op) => {
  it("rejects wrong binding, expired token, oversized plan; signed replay checks access", async () => {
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
    const token = signWorkspaceApproval(binding, { ciProjectLifecyclePlan: p });
    expect(token).toBeTruthy();
    const input = { ...binding, approvalToken: token! };
    for (const patch of [
      { approvalToken: "bad" },
      {
        approvalToken: token!.slice(0, -1) + (token!.endsWith("a") ? "b" : "a"),
      },
      { approvalToken: "x".repeat(65000) },
      { proposalKey: randomUUID() },
      { turnId: randomUUID() },
      { sessionId: randomUUID() },
      { proposal: proposal(op === "start" ? "approve" : "start") },
    ]) {
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...f.c,
            input: { ...input, ...patch },
          })
        ).ok,
      ).toBe(false);
    }
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          site: {
            ...f.c.site,
            activeSiteId: randomUUID(),
          } as ActiveSiteContext,
          input,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          membershipId: randomUUID(),
          input,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...f.c,
          organisationId: randomUUID(),
          input,
        })
      ).ok,
    ).toBe(false);
    const now = Date.now();
    const date = vi.spyOn(Date, "now").mockReturnValue(now + 31 * 60000);
    try {
      expect(
        (await applyValidatedWorkspaceProposal({ ...f.c, input })).ok,
      ).toBe(false);
    } finally {
      date.mockRestore();
    }
    expect(
      signWorkspaceApproval(binding, {
        ciProjectLifecyclePlan: {
          ...p,
          original: {
            ...p.original,
            project: { ...p.original.project, title: "x".repeat(40000) },
          },
        },
      }),
    ).toBeNull();
    expect(f.write).not.toHaveBeenCalled();
    const cancelled = await applyValidatedWorkspaceProposal({
      ...f.c,
      input,
      sessionDetail: {
        messages: [
          { id: binding.turnId, role: "assistant", content: "Review change" },
          { id: "later", role: "user", content: "Cancel that, thanks" },
        ],
      },
    });
    expect(cancelled.ok).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
    expect(
      await applyValidatedWorkspaceProposal({ ...f.c, input }),
    ).toMatchObject({ ok: true });
    expect(
      await applyValidatedWorkspaceProposal({ ...f.c, input }),
    ).toMatchObject({ ok: true, alreadyCreated: true });
    scoped.mockResolvedValue(false);
    expect((await applyValidatedWorkspaceProposal({ ...f.c, input })).ok).toBe(
      false,
    );
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("refuses missing or duplicate catalogue and project-specific readiness", async () => {
    const f = fixture(op, { target: "Guard retrofit" });
    f.c.userTexts = [requestFor(op, "Guard retrofit")];
    f.tables.ci_projects!.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
    });
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    const ambiguous = await prepareWorkspaceCiProjectLifecycle(f.c);
    expect(ambiguous).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "project_reference" }] },
    });
    if ("questionCard" in ambiguous && ambiguous.questionCard) {
      const options = (ambiguous.questionCard as WorkspaceQuestionCard)
        .questions[0]!.options;
      expect(options.length).toBe(2);
      expect(new Set(options.map((o) => o.label)).size).toBe(2);
      const selected = options.find((o) => o.label.includes("PROJ-2026-0007"))!;
      f.c.userTexts = [
        requestFor(op, "Guard retrofit"),
        "My answers: 1) Which CI Project? → " + selected.label,
      ];
      f.c.proposal = proposal(op, { target: selected.label });
      expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: { projectId: f.projectId },
      });
    }
    f.tables.ci_projects!.pop();
    if (op === "submit_charter") {
      for (const field of [
        "title",
        "problem_statement",
        "objective",
        "methodology_version_id",
      ] as const) {
        const before = f.row[field];
        Object.assign(f.row, { [field]: null });
        f.c.userTexts = [requestFor(op, "PROJ-2026-0007")];
        f.c.proposal = proposal(op);
        expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
        Object.assign(f.row, { [field]: before });
      }
      f.tables.ci_project_methodology_versions![0]!.status = "draft";
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
      f.tables.ci_project_methodology_versions![0]!.status = "published";
      f.tables.ci_project_team_assignments = [];
      expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
        ok: false,
        message: expect.stringContaining("Exactly one active owner"),
      });
      f.tables.ci_project_team_assignments = [f.owner];
      f.tables.ci_project_team_assignments!.push({
        ...f.owner,
        id: randomUUID(),
      });
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    }
    if (op === "start") {
      f.tables.ci_project_methodology_phases = [];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    }
    expect(f.write).not.toHaveBeenCalled();
  });
});

describe.each([
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
] as const)("lifecycle boundaries %s", (op) => {
  it("protects literal courtesy-ending titles and never resolves longer prefixes", async () => {
    const f = fixture(op, { target: "Guard retrofit" });
    for (const prefix of [
      "North/",
      "North, ",
      "North — ",
      "North. ",
      'North "',
    ]) {
      for (const name of [
        prefix + "Guard retrofit",
        '"' + prefix + "Guard retrofit" + '"',
      ]) {
        f.c.userTexts = [requestFor(op, name)];
        expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, name).toBe(
          false,
        );
      }
    }
    for (const ending of LIFECYCLE_REQUEST_ENDINGS) {
      const full = "Guard retrofit " + ending;
      f.tables.ci_projects!.push({
        ...f.row,
        id: randomUUID(),
        project_number: "PROJ-2026-0010",
        title: full,
      });
      f.tables.ci_project_team_assignments!.push({
        ...f.owner,
        id: randomUUID(),
        project_id: f.tables.ci_projects!.at(-1)!.id,
      });
      f.c.userTexts = [requestFor(op, full)];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, full).toBe(
        false,
      );
      f.c.proposal = proposal(op, { target: full });
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, full).toBe(
        true,
      );
      f.c.proposal = proposal(op, { target: "Guard retrofit" });
      f.tables.ci_projects!.pop();
      f.tables.ci_project_team_assignments!.pop();
    }
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("uses only the latest selected project and rejects conditional or informational wording", async () => {
    const f = fixture(op, { target: "Guard retrofit" }),
      base = requestFor(op, "Guard retrofit");
    f.tables.ci_projects!.push({
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Other project",
    });
    f.tables.ci_project_team_assignments!.push({
      ...f.owner,
      id: randomUUID(),
      project_id: f.tables.ci_projects!.at(-1)!.id,
    });
    for (const wording of [
      "Don't ",
      "Do not ",
      "Never ",
      "Suppose we ",
      "Imagine we ",
      "If ready, ",
      "Should we ",
      "What happens when we ",
    ]) {
      f.c.userTexts = [wording + base];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, wording).toBe(
        false,
      );
    }
    for (const suffix of [
      " if the checks pass",
      " when approved",
      " unless delayed",
    ]) {
      f.c.userTexts = [base + suffix];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, suffix).toBe(
        false,
      );
    }
    f.c.proposal = proposal(op, { target: "PROJ-2026-0008" });
    for (const correction of [
      "Actually PROJ-2026-0008",
      "No, use PROJ-2026-0008",
      "Make it Other project",
      "My answers: 1) Confirm? → PROJ-2026-0008",
    ]) {
      f.c.userTexts = [base, correction];
      const result = await prepareWorkspaceCiProjectLifecycle(f.c);
      expect(result.ok, correction).toBe(true);
      if (result.ok)
        expect(result.ciProjectLifecyclePlan.projectId).toBe(
          f.tables.ci_projects!.at(-1)!.id,
        );
    }
    expect(f.write).not.toHaveBeenCalled();
  });
  it("combines every cancellation with lifecycle courtesies in all turn modes", async () => {
    const f = fixture(op),
      base = requestFor(op, "PROJ-2026-0007");
    let rows = 0;
    for (const ending of LIFECYCLE_REQUEST_ENDINGS)
      for (const phrase of [
        "Cancel that",
        "Actually, leave it",
        "Actually, cancel that",
        "No, cancel",
        "Never mind",
        "Scratch that",
        "Forget it",
        "Don't bother",
        "Stop",
        "Leave it",
        "No",
      ]) {
        const cancel = phrase + ", " + ending;
        for (const texts of [
          [base + ". " + cancel],
          [base, cancel],
          [base, "My answers: 1) Confirm? → " + cancel],
        ]) {
          rows++;
          f.c.userTexts = texts;
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            texts.join(" / "),
          ).toEqual({ ok: false, message: "OK, I won't make that change." });
        }
      }
    console.info("Step 35 withdrawal with courtesy", op, rows, "passed");
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
});

describe.each([
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
] as const)("Step 35 expanded matrices: %s", (op) => {
  it("resolves exact references and rejects conflicting or ambiguous corrections", async () => {
    const f = fixture(op);
    const alternate = {
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Operator’s guard retrofit",
    };
    const ambiguous = {
      ...alternate,
      id: randomUUID(),
      project_number: "PROJ-2026-0009",
      title: "Ambiguous title",
    };
    const wrongStatus = {
      ...alternate,
      id: randomUUID(),
      project_number: "PROJ-2026-0010",
      status: "cancelled",
      title: "Cancelled project",
    };
    for (const p of [
      alternate,
      ambiguous,
      { ...ambiguous, id: randomUUID(), project_number: "PROJ-2026-0011" },
      wrongStatus,
    ]) {
      f.tables.ci_projects!.push(p);
      f.tables.ci_project_team_assignments!.push({
        ...f.owner,
        id: randomUUID(),
        project_id: p.id,
      });
    }
    const base = requestFor(op, "PROJ-2026-0007");
    const cases = [
      "PROJ-2026-0008",
      "Operator’s guard retrofit",
      "operator's    guard retrofit",
      '"Operator’s guard retrofit"',
      "OPERATOR’S GUARD RETROFIT",
    ];
    let nameRows = 0;
    for (const target of cases) {
      f.c.proposal = proposal(op, { target: "PROJ-2026-0008" });
      f.c.userTexts = [requestFor(op, target)];
      expect(
        await prepareWorkspaceCiProjectLifecycle(f.c),
        target,
      ).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: { projectId: alternate.id },
      });
      nameRows++;
    }
    for (const status of ["completed", "cancelled"]) {
      f.row.status = status;
      f.c.proposal = proposal(op);
      f.c.userTexts = [base];
      expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
        ok: false,
      });
      nameRows++;
    }
    f.row.status = statusFor[op];
    console.info(
      "Step 35 exact names and terminal controls",
      op,
      nameRows,
      "passed",
    );
    let correctionRows = 0;
    for (const word of [
      "Actually use",
      "No, use",
      "Actually",
      "Make it",
      "Use",
      "I meant",
      "Sorry",
      "Switch to",
    ]) {
      for (const [target, model, expected] of [
        ["PROJ-2026-0008", "PROJ-2026-0008", true],
        ["Operator’s guard retrofit", "PROJ-2026-0008", true],
        ["PROJ-2026-0999", "PROJ-2026-0007", false],
        ["Ambiguous title", "Ambiguous title", false],
        ["PROJ-2026-0010", "PROJ-2026-0010", false],
        ["PROJ-2026-0008", "PROJ-2026-0007", false],
      ] as const)
        for (const courtesy of ["", ", thanks"])
          for (const card of [false, true]) {
            const correction = word + " " + target + courtesy;
            f.c.userTexts = [
              base,
              card
                ? "My answers: 1) Which CI Project? → " + correction
                : correction,
            ];
            // Typed card replies can use a correction introduction, too.
            f.c.proposal = proposal(op, { target: model });
            const r = await prepareWorkspaceCiProjectLifecycle(f.c);
            expect(r.ok, f.c.userTexts.join(" / ")).toBe(expected);
            if (r.ok)
              expect(r.ciProjectLifecyclePlan.projectId).toBe(alternate.id);
            correctionRows++;
          }
    }
    console.info("Step 35 correction", op, correctionRows, "passed");
    f.c.proposal = proposal(op);
    for (const msg of [
      "Cancel PROJ-2026-0007",
      "Cancel the Guard retrofit project",
    ]) {
      f.c.userTexts = [base, msg];
      const result = await prepareWorkspaceCiProjectLifecycle(f.c);
      expect(result.ok).toBe(false);
      f.c.proposal = proposal("cancel");
      expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: { operation: "cancel", projectId: f.projectId },
      });
      f.c.proposal = proposal(op);
    }
    f.row.title = "Guard retrofit, cancel that";
    f.c.userTexts = [requestFor(op, '"Guard retrofit, cancel that"')];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: true,
    });
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("enforces scope and billing before preparation, approval, replay and recovery", async () => {
    for (const gate of [
      "scope",
      "cross-site",
      "null-site",
      "cross-org",
      "no-permission",
      "creator",
      "unit-other",
      "entitlement",
      "expired",
      "readonly",
      "unsubscribed",
    ] as const) {
      const f = fixture(op);
      const plan = await prepare(f);
      const deny = () => {
        switch (gate) {
          case "scope":
            f.c.site = {
              ...f.c.site,
              mode: "all",
              activeSiteId: null,
            } as ActiveSiteContext;
            break;
          case "cross-site":
            f.row.site_unit_id = randomUUID();
            break;
          case "null-site":
            Object.assign(f.row, { site_unit_id: null });
            break;
          case "cross-org":
            f.row.organisation_id = randomUUID();
            break;
          case "no-permission":
            permission.mockResolvedValue(false);
            break;
          case "creator":
            f.row.created_by_membership_id = f.c.membershipId;
            scoped.mockResolvedValue(false);
            break;
          case "unit-other":
            scoped.mockImplementation(
              async (_p: string, unit: string) => unit === randomUUID(),
            );
            break;
          case "entitlement":
            entitlement.mockResolvedValue({
              ok: false,
              error: "Module missing",
            });
            break;
          case "expired":
            trial.mockResolvedValue({
              active: true,
              readOnly: false,
              status: "provisioned",
              expiresAt: "2020-01-01",
            });
            break;
          case "readonly":
            trial.mockResolvedValue({
              active: true,
              readOnly: true,
              status: "provisioned",
              expiresAt: "2099-01-01",
            });
            break;
          case "unsubscribed":
            trial.mockResolvedValue({ active: false });
            f.billing.billing_state = "inactive";
            break;
        }
      };
      deny();
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, gate).toBe(
        false,
      );
      expect(
        (await applyWorkspaceCiProjectLifecycle(f.c, plan, randomUUID())).ok,
        gate,
      ).toBe(false);
      expect(
        (await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId)).ok,
        gate,
      ).toBe(false);
      expect(f.write, gate).not.toHaveBeenCalled();
      permission.mockResolvedValue(true);
      scoped.mockResolvedValue(true);
      entitlement.mockResolvedValue({ ok: true });
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
    }
    const f = fixture(op);
    trial.mockResolvedValue({ active: false });
    scoped.mockImplementation(
      async (_p: string, unit: string) => unit === f.unitId,
    );
    const plan = await prepare(f);
    const token = randomUUID();
    f.mode.lost = true;
    expect(
      await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
    ).toMatchObject({ ok: true });
    entitlement.mockResolvedValue({ ok: false, error: "Module missing" });
    expect((await applyWorkspaceCiProjectLifecycle(f.c, plan, token)).ok).toBe(
      false,
    );
    expect(
      (await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId)).ok,
    ).toBe(false);
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it("refuses recovery after the project moved forward, or extra history appears", async () => {
    const f = fixture(op),
      p = await prepare(f),
      token = randomUUID();
    f.mode.lost = true;
    expect((await applyWorkspaceCiProjectLifecycle(f.c, p, token)).ok).toBe(
      true,
    );
    const original = f.tables.ci_project_status_history![0]!;
    for (const change of [
      { ...original, id: randomUUID() },
      { ...original, id: randomUUID(), to_status: "cancelled" },
    ]) {
      f.tables.ci_project_status_history!.push(change);
      expect((await applyWorkspaceCiProjectLifecycle(f.c, p, token)).ok).toBe(
        false,
      );
      expect(
        (await validateCiProjectLifecycleReceipt(f.c, p, f.projectId)).ok,
      ).toBe(false);
      f.tables.ci_project_status_history!.pop();
    }
    f.row.status = "cancelled";
    expect((await applyWorkspaceCiProjectLifecycle(f.c, p, token)).ok).toBe(
      false,
    );
    expect(f.write).toHaveBeenCalledTimes(1);
  });
});
it("keeps reads and other modules out of lifecycle routing", () => {
  const messages = [
    "Is PROJ-2026-0001 approved?",
    "Has the charter been submitted?",
    "What happens when a project starts?",
    "Approve the suggestion for the project",
    "Approve the Benefit forecast for PROJ-2026-0001",
    "Submit the formal maturity assessment for the project",
    "Submit the Benefit for approval",
    "Start a 5S audit for the project",
    "Start a Gemba walk for the project",
    "Start a self maturity assessment for the project",
    "Complete the Define phase of PROJ-2026-0001",
    "Assign Ada to the team of PROJ-2026-0001 as member",
    "Create a CI Project",
    "Create a Benefit for PROJ-2026-0001",
    "Create an action for PROJ-2026-0001",
  ];
  for (const message of messages) {
    expect(ciProjectLifecycleIntent(message), message).toBeNull();
    expect(ciProjectLifecycleOutOfScope(message), message).toBe(false);
  }
  console.info("Step 35 routing", messages.length, "passed");
});

it("validates strict payload and does not accept the wrong lifecycle action or mixed keys", () => {
  for (const op of [
    "submit_charter",
    "approve",
    "start",
    "return_to_draft",
  ] as const) {
    expect(parseWorkspaceRecordProposal(raw(op))).toMatchObject({
      type: "project." + op,
    });
    expect(
      parseWorkspaceRecordProposal(raw(op, { action: null, target: null })),
    ).toBeDefined();
    for (const patch of [
      { action: "hold" },
      { action: op === "start" ? "approve" : "start" },
      { target: randomUUID() },
      { target: "<project>" },
      { target: "x".repeat(1025) },
      { extra: "unexpected" },
    ]) {
      expect(parseWorkspaceRecordProposal(raw(op, patch))).toBeUndefined();
    }
    expect(
      parseWorkspaceRecordProposal({
        ...raw(op),
        project_phase_complete: { target: "Project", phase: "Define" },
      }),
    ).toBeUndefined();
  }
});
it("blocks a signed approval after a later withdrawal in the trusted conversation", () => {
  for (const text of [
    "Cancel that",
    "Cancel that, thanks",
    "My answers: 1) Confirm? → No",
    "Actually, leave it",
    "Cancel that, cheers",
  ]) {
    expect(
      ciProjectLifecycleCancelledSince(
        {
          messages: [
            { id: "turn", role: "assistant", content: "Review project" },
            { id: "later", role: "user", content: text },
          ],
        },
        "turn",
      ),
    ).toBe(true);
  }
});

it("asks a status-specific action or a single action before preparing a proposal", async () => {
  const f = fixture("submit_charter");
  f.c.userTexts = ["Change the status of PROJ-2026-0007"];
  const result = await prepareWorkspaceCiProjectLifecycle(f.c);
  expect(result).toMatchObject({
    ok: false,
    questionCard: {
      questions: [
        {
          field_key: "project_lifecycle_action",
          options: [
            { label: "Submit charter", value: "Submit charter" },
            { label: "Cancel project", value: "Cancel project" },
          ],
        },
      ],
    },
  });
  f.c.userTexts = ["Submit the charter and approve PROJ-2026-0007"];
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
    ok: false,
    questionCard: { questions: [{ field_key: "project_lifecycle_action" }] },
  });
  f.c.userTexts.push(
    "My answers: 1) Which single action should I prepare first? → Submit charter",
  );
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
    ok: true,
    ciProjectLifecyclePlan: {
      operation: "submit_charter",
      projectId: f.projectId,
    },
  });
  expect(f.write).not.toHaveBeenCalled();
});

it.each(["submit_charter", "approve", "start", "return_to_draft"] as const)(
  "maps definitive database errors and never retries %s",
  async (op) => {
    for (const [code, message, expected] of [
      ["42501", "permission denied", "permission"],
      ["P0002", "project not found", "not be found"],
      [
        "22023",
        "project requires exactly one active owner before submission",
        "exactly one active owner",
      ],
      [
        "22023",
        "project methodology version is not published",
        "must be published",
      ],
      ["23514", "constraint violation", "changed"],
      ["55000", "project is not submittable", "required status"],
    ] as const) {
      const f = fixture(op);
      const plan = await prepare(f);
      // Only replace the actual write RPC; all scope and snapshot reads stay real.
      const original = f.rpc.getMockImplementation()!;
      const blocked = vi.fn();
      f.rpc.mockImplementation(async (name, args) => {
        if (name === rpcFor[op]) {
          blocked(name, args);
          return { data: null, error: { code, message } };
        }
        return original(name, args);
      });
      const token = randomUUID();
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
      ).toMatchObject({
        ok: false,
        message: expect.stringContaining(expected),
      });
      expect(
        (await applyWorkspaceCiProjectLifecycle(f.c, plan, token)).ok,
      ).toBe(false);
      expect(blocked).toHaveBeenCalledTimes(1);
    }
  },
);

describe.each([
  "submit_charter",
  "approve",
  "start",
  "return_to_draft",
] as const)("lifecycle review %s", (op) => {
  it("resolves terminal punctuation without shortening catalogue names", async () => {
    const f = fixture(op);
    const forms = {
      submit_charter: [
        "Submit the charter for X",
        "Submit X for approval",
        "Submit the project charter for X",
        "Submit charter X",
        "Submit X charter",
        "Submit the X charter",
      ],
      approve: [
        "Approve X",
        "Approve the charter of X",
        "Approve the X charter",
        "Approve X charter",
        "Approve: X",
      ],
      start: ["Start X", "Start the project X"],
      return_to_draft: [
        "Return X to draft",
        "Send X back to draft",
        "Move X back to draft",
        "Put X back to draft",
        "Return the project X to draft",
        "Return X back to draft",
        "Please Return X to draft",
        "Could you return X to draft",
        "return X to draft",
      ],
    }[op];
    let count = 0;
    for (const form of forms)
      for (const name of ["PROJ-2026-0007", "Guard retrofit"])
        for (const suffix of [".", " .", "...", "…", "!", "?", " for me"]) {
          const text = form.replace("X", name) + suffix;
          f.c.userTexts = [text];
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            text,
          ).toMatchObject({
            ok: true,
            ciProjectLifecyclePlan: { projectId: f.projectId, operation: op },
          });
          expect(await ciProjectLifecycleRoutingIntent(f.c, text), text).toBe(
            op,
          );
          if (name.startsWith("PROJ-"))
            expect(ciProjectLifecycleIntent(text), text).toBe(op);
          count++;
        }
    for (const form of forms)
      for (const suffix of [".", "...", "…", " for me"]) {
        f.c.userTexts = [
          form.replace("X", "Guard retrofit Phase Two") + suffix,
        ];
        expect(
          (await prepareWorkspaceCiProjectLifecycle(f.c)).ok,
          f.c.userTexts[0],
        ).toBe(false);
        count++;
      }
    if (op === "submit_charter" || op === "approve") {
      f.c.userTexts = [
        (op === "submit_charter" ? "Submit" : "Approve") +
          " charter Guard retrofit charter",
      ];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
      count++;
    }
    // Literal names with terminal punctuation, or a courtesy-looking suffix,
    // take precedence over a shorter title.
    for (const title of [
      "Guard retrofit.",
      "Guard retrofit...",
      "Guard retrofit…",
      "Guard retrofit for me",
      "Can we improve guards",
    ]) {
      const other = {
        ...f.row,
        id: randomUUID(),
        project_number: "PROJ-2026-0012",
        title,
      };
      f.tables.ci_projects!.push(other);
      f.tables.ci_project_team_assignments!.push({
        ...f.owner,
        id: randomUUID(),
        project_id: other.id,
      });
      f.c.userTexts = [requestFor(op, title)];
      f.c.proposal = proposal(op, { target: other.project_number });
      expect(
        await prepareWorkspaceCiProjectLifecycle(f.c),
        title,
      ).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: { projectId: other.id },
      });
      count++;
      f.tables.ci_projects!.pop();
      f.tables.ci_project_team_assignments!.pop();
    }
    console.info("Step 35 review punctuation/grammar", op, count, "passed");
    expect(f.write).not.toHaveBeenCalled();
  });
  it("recognises the new collaborative and everyday openings", async () => {
    const f = fixture(op);
    let count = 0;
    for (const opening of [
      "Can we",
      "Could we",
      "Shall we",
      "Let's go ahead and",
      "Go ahead and",
      "Please go ahead and",
      "I'd like to",
      "I want to",
      "I need to",
    ])
      for (const courtesy of ["", " please?"]) {
        const text = opening + " " + requestFor(op, "PROJ-2026-0007");
        f.c.userTexts = [text + courtesy];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: true,
          ciProjectLifecyclePlan: { operation: op, projectId: f.projectId },
        });
        expect(ciProjectLifecycleIntent(f.c.userTexts[0]!)).toBe(op);
        expect(
          await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!),
        ).toBe(op);
        count++;
      }
    console.info("Step 35 review openings", op, count, "passed");
    expect(f.write).not.toHaveBeenCalled();
  });
  it("retargets a pending lifecycle request, never falls back after a correction", async () => {
    const f = fixture(op);
    const corrected = {
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Other project",
    };
    const ambiguous = {
      ...corrected,
      id: randomUUID(),
      project_number: "PROJ-2026-0009",
      title: "Ambiguous project",
    };
    const wrong = {
      ...corrected,
      id: randomUUID(),
      project_number: "PROJ-2026-0010",
      title: "Cancelled project",
      status: "cancelled",
    };
    for (const row of [
      corrected,
      ambiguous,
      { ...ambiguous, id: randomUUID(), project_number: "PROJ-2026-0011" },
      wrong,
    ]) {
      f.tables.ci_projects!.push(row);
      f.tables.ci_project_team_assignments!.push({
        ...f.owner,
        id: randomUUID(),
        project_id: row.id,
      });
    }
    let count = 0;
    for (const prefix of [
      "Change it to",
      "Change to",
      "No, change it to",
      "Actually change it to",
    ])
      for (const [target, number, valid] of [
        [corrected.project_number, corrected.project_number, true],
        [corrected.title, corrected.project_number, true],
        ["PROJ-2026-9999", "PROJ-2026-9999", false],
        [ambiguous.title, ambiguous.title, false],
        [wrong.project_number, wrong.project_number, false],
      ] as const)
        for (const model of [null, number, f.row.project_number])
          for (const courtesy of ["", ", thanks"]) {
            const correction = prefix + " " + target + courtesy;
            f.c.userTexts = [requestFor(op, f.row.project_number), correction];
            f.c.proposal = proposal(op, { target: model });
            expect(ciProjectLifecycleCorrection(correction), correction).toBe(
              true,
            );
            const result = await prepareWorkspaceCiProjectLifecycle(f.c);
            const expected = valid && model !== f.row.project_number;
            expect(result.ok, correction + " / " + model).toBe(expected);
            if (result.ok)
              expect(result.ciProjectLifecyclePlan.projectId).toBe(
                corrected.id,
              );
            count++;
          }
    for (const text of [
      "Change it to PROJ-2026-0008",
      "Edit the charter of PROJ-2026-0007",
      "Update PROJ-2026-0007",
    ]) {
      f.c.userTexts = [text];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
      count++;
    }
    console.info("Step 35 review corrections", op, count, "passed");
    expect(f.write).not.toHaveBeenCalled();
  });
  it("honours additional lifecycle-specific withdrawals", async () => {
    const f = fixture(op);
    let count = 0;
    for (const phrase of [
      "Cancel the request",
      "Cancel this request",
      "Hold off",
      "Not now",
    ])
      for (const suffix of ["", ", thanks", " please."])
        for (const mode of ["next", "card", "same"]) {
          const base = requestFor(op, f.row.project_number);
          const msg = phrase + suffix;
          f.c.userTexts =
            mode === "same"
              ? [base + ". " + msg]
              : [
                  base,
                  mode === "card" ? "My answers: 1) Confirm? → " + msg : msg,
                ];
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            f.c.userTexts.join(" / "),
          ).toEqual({ ok: false, message: "OK, I won't make that change." });
          count++;
        }
    console.info("Step 35 review withdrawals", op, count, "passed");
    expect(f.write).not.toHaveBeenCalled();
  });
});
it("asks for and accepts a project after an unnamed return request", async () => {
  const f = fixture("return_to_draft", { target: null });
  let count = 0;
  for (const text of [
    "Return to draft",
    "Please return to draft",
    "Return to draft.",
    "Can we return to draft?",
  ]) {
    f.c.userTexts = [text];
    expect(ciProjectLifecycleIntent(text)).toBe("return_to_draft");
    expect(await ciProjectLifecycleRoutingIntent(f.c, text)).toBe(
      "return_to_draft",
    );
    const result = await prepareWorkspaceCiProjectLifecycle(f.c);
    expect(result).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            field_key: "project_reference",
            options: expect.arrayContaining([
              expect.objectContaining({
                label: expect.stringContaining("Guard retrofit"),
              }),
            ]),
          },
        ],
      },
    });
    for (const answer of [
      "PROJ-2026-0007",
      "My answers: 1) Which CI Project? → PROJ-2026-0007",
    ]) {
      f.c.userTexts = [text, answer];
      expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: {
          projectId: f.projectId,
          operation: "return_to_draft",
        },
      });
      count++;
    }
  }
  console.info("Step 35 review unnamed return", count, "passed");
  expect(f.write).not.toHaveBeenCalled();
});

const newOps = ["hold", "resume", "complete", "cancel"] as const;
const summary = "Scrap reduced by 20%.";
const newRequest = (op: (typeof newOps)[number], target: string) =>
  op === "complete" ? "Complete " + target + ": " + summary : op + " " + target;
describe.each(newOps)("Step 36 %s", (op) => {
  it("generated names, exact references and everyday wording", async () => {
    const f = fixture(op, { target: null });
    const forms = {
      hold: ["Hold X", "Put X on hold", "Place X on hold", "Hold: X"],
      resume: ["Resume X", "Take X off hold"],
      complete: ["Complete X", "Finish X", "Close X"],
      cancel: ["Cancel X", "Cancel the project X"],
    }[op];
    const separators = [
      " ",
      ", ",
      ". ",
      " . ",
      "... ",
      "… ",
      " - ",
      "? ",
      "! ",
      "\n",
    ];
    let rows = 0;
    for (const form of forms)
      for (const name of [f.row.project_number, f.row.title]) {
        const req = form.replace("X", name);
        const endings = [
          ...LIFECYCLE_REQUEST_OPENINGS.map(
            (v, i) => v + separators[i % separators.length] + req,
          ),
          ...LIFECYCLE_REQUEST_ENDINGS.map(
            (v, i) => req + separators[i % separators.length] + v,
          ),
          ...[".", " .", "...", "…", "!", "?"].map((v) => req + v),
        ];
        for (const text of endings) {
          f.c.userTexts = [text + (op === "complete" ? ": " + summary : "")];
          // Completion uses a separate summary separator; punctuation in the name
          // slot is evaluated only after the full literal slot.
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            f.c.userTexts[0],
          ).toMatchObject({
            ok: true,
            ciProjectLifecyclePlan: { operation: op, projectId: f.projectId },
          });
          expect(
            await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!),
          ).toBe(op);
          rows++;
        }
      }
    for (const name of [f.row.project_number, f.row.title]) {
      for (const suffix of [
        " Phase Two",
        " Team B",
        " Project X",
        " Member Drive",
        " Extended",
        " (night)",
        " + North",
        " and more",
        ". North",
        " | North",
        "/North",
      ]) {
        for (const texts of [
          [newRequest(op, name + suffix)],
          [newRequest(op, '"' + name + suffix + '"')],
          [
            newRequest(op, name),
            "My answers: 1) Which CI Project? → " + name + suffix,
          ],
        ]) {
          f.c.proposal = proposal(op, { target: name });
          f.c.userTexts = texts;
          expect(
            (await prepareWorkspaceCiProjectLifecycle(f.c)).ok,
            texts.join(" / "),
          ).toBe(false);
          rows++;
        }
      }
    }
    console.info("Step 36 name and wording", op, rows, "passed");
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("withdrawal and retargeting matrices", async () => {
    const f = fixture(op, { target: null });
    const second = {
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title: "Other project",
    };
    const duplicate = {
      ...second,
      id: randomUUID(),
      project_number: "PROJ-2026-0009",
      title: "Ambiguous",
    };
    const wrong = {
      ...second,
      id: randomUUID(),
      project_number: "PROJ-2026-0010",
      title: "Completed project",
      status: "completed",
    };
    f.tables.ci_projects!.push(
      second,
      duplicate,
      { ...duplicate, id: randomUUID(), project_number: "PROJ-2026-0011" },
      wrong,
    );
    let withdrawals = 0,
      corrections = 0;
    const base = newRequest(op, f.row.project_number);
    for (const phrase of [
      "Cancel that",
      "Actually cancel that",
      "Actually, leave it",
      "Cancel the request",
      "Cancel this request",
      "Hold off",
      "Not now",
      "Never mind",
      "Scratch that",
      "No, cancel",
      "Forget it",
      "Don't bother",
      "Stop",
      "Leave it",
      "No",
      "Cancel the request for PROJ-2026-0007",
    ]) {
      for (const ending of ["", ", thanks", " please."]) {
        for (const mode of ["same", "next", "card"]) {
          // An inline completion summary is user content, not a cancellation.
          const request =
            op === "complete" && mode === "same"
              ? "Complete " + f.row.project_number
              : base;
          const cancel = phrase + ending;
          f.c.userTexts =
            mode === "same"
              ? [request + ". " + cancel]
              : [
                  base,
                  mode === "card"
                    ? "My answers: 1) Confirm? → " + cancel
                    : cancel,
                ];
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            f.c.userTexts.join(" / "),
          ).toEqual({ ok: false, message: "OK, I won't make that change." });
          withdrawals++;
        }
      }
    }
    for (const prefix of [
      "Actually use",
      "No, use",
      "Actually",
      "Make it",
      "Change it to",
      "Change to",
      "No, change it to",
      "Actually change it to",
      "Switch to",
      "I meant",
    ]) {
      for (const [target, valid] of [
        [second.project_number, true],
        [second.title, true],
        ["PROJ-2026-9999", false],
        ["Ambiguous", false],
        [wrong.project_number, false],
      ] as const) {
        for (const model of [null, target, f.row.project_number])
          for (const ending of ["", ", thanks"])
            for (const card of [false, true]) {
              const correction = prefix + " " + target + ending;
              f.c.userTexts = [
                base,
                card
                  ? "My answers: 1) Which CI Project? → " + correction
                  : correction,
              ];
              f.c.proposal = proposal(op, { target: model });
              const r = await prepareWorkspaceCiProjectLifecycle(f.c);
              expect(r.ok, correction + " / " + model).toBe(
                valid && model !== f.row.project_number,
              );
              if (r.ok)
                expect(r.ciProjectLifecyclePlan.projectId).toBe(second.id);
              corrections++;
            }
      }
    }
    console.info("Step 36 withdrawals", op, withdrawals, "passed");
    console.info("Step 36 corrections", op, corrections, "passed");
    expect(f.write).not.toHaveBeenCalled();
  }, 60000);
  it("status, approval, read-only recovery, receipt and stale gates", async () => {
    const allowed = {
      hold: ["active"],
      resume: ["on_hold"],
      complete: ["active", "on_hold"],
      cancel: ["draft", "submitted", "approved", "active", "on_hold"],
    }[op];
    for (const status of [
      "draft",
      "submitted",
      "approved",
      "active",
      "on_hold",
      "completed",
      "cancelled",
    ]) {
      const f = fixture(op);
      f.row.status = status;
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, status).toBe(
        allowed.includes(status),
      );
      expect(f.write).not.toHaveBeenCalled();
    }
    for (const lost of [false, true]) {
      const f = fixture(op),
        plan = await prepare(f),
        token = randomUUID();
      f.mode.lost = lost;
      const args = {
        target_project_id: f.projectId,
        ...(op === "complete"
          ? {
              target_outcome_summary: summary,
              target_lessons_learned: null,
              target_sustainment_summary: null,
            }
          : {}),
      };
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
      ).toMatchObject({ ok: true, id: f.projectId });
      expect(f.write).toHaveBeenCalledExactlyOnceWith(rpcFor[op], args);
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(
        await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId),
      ).toMatchObject({ ok: true });
      scoped.mockResolvedValue(false);
      orgScoped.mockResolvedValue(false);
      expect(
        (await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId)).ok,
      ).toBe(false);
      scoped.mockResolvedValue(true);
      orgScoped.mockResolvedValue(true);
      expect(f.write).toHaveBeenCalledTimes(1);
    }
    const f = fixture(op),
      plan = await prepare(f);
    f.row.updated_at = new Date().toISOString();
    expect(
      (await applyWorkspaceCiProjectLifecycle(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
});
it("preserves completion wording, asks missing summary and refuses reasons", async () => {
  const f = fixture("complete");
  let rows = 0;
  for (const separator of [": ", " with outcome ", ", outcome: "])
    for (const text of [
      "Scrap down please",
      "Scrap down, thanks",
      "Scrap down.",
      "Scrap down. Cancel that",
      "Check PROJ-2026-0099.",
      '"Cancel that"',
    ]) {
      f.c.userTexts = ["Complete " + f.row.project_number + separator + text];
      const result = await prepareWorkspaceCiProjectLifecycle(f.c);
      expect(result, f.c.userTexts[0]).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: {
          completion: {
            outcome_summary: text,
            lessons_learned: null,
            sustainment_summary: null,
          },
        },
      });
      rows++;
    }
  f.c.userTexts = ["Complete " + f.row.project_number];
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
    ok: false,
    questionCard: { questions: [{ field_key: "project_outcome_summary" }] },
  });
  for (const text of [
    "Scrap down please.",
    "My answers: 1) What outcome summary should I record? → Scrap down please.",
  ]) {
    f.c.userTexts = ["Complete " + f.row.project_number, text];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: {
        completion: { outcome_summary: "Scrap down please." },
      },
    });
    rows++;
  }
  f.c.userTexts = [
    "Complete " +
      f.row.project_number +
      ": Scrap reduced, lessons learned: Use checks please, sustainment: Monthly review.",
    "Change the outcome to Improved quality, thanks.",
  ];
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
    ok: true,
    ciProjectLifecyclePlan: {
      completion: {
        outcome_summary: "Improved quality, thanks.",
        lessons_learned: "Use checks please",
        sustainment_summary: "Monthly review.",
      },
    },
  });
  for (const text of ["", "x".repeat(8001)]) {
    f.c.userTexts = ["Complete " + f.row.project_number + ": " + text];
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    rows++;
  }
  for (const op of ["hold", "cancel"] as const) {
    const g = fixture(op);
    g.c.userTexts = [
      newRequest(op, g.row.project_number) + " because the line is down",
    ];
    expect(await prepareWorkspaceCiProjectLifecycle(g.c)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Reasons"),
    });
    expect(g.write).not.toHaveBeenCalled();
    rows++;
  }
  console.info("Step 36 completion text and reasons", rows, "passed");
  expect(f.write).not.toHaveBeenCalled();
});

it.each(newOps)(
  "Step 36 %s repeats entitlement and scoped permission checks",
  async (op) => {
    let rows = 0;
    for (const failure of [
      "permission",
      "creator",
      "other unit",
      "all sites",
      "site switch",
      "other organisation",
      "expired",
      "read-only",
      "unsubscribed",
      "missing entitlement",
    ]) {
      const f = fixture(op);
      const plan = await prepare(f);
      const token = randomUUID();
      f.mode.lost = true;
      expect(
        await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
      ).toMatchObject({ ok: true });
      // Replays on completed / cancelled rows still recheck access before state.
      if (failure === "permission") permission.mockResolvedValue(false);
      if (failure === "creator") {
        f.row.created_by_membership_id = f.c.membershipId;
        scoped.mockResolvedValue(false);
        orgScoped.mockResolvedValue(false);
      }
      if (failure === "other unit") {
        scoped.mockResolvedValue(false);
        orgScoped.mockResolvedValue(false);
      }
      if (failure === "all sites")
        f.c.site = {
          ...f.c.site,
          mode: "all",
          activeSiteId: null,
        } as ActiveSiteContext;
      if (failure === "site switch") f.c.site.activeSiteId = randomUUID();
      if (failure === "other organisation")
        f.row.organisation_id = randomUUID();
      if (failure === "expired")
        trial.mockResolvedValue({
          active: true,
          readOnly: false,
          status: "provisioned",
          expiresAt: "2020-01-01",
        });
      if (failure === "read-only")
        trial.mockResolvedValue({
          active: true,
          readOnly: true,
          status: "provisioned",
          expiresAt: "2099-01-01",
        });
      if (failure === "unsubscribed") {
        trial.mockResolvedValue({ active: false });
        f.billing.billing_state = "inactive";
      }
      if (failure === "missing entitlement")
        entitlement.mockResolvedValue({ ok: false, error: "Module missing" });
      expect(
        (await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId)).ok,
        failure,
      ).toBe(false);
      expect(
        (await applyWorkspaceCiProjectLifecycle(f.c, plan, token)).ok,
        failure,
      ).toBe(false);
      expect(
        (await applyWorkspaceCiProjectLifecycle(f.c, plan, randomUUID())).ok,
        failure,
      ).toBe(false);
      f.row.status = statusFor[op];
      expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok, failure).toBe(
        false,
      );
      expect(f.write).toHaveBeenCalledTimes(1);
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
      rows++;
    }
    console.info("Step 36 access gates", op, rows, "passed");
  },
);
it("Step 36 keeps other module verbs and informational reads out of lifecycle routing", async () => {
  const f = fixture("complete");
  const messages = [
    "Complete the Define phase of PROJ-2026-0007",
    "Complete the project phase Define",
    "Complete the action",
    "Cancel the hypothesis test",
    "Complete the problem solving case",
    "Close the case",
    "Complete the 5S audit",
    "Complete the Gemba walk",
    "Complete the formal maturity assessment",
    "Approve the Benefit forecast",
    "Approve the suggestion",
    "Create the CI Project",
    "Is PROJ-2026-0007 completed?",
    "What happens when a project is cancelled?",
  ];
  for (const message of messages) {
    expect(ciProjectLifecycleIntent(message), message).toBeNull();
    expect(
      await ciProjectLifecycleRoutingIntent(f.c, message),
      message,
    ).toBeNull();
  }
  console.info("Step 36 routing", messages.length, "passed");
});

it.each(newOps)(
  "Step 36 %s preserves exact literal titles, case and whitespace",
  async (op) => {
    let count = 0;
    const f = fixture(op, { target: null });
    for (const title of [
      "Operator’s guard retrofit",
      "Can we retrofit guards",
      "Guard retrofit please",
      "Guard retrofit.",
      "Guard retrofit…",
      "Guard retrofit, cancel that",
    ]) {
      const other = {
        ...f.row,
        id: randomUUID(),
        project_number: "PROJ-2026-0012",
        title,
      };
      f.tables.ci_projects!.push(other);
      for (const name of [
        title,
        title.toUpperCase(),
        '"' + title + '"',
        title.replace(/ /g, "   ").replace("’", "'"),
      ]) {
        // A cancellation in a name must be quoted to distinguish it from a later withdrawal.
        if (title.includes("cancel that") && !name.startsWith('"')) continue;
        f.c.userTexts = [newRequest(op, name)];
        f.c.proposal = proposal(op, { target: other.project_number });
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          name,
        ).toMatchObject({
          ok: true,
          ciProjectLifecyclePlan: { projectId: other.id },
        });
        count++;
      }
      f.tables.ci_projects!.pop();
    }
    console.info("Step 36 exact literal controls", op, count, "passed");
    expect(f.write).not.toHaveBeenCalled();
  },
);
it("Step 36 completion card and long summary preserve text and fail closed on ambiguous recovery", async () => {
  const f = fixture("complete");
  const value = "a".repeat(7999) + ".";
  const initial = "Complete " + f.row.project_number;
  const card =
    "My answers: 1) What outcome summary should I record for " +
    f.row.project_number +
    "? → ";
  for (const text of [
    value,
    "Scrap reduced. Cancel that",
    "Scrap reduced; 2) Lessons kept",
    "Reference PROJ-2026-0099. Thanks.",
  ]) {
    f.c.userTexts = [initial, card + text];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: { completion: { outcome_summary: text } },
    });
  }
  f.c.userTexts = [initial, card + "Cancel that, thanks"];
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toEqual({
    ok: false,
    message: "OK, I won't make that change.",
  });
  f.c.userTexts = [initial, card + value + "x"];
  expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
  f.c.userTexts = [initial + ": " + value];
  const plan = await prepare(f);
  expect(plan.completion?.outcome_summary).toBe(value);
  f.mode.lost = true;
  const token = randomUUID();
  expect(
    await applyWorkspaceCiProjectLifecycle(f.c, plan, token),
  ).toMatchObject({ ok: true });
  const saved = f.tables.ci_project_completion_snapshots![0]!;
  saved.outcome_summary = "different";
  expect((await applyWorkspaceCiProjectLifecycle(f.c, plan, token)).ok).toBe(
    false,
  );
  expect(
    (await validateCiProjectLifecycleReceipt(f.c, plan, f.projectId)).ok,
  ).toBe(false);
  saved.outcome_summary = value;
  f.tables.ci_project_completion_snapshots!.push({
    ...saved,
    id: randomUUID(),
  });
  expect((await applyWorkspaceCiProjectLifecycle(f.c, plan, token)).ok).toBe(
    false,
  );
  expect(f.write).toHaveBeenCalledTimes(1);
});

it("keeps the old message limit outside the completion text flow", () => {
  expect(workspaceTextLimit("Ordinary question")).toBe(2000);
  expect(
    workspaceTextLimit("Complete PROJ-2026-0007: " + "x".repeat(8000)),
  ).toBeGreaterThan(8000);
  expect(
    workspaceTextLimit(
      "My answers: 1) What outcome summary should I record for PROJ-2026-0007? → " +
        "x".repeat(8000),
    ),
  ).toBeGreaterThan(8000);
});

it("Step 36 strict wire payloads leave old shapes intact and require grounded summaries", async () => {
  for (const op of newOps) {
    expect(parseWorkspaceRecordProposal(raw(op))).toMatchObject({
      type: "project." + op,
    });
    expect(
      parseWorkspaceRecordProposal(raw(op, { action: "approve" })),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(raw(op, { unexpected: "x" })),
    ).toBeUndefined();
    if (op !== "complete")
      expect(
        parseWorkspaceRecordProposal(raw(op, { outcome_summary: "invented" })),
      ).toBeUndefined();
  }
  expect(
    parseWorkspaceRecordProposal(
      raw("complete", { outcome_summary: "x".repeat(8001) }),
    ),
  ).toBeUndefined();
  const f = fixture("complete", { outcome_summary: "invented" });
  f.c.userTexts = ["Complete PROJ-2026-0007"];
  expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
    ok: false,
    questionCard: { questions: [{ field_key: "project_outcome_summary" }] },
  });
  const h = fixture("hold");
  h.c.userTexts = ["Hold Guard retrofit because the line is down"];
  expect(await ciProjectLifecycleRoutingIntent(h.c, h.c.userTexts[0]!)).toBe(
    "hold",
  );
  expect(await prepareWorkspaceCiProjectLifecycle(h.c)).toMatchObject({
    ok: false,
    message: expect.stringContaining("Reasons"),
  });
});

it("Step 37 edge matrix: semicolon punctuation and courtesy-title cancellations", async () => {
  let total = 0;
  for (const op of Object.keys(statusFor) as Op[]) {
    if (op === "complete") continue;
    const f = fixture(op);
    for (const target of [f.row.project_number, f.row.title]) {
      const phrases = [requestFor(op, target)];
      if (op === "hold") phrases.push("Put " + target + " on hold");
      if (op === "resume") phrases.push("Take " + target + " off hold");
      for (const phrase of phrases) {
        for (const ending of [";", "; ", "; thanks", "; thanks."]) {
          f.c.userTexts = [phrase + ending];
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            phrase + ending,
          ).toMatchObject({
            ok: true,
            ciProjectLifecyclePlan: { projectId: f.projectId },
          });
          expect(
            await ciProjectLifecycleRoutingIntent(f.c, phrase + ending),
          ).toBe(op);
          total++;
        }
      }
    }
  }
  for (const title of [
    "Thanks",
    "Please",
    "Now",
    "Cheers",
    "Okay",
    "Thank you",
  ]) {
    const f = fixture("cancel");
    f.row.title = title;
    f.c.userTexts = ["Cancel " + title];
    expect(await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!)).toBe(
      "cancel",
    );
    expect(await prepareWorkspaceCiProjectLifecycle(f.c), title).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: { projectId: f.projectId },
    });
    f.c.userTexts = ["Cancel " + title, "Cancel"];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: false,
      message: "OK, I won't make that change.",
    });
    expect(f.write).not.toHaveBeenCalled();
    total += 2;
  }
  console.info("Step 37 semicolon and courtesy-title matrix", total, "passed");
});
it("Step 37 edge matrix: exact outcome separators, questions, typed long replies and read continuations", async () => {
  let total = 0;
  for (const target of ["PROJ-2026-0007", "Guard retrofit"]) {
    const f = fixture("complete");
    for (const separator of [
      ": ",
      " with outcome ",
      " with outcome: ",
      " outcome: ",
      ", outcome: ",
      ". Outcome: ",
      " - ",
    ]) {
      for (const value of [
        "Scrap reduced by 20%.",
        "It's reduced, thanks?",
        "It’s reduced, please.",
      ]) {
        f.c.userTexts = ["Complete " + target + separator + value];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: true,
          ciProjectLifecyclePlan: { completion: { outcome_summary: value } },
        });
        total++;
      }
      f.c.userTexts = [
        "Can we complete " + target + separator + "Scrap reduced by 20%?",
      ];
      expect(
        await prepareWorkspaceCiProjectLifecycle(f.c),
        f.c.userTexts[0],
      ).toMatchObject({
        ok: true,
        ciProjectLifecyclePlan: {
          completion: { outcome_summary: "Scrap reduced by 20%" },
        },
      });
      total++;
    }
    f.c.userTexts = ["Complete " + target, "x".repeat(8000)];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: {
        completion: { outcome_summary: "x".repeat(8000) },
      },
    });
    f.c.userTexts = ["Complete " + target, "x".repeat(8001)];
    expect((await prepareWorkspaceCiProjectLifecycle(f.c)).ok).toBe(false);
    const h = fixture("hold");
    h.c.userTexts = ["Hold " + target, "Show me the project"];
    expect(await ciProjectLifecyclePendingReadTarget(h.c, h.c.userTexts)).toBe(
      h.row.project_number,
    );
    expect(await prepareWorkspaceCiProjectLifecycle(h.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: { projectId: h.projectId },
    });
    for (const op of ["hold", "cancel"] as const) {
      const r = fixture(op);
      for (const reason of [
        " because the line is down",
        ", it's a duplicate",
      ]) {
        r.c.userTexts = [requestFor(op, target) + reason];
        expect(await prepareWorkspaceCiProjectLifecycle(r.c)).toMatchObject({
          ok: false,
          message:
            "Reasons for holding or cancelling a project are not recorded from chat yet.",
        });
        total++;
      }
    }
    expect(h.write).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    total += 4;
  }
  const literal = fixture("complete");
  literal.row.title = "Guard retrofit - Phase Two";
  literal.c.userTexts = ["Complete " + literal.row.title];
  const result = await prepareWorkspaceCiProjectLifecycle(literal.c);
  expect(result.ok).toBe(false);
  expect(result).toMatchObject({
    questionCard: { questions: [{ field_key: "project_outcome_summary" }] },
  });
  for (const title of ["Guard retrofit: North", "Guard retrofit - Phase Two"]) {
    const longer = fixture("complete");
    const project = {
      ...longer.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0008",
      title,
    };
    longer.tables.ci_projects!.push(project);
    longer.c.proposal = proposal("complete", {
      target: project.project_number,
    });
    longer.c.userTexts = ["Complete " + title];
    expect(await prepareWorkspaceCiProjectLifecycle(longer.c)).toMatchObject({
      questionCard: { questions: [{ field_key: "project_outcome_summary" }] },
    });
    longer.c.userTexts = ["Complete " + title + ": Scrap: reduced."];
    expect(await prepareWorkspaceCiProjectLifecycle(longer.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: {
        projectId: project.id,
        completion: { outcome_summary: "Scrap: reduced." },
      },
    });
    longer.c.proposal = proposal("complete");
    expect((await prepareWorkspaceCiProjectLifecycle(longer.c)).ok).toBe(false);
    total += 3;
  }
  expect(workspaceTextLimit("x".repeat(8000), true)).toBeGreaterThanOrEqual(
    8000,
  );
  expect(workspaceTextLimit("x".repeat(8000))).toBe(2000);
  console.info("Step 37 summary/reason/read matrix", total + 3, "passed");
});

it("Step 37 review: completion dash preserves literal names and asks for ambiguous outcomes", async () => {
  let total = 0;
  for (const form of [
    "Complete X",
    "Finish X",
    "Close X",
    "Can we complete X",
  ]) {
    const f = fixture("complete");
    for (const target of [f.row.project_number, f.row.title]) {
      const request = form.replace("X", target);
      for (const summary of [
        "Scrap reduced",
        "Scrap reduced.",
        "scrap down 20%",
        "20% less scrap",
        "zero defects",
      ]) {
        const ending = form.startsWith("Can we") ? "?" : "";
        f.c.userTexts = [request + " - " + summary + ending];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: true,
          ciProjectLifecyclePlan: {
            projectId: f.projectId,
            completion: { outcome_summary: summary },
          },
        });
        total++;
      }
      for (const courtesy of LIFECYCLE_REQUEST_ENDINGS) {
        for (const punctuation of ["", ".", "?"]) {
          f.c.userTexts = [request + " - " + courtesy + punctuation];
          expect(
            await prepareWorkspaceCiProjectLifecycle(f.c),
            f.c.userTexts[0],
          ).toMatchObject({
            ok: false,
            questionCard: {
              questions: [{ field_key: "project_outcome_summary" }],
            },
          });
          total++;
        }
      }
    }
    for (const suffix of [
      "Phase Two",
      "Phase two",
      "Line 2",
      "North",
      "(night)",
      "+ North",
    ]) {
      for (const summary of [
        "",
        ": Scrap reduced",
        " - Scrap reduced",
        " with outcome: Scrap reduced",
      ]) {
        f.c.userTexts = [
          form.replace("X", f.row.title + " - " + suffix) + summary,
        ];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: false,
          questionCard: { questions: [{ field_key: "project_reference" }] },
        });
        total++;
      }
    }
    for (const suffix of [
      ": Scrap reduced",
      " - Scrap reduced",
      " with outcome: Scrap reduced",
    ]) {
      f.c.userTexts = [
        form.replace("X", f.row.title + " - Packing Improved") + suffix,
      ];
      expect(
        await prepareWorkspaceCiProjectLifecycle(f.c),
        f.c.userTexts[0],
      ).toMatchObject({
        ok: false,
        questionCard: { questions: [{ field_key: "project_reference" }] },
      });
      total++;
    }
    f.row.title = "Guard - Line 2";
    for (const summary of ["", ": Scrap reduced", " - Scrap reduced"]) {
      for (const punctuation of ["", ".", "?"]) {
        f.c.userTexts = [
          form.replace("X", f.row.title) + summary + punctuation,
        ];
        const result = await prepareWorkspaceCiProjectLifecycle(f.c);
        if (summary) {
          expect(result, f.c.userTexts[0]).toMatchObject({
            ok: true,
            ciProjectLifecyclePlan: { projectId: f.projectId },
          });
        } else {
          expect(result, f.c.userTexts[0]).toMatchObject({
            ok: false,
            questionCard: {
              questions: [{ field_key: "project_outcome_summary" }],
            },
          });
        }
        expect(
          await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!),
          f.c.userTexts[0],
        ).toBe("complete");
        total++;
      }
    }
    expect(f.write).not.toHaveBeenCalled();
  }
  console.info("Step 37 review dash matrix", total, "passed");
}, 60000);

it("Step 37 review: Benefit realisation does not route to CI Project; semicolon reasons are refused", async () => {
  let total = 0;
  const f = fixture("start");
  for (const target of [f.row.project_number, f.row.title]) {
    for (const opening of ["", "Can we ", "Could you "]) {
      for (const ending of ["", ".", "?", " please"]) {
        for (const wording of [
          "start realisation for ",
          "start realization for ",
          "start the realisation for ",
          "start realising ",
        ]) {
          const text = opening + wording + target + ending;
          expect(ciProjectLifecycleIntent(text), text).toBeNull();
          expect(
            await ciProjectLifecycleRoutingIntent(f.c, text),
            text,
          ).toBeNull();
          total++;
        }
      }
    }
  }
  for (const op of ["hold", "cancel"] as const) {
    const r = fixture(op);
    for (const target of [r.row.project_number, r.row.title]) {
      for (const opening of ["", "Can you ", "Please "]) {
        for (const reason of [
          "; it's a duplicate",
          "; it is a duplicate",
          "; because the line is down",
        ]) {
          r.c.userTexts = [opening + requestFor(op, target) + reason];
          expect(
            await prepareWorkspaceCiProjectLifecycle(r.c),
            r.c.userTexts[0],
          ).toMatchObject({
            ok: false,
            message:
              "Reasons for holding or cancelling a project are not recorded from chat yet.",
          });
          total++;
        }
      }
    }
    expect(r.write).not.toHaveBeenCalled();
  }
  console.info(
    "Step 37 review project routing/reasons matrix",
    total,
    "passed",
  );
}, 60000);

it("Step 38 leftovers: numbered short dash outcomes and empty dash questions", async () => {
  let total = 0;
  for (const form of [
    "Complete X",
    "Finish X",
    "Close X",
    "Can we complete X",
  ]) {
    const f = fixture("complete");
    for (const summary of ["Less scrap", "Done", "All good"]) {
      for (const punctuation of ["", ".", "?"]) {
        f.c.userTexts = [
          form.replace("X", f.row.project_number) +
            " - " +
            summary +
            punctuation,
        ];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: true,
          ciProjectLifecyclePlan: {
            projectId: f.projectId,
            completion: {
              outcome_summary:
                summary +
                (form.startsWith("Can we") && punctuation === "?"
                  ? ""
                  : punctuation),
            },
          },
        });
        expect(
          await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!),
        ).toBe("complete");
        total++;
      }
    }
    for (const target of [f.row.project_number, f.row.title]) {
      for (const punctuation of ["", ".", "?"]) {
        f.c.userTexts = [form.replace("X", target) + " -" + punctuation];
        expect(
          await prepareWorkspaceCiProjectLifecycle(f.c),
          f.c.userTexts[0],
        ).toMatchObject({
          ok: false,
          questionCard: {
            questions: [{ field_key: "project_outcome_summary" }],
          },
        });
        expect(
          await ciProjectLifecycleRoutingIntent(f.c, f.c.userTexts[0]!),
        ).toBe("complete");
        total++;
      }
    }
    for (const summary of ["Less scrap", "Done", "All good", "Phase Two"]) {
      f.c.userTexts = [form.replace("X", f.row.title) + " - " + summary];
      expect(
        await prepareWorkspaceCiProjectLifecycle(f.c),
        f.c.userTexts[0],
      ).toMatchObject({
        ok: false,
        questionCard: { questions: [{ field_key: "project_reference" }] },
      });
      total++;
    }
    const literal = {
      ...f.row,
      id: randomUUID(),
      project_number: "PROJ-2026-0019",
      title: f.row.project_number + " - Done",
    };
    f.tables.ci_projects!.push(literal);
    f.c.userTexts = [form.replace("X", literal.title)];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "project_reference" }] },
    });
    total++;
    f.c.proposal = proposal("complete", { target: literal.project_number });
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "project_outcome_summary" }] },
    });
    total++;
    f.c.userTexts = [form.replace("X", literal.title) + ": Scrap reduced"];
    expect(await prepareWorkspaceCiProjectLifecycle(f.c)).toMatchObject({
      ok: true,
      ciProjectLifecyclePlan: { projectId: literal.id },
    });
    total++;
    expect(f.write).not.toHaveBeenCalled();
  }
  console.info("Step 38 project dash leftovers matrix", total, "passed");
}, 60000);
