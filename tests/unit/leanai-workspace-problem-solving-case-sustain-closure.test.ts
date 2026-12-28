import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  parseWorkspaceQuestionCard,
  type WorkspaceCaseSustainClosureProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceCaseSustainClosure,
  applyWorkspaceCaseSustainClosure,
} from "@/app/(platform)/platform/leanai/assistant/case-sustain-closure-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { scoped, permission, entitlement, scope, trial, actionContext } =
  vi.hoisted(() => ({
    scoped: vi.fn(),
    permission: vi.fn(),
    entitlement: vi.fn(),
    scope: vi.fn(),
    trial: vi.fn(),
    actionContext: vi.fn(),
  }));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/actions/actions", () => ({
  loadActionCreateContext: actionContext,
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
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

type DataRow = Record<string, unknown>;
const ops = [
  "update_problem_solving_problem_statement",
  "update_problem_solving_target_condition",
  "upsert_problem_solving_sustain_plan",
  "create_problem_solving_lessons_learned",
  "close_problem_solving_case",
] as const;
type Op = (typeof ops)[number];
const [problemOp, targetOp, sustainOp, lessonsOp, closeOp] = ops;
const keys = {
  [problemOp]: "problem_statement_update",
  [targetOp]: "target_condition_update",
  [sustainOp]: "sustain_plan_upsert",
  [lessonsOp]: "lessons_learned_create",
  [closeOp]: "case_close",
} as const;
const newProblem = "Filler intermittently leaks on Line 2";
const newTarget = "Zero leaks during three production shifts";
const standardised = "Weekly seal inspection";
const monitoring = "Record defects daily";
const reviewDate = "2030-01-15";
const happened = "The seal failed during start-up";
const learnt = "Inspect seals before start-up";
const reason = "All validation checks passed";
const ownerName = "Jane Smith";
const intents = {
  [problemOp]: "Update the problem statement on PS-0007",
  [targetOp]: "Update the target condition on PS-0007",
  [sustainOp]: "Save the sustain plan on PS-0007",
  [lessonsOp]: "Record lessons learned on PS-0007",
  [closeOp]: "Close PS-0007 as resolved with a verified cause",
};
function rawProposal(op: Op, patch: DataRow = {}) {
  const body =
    op === problemOp
      ? { problem_statement: newProblem, edit_mode: "set", find_text: null }
      : op === targetOp
        ? { target_condition: newTarget, edit_mode: "set", find_text: null }
        : op === sustainOp
          ? {
              standardised,
              owner: ownerName,
              monitoring,
              review_date: reviewDate,
            }
          : op === lessonsOp
            ? {
                what_happened: happened,
                what_learned: learnt,
                standardise: null,
                apply_elsewhere: null,
                notes: null,
              }
            : { closure_outcome: "resolved_verified_cause", rationale: reason };
  return {
    type: "problem_solving." + op,
    ...Object.fromEntries(
      [
        "suggestion",
        "action",
        "unit",
        "setup",
        "problem_solving_case",
        "project",
        "schedule",
        "suggestion_review",
        "recognition",
        "suggestion_implementation",
        "suggestion_project",
        "suggestion_action",
        "project_benefit",
        "project_action",
        "standalone_benefit",
        "containment",
        "current_condition_item",
        "hypothesis",
        "countermeasure",
        "case_activation",
        "stage_move",
        "problem_solving_action",
        "hypothesis_test_create",
        "hypothesis_test_complete",
        "hypothesis_test_cancel",
        "cause_verify",
        "cause_reject",
        "current_condition_verify",
        "countermeasure_select",
        "countermeasure_reject",
        "countermeasure_cause_links",
        ...Object.values(keys),
      ].map((k) => [k, null]),
    ),
    [keys[op]]: { target: "PS-0007", ...body, ...patch },
    why: "Prepare case change",
  };
}
function proposal(op: Op, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw Error("Fixture proposal failed parsing");
  return parsed as WorkspaceCaseSustainClosureProposal;
}
function fixture(op: Op, patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    caseId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const at = "2026-12-20T10:00:00Z";
  const row = {
    id: caseId,
    organisation_id: org,
    case_number: "PS-0007",
    title: "Filler",
    status: "active",
    site_unit_id: siteId,
    organisation_unit_id: unitId,
    owner_membership_id: member,
    facilitator_membership_id: other,
    method_version_id: randomUUID() as string | null,
    current_method_stage_id: randomUUID() as string | null,
    updated_at: at,
    problem_statement: "Seal leaks",
    target_condition: "No leak",
    sustain_plan_standardised: "Inspect seals" as string | null,
    sustain_plan_owner_membership_id: member as string | null,
    sustain_plan_monitoring: "Weekly inspection" as string | null,
    sustain_plan_review_date: reviewDate as string | null,
    closed_at: null,
    closed_by_membership_id: null,
    closure_outcome: null,
    closure_rationale: null,
    transferred_to_reference: null,
  };
  const related = {
    organisation_id: org,
    problem_solving_case_id: caseId,
    updated_at: at,
    id: randomUUID(),
  };
  const hypotheses: DataRow[] = [{ ...related, status: "verified" }];
  const measures: DataRow[] = [
    { ...related, id: randomUUID(), status: "selected" },
  ];
  const checks: DataRow[] = [
    {
      organisation_id: org,
      case_id: caseId,
      id: randomUUID(),
      criterion: "No leak",
      result: "pass",
      updated_at: at,
    },
  ];
  const containments: DataRow[] = [
    {
      ...related,
      id: randomUUID(),
      description: "Quarantine batch",
      status: "active",
    },
  ];
  const lessons: DataRow[] = [],
    history: DataRow[] = [],
    audit: DataRow[] = [];
  const cases: DataRow[] = [row];
  const tables: Record<string, DataRow[]> = {
    problem_solving_cases: cases,
    problem_solving_hypotheses: hypotheses,
    problem_solving_countermeasures: measures,
    problem_solving_effectiveness_checks: checks,
    problem_solving_containments: containments,
    problem_solving_lessons_learned: lessons,
    problem_solving_status_history: history,
  };
  const people = [
    { membership_id: member, display_name: "Actor", status: "active" },
    { membership_id: other, display_name: ownerName, status: "active" },
  ];
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  permission.mockResolvedValue(true);
  scoped.mockResolvedValue(true);
  actionContext.mockResolvedValue({
    assignablePeople: people.map((p) => ({ ...p, avatar_url: null })),
    labels: [],
    currentMembershipId: member,
    canAssign: true,
    canManageLabels: true,
  });
  const from = vi.fn((name: string) => {
    let rows = [...(tables[name] ?? [])];
    const result = (data: unknown) => ({
      data: structuredClone(data),
      error: faults.has(name) ? { message: "read failed" } : null,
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
  const mutate = vi.fn(
    async (
      name: string,
      args: DataRow,
    ): Promise<{ data: unknown; error: unknown }> => {
      const now = new Date(Date.now() + 1).toISOString();
      switch (name) {
        case problemOp:
        case targetOp: {
          const field =
            name === problemOp ? "problem_statement" : "target_condition";
          const value = args["target_" + field];
          Object.assign(row, { [field]: value, updated_at: now });
          audit.unshift({
            id: randomUUID(),
            event_action: "problem_solving." + field + "_updated",
            event_outcome: "succeeded",
            actor_membership_id: member,
            metadata: { case_id: caseId, excerpt: String(value).slice(0, 240) },
            created_at: now,
          });
          break;
        }
        case sustainOp:
          Object.assign(row, {
            sustain_plan_standardised: args.target_sustain_plan_standardised,
            sustain_plan_owner_membership_id:
              args.target_sustain_plan_owner_membership_id,
            sustain_plan_monitoring: args.target_sustain_plan_monitoring,
            sustain_plan_review_date: args.target_sustain_plan_review_date,
            updated_at: now,
          });
          break;
        case lessonsOp: {
          const id = randomUUID();
          lessons.push({
            id,
            organisation_id: org,
            case_id: caseId,
            what_happened: args.target_what_happened,
            what_learned: args.target_what_learned,
            standardise: args.target_standardise ?? null,
            apply_elsewhere: args.target_apply_elsewhere ?? null,
            notes: args.target_notes ?? null,
            created_by_membership_id: member,
            created_at: now,
            updated_at: now,
          });
          return { data: id, error: null };
        }
        case closeOp:
          Object.assign(row, {
            status: "closed",
            closure_outcome: args.target_closure_outcome,
            closure_rationale: args.target_closure_rationale ?? null,
            closed_at: now,
            closed_by_membership_id: member,
            updated_at: now,
          });
          history.push({
            id: randomUUID(),
            organisation_id: org,
            case_id: caseId,
            from_status: "active",
            to_status: "closed",
            changed_by_membership_id: member,
            changed_at: now,
            rationale:
              String(args.target_closure_outcome) +
              (args.target_closure_rationale
                ? ": " + args.target_closure_rationale
                : ""),
          });
          break;
        default:
          throw Error(name);
      }
      return { data: true, error: null };
    },
  );
  const billing: DataRow[] = [
    {
      organisation_id: org,
      organisation_status: "active",
      plan_code: "professional",
      billing_state: "active",
      provider_status: "active",
    },
  ];
  const rpc = vi.fn(async (name: string, args: DataRow) =>
    name === "get_current_organisation_billing"
      ? { data: billing, error: null }
      : name === "get_people_directory"
        ? {
            data: { people, total_count: people.length, page_size: 100 },
            error: faults.has(name) ? { message: "read failed" } : null,
          }
        : name === "get_problem_solving_case_audit_activity"
          ? {
              data: structuredClone(audit),
              error: faults.has(name) ? { message: "read failed" } : null,
            }
          : mutate(name, args),
  );
  const content =
    op === problemOp
      ? newProblem
      : op === targetOp
        ? newTarget
        : op === sustainOp
          ? [standardised, ownerName, monitoring, reviewDate].join("; ")
          : op === lessonsOp
            ? happened + "; " + learnt
            : reason;
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: org,
    membershipId: member,
    proposal: proposal(op, patch),
    userTexts: [intents[op] + ": " + content],
  };
  return {
    c,
    row,
    org,
    member,
    other,
    siteId,
    unitId,
    caseId,
    cases,
    hypotheses,
    measures,
    checks,
    containments,
    lessons,
    history,
    audit,
    people,
    mutate,
    rpc,
    faults,
    billing,
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceCaseSustainClosure(f.c);
  if (!r.ok) throw Error(r.message);
  return r.caseSustainClosurePlan;
}
beforeEach(() => {
  scoped.mockReset().mockResolvedValue(false);
  permission.mockReset().mockResolvedValue(false);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
  trial.mockReset().mockResolvedValue({ active: false });
  actionContext.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
describe("Step 30 case sustain and closure", () => {
  it.each(ops)("strict parses %s and rejects mixed or invalid fields", (op) => {
    expect(parseWorkspaceRecordProposal(rawProposal(op))?.type).toBe(
      "problem_solving." + op,
    );
    expect(
      parseWorkspaceRecordProposal(rawProposal(op, { target: randomUUID() })),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(rawProposal(op, { bad: "x" })),
    ).toBeUndefined();
    const mixed = Object.values(keys).find((k) => k !== keys[op])!;
    expect(
      parseWorkspaceRecordProposal({
        ...rawProposal(op),
        [mixed]: { target: null },
      }),
    ).toBeUndefined();
  });
  it.each([
    [problemOp, "problem_statement"],
    [targetOp, "target_condition"],
    [sustainOp, "monitoring"],
    [lessonsOp, "what_learned"],
    [closeOp, "rationale"],
  ] as const)("rejects overlength %s %s", (op, k) => {
    expect(
      parseWorkspaceRecordProposal(rawProposal(op, { [k]: "x".repeat(4001) })),
    ).toBeUndefined();
  });
  it("rejects impossible date, invalid edit or closure enum", () => {
    expect(
      parseWorkspaceRecordProposal(
        rawProposal(sustainOp, { review_date: "2026-02-30" }),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        rawProposal(problemOp, { edit_mode: "delete" }),
      ),
    ).toBeUndefined();
    expect(
      parseWorkspaceRecordProposal(
        rawProposal(closeOp, { closure_outcome: "cancelled" }),
      ),
    ).toBeUndefined();
  });
  it.each(ops)(
    "prepares without a write; rechecks stale case for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      expect(f.mutate).not.toHaveBeenCalled();
      f.row.updated_at = "changed";
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(ops)(
    "enforces terminal and draft status gates for %s",
    async (op) => {
      const f = fixture(op);
      for (const status of ["closed", "cancelled"]) {
        f.row.status = status;
        expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      }
      f.row.status = "draft";
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(
        op !== closeOp,
      );
    },
  );
  it.each(ops)(
    "requires scoped manage or owner plus UI permission for %s",
    async (op) => {
      const f = fixture(op);
      f.row.owner_membership_id = f.other;
      scoped.mockResolvedValue(false);
      permission.mockResolvedValue(true);
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      f.row.facilitator_membership_id = f.member;
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      scoped.mockImplementation(
        async (p, u) => p === "problem_solving.manage" && u === f.unitId,
      );
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
      permission.mockResolvedValue(false);
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      f.row.owner_membership_id = f.member;
      scoped.mockResolvedValue(false);
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(
        op === problemOp || op === targetOp,
      );
      permission.mockResolvedValue(true);
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
    },
  );
  it.each(ops)(
    "fails closed for entitlement, inactive subscription, site scope and cross-org %s",
    async (op) => {
      const f = fixture(op);
      entitlement.mockResolvedValue({ ok: false, message: "denied" });
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      entitlement.mockResolvedValue({ ok: true });
      f.billing.length = 0;
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2030-01-01T00:00:00Z",
      });
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
      trial.mockResolvedValue({
        active: true,
        readOnly: true,
        status: "expired",
        expiresAt: "2020-01-01T00:00:00Z",
      });
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2030-01-01T00:00:00Z",
      });
      scope.mockResolvedValue({ unitIds: [f.siteId] });
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId] });
      f.row.organisation_id = randomUUID();
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    },
  );
  it.each(ops)(
    "rejects negated, withdrawn and hypothetical requests for %s",
    async (op) => {
      const f = fixture(op),
        request = f.c.userTexts[0]!;
      for (const t of [
        "Don't " + request,
        "What if we " + request,
        "How do I " + request,
        "If checks pass, " + request,
      ]) {
        f.c.userTexts = [t];
        expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
      }
      f.c.userTexts = [request, "Never mind"];
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    },
  );
  it.each([
    [problemOp, "problem_statement", newProblem],
    [targetOp, "target_condition", newTarget],
  ] as const)(
    "supports set/append/replace and refuses no-op %s",
    async (op, field, value) => {
      const f = fixture(op, {
        [field]: value,
        edit_mode: "append",
        find_text: null,
      });
      f.c.userTexts = [
        "Please add to the " +
          field.replace("_", " ") +
          " on PS-0007: " +
          value,
      ];
      const before = f.row[field];
      const p = await prepare(f);
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(true);
      expect(f.row[field]).toContain(before);
      expect(f.row[field]).toContain(value);
      const g = fixture(op, {
        [field]: value,
        edit_mode: "replace",
        find_text: "leak",
      });
      g.c.userTexts = [
        "Could you please edit the " +
          field.replace("_", " ") +
          " on PS-0007, replace leak with " +
          value,
      ];
      const r = await prepare(g);
      expect((await applyWorkspaceCaseSustainClosure(g.c, r)).ok).toBe(true);
      expect(g.row[field]).toContain(value);
      expect(g.row[field]).not.toContain(before);
      const h = fixture(op, { [field]: value });
      h.row[field] = "  " + value + "  ";
      expect((await prepareWorkspaceCaseSustainClosure(h.c)).ok).toBe(false);
    },
  );
  it("preserves partial sustain change with exact four values", async () => {
    const f = fixture(sustainOp, {
      owner: null,
      review_date: null,
      monitoring: null,
    });
    f.c.userTexts = ["Revise the sustain plan on PS-0007: " + standardised];
    const p = await prepare(f);
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledExactlyOnceWith(sustainOp, {
      target_case_id: f.caseId,
      target_sustain_plan_standardised: standardised,
      target_sustain_plan_owner_membership_id: f.member,
      target_sustain_plan_monitoring: "Weekly inspection",
      target_sustain_plan_review_date: reviewDate,
    });
  });
  it("requires a valid new review date and an active unique owner", async () => {
    const f = fixture(sustainOp);
    f.people[1]!.status = "inactive";
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    f.people[1]!.status = "active";
    f.people.push({
      membership_id: randomUUID(),
      display_name: ownerName,
      status: "active",
    });
    actionContext.mockResolvedValue({
      assignablePeople: f.people,
      currentMembershipId: f.member,
    });
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    const g = fixture(sustainOp, { review_date: null });
    g.row.sustain_plan_review_date = "2020-01-01";
    expect((await prepareWorkspaceCaseSustainClosure(g.c)).ok).toBe(false);
  });
  it("refuses duplicate lesson and preserves optional null", async () => {
    const f = fixture(lessonsOp);
    const p = await prepare(f);
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(true);
    expect(f.lessons[0]).toMatchObject({
      what_happened: happened,
      what_learned: learnt,
      standardise: null,
      apply_elsewhere: null,
      notes: null,
    });
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
  });
  it("blocks resolved closure on each non-pass check, missing cause or method; permits transfer", async () => {
    const f = fixture(closeOp);
    for (const result of [null, "fail", "inconclusive"]) {
      f.checks[0]!.result = result;
      expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    }
    f.checks[0]!.result = "pass";
    f.hypotheses.length = 0;
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    const g = fixture(closeOp, {
      closure_outcome: "transferred",
      rationale: null,
    });
    g.c.userTexts = ["Mark PS-0007 as closed and transferred"];
    g.checks[0]!.result = "fail";
    const r = await prepareWorkspaceCaseSustainClosure(g.c);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).toContain(
      "Closing the case will not release these containments.",
    );
    g.row.method_version_id = null;
    expect((await prepareWorkspaceCaseSustainClosure(g.c)).ok).toBe(false);
  });
  it("requires rationale and effectiveness check for unresolved verified basis", async () => {
    const f = fixture(closeOp, {
      closure_outcome: "resolved_without_verified_cause",
      rationale: reason,
    });
    f.c.userTexts = [
      "Close PS-0007 as resolved without a verified cause, because " +
        reason +
        " and don't want to release containment yet",
    ];
    f.checks.length = 0;
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    f.measures.length = 0;
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
    f.c.proposal = proposal(closeOp, {
      closure_outcome: "resolved_without_verified_cause",
      rationale: null,
    });
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
  });
  it("asks grounded Question Cards for missing and invented fields", async () => {
    const requests = [
      [
        problemOp,
        { problem_statement: null },
        "problem_statement_update_value",
      ],
      [
        targetOp,
        { target_condition: "Invented value" },
        "target_condition_update_value",
      ],
      [lessonsOp, { what_happened: null }, "lessons_learned_what_happened"],
      [
        lessonsOp,
        { what_learned: "Invented lesson" },
        "lessons_learned_what_learned",
      ],
      [closeOp, { closure_outcome: null }, "case_close_outcome"],
    ] as const;
    for (const [op, patch, field] of requests) {
      const f = fixture(op, patch);
      const r = await prepareWorkspaceCaseSustainClosure(f.c);
      expect(r.ok).toBe(false);
      if (r.ok || !("questionCard" in r)) throw Error("Expected Question Card");
      expect(
        parseWorkspaceQuestionCard(r.questionCard)?.questions[0]?.field_key,
      ).toBe(field);
      expect(f.mutate).not.toHaveBeenCalled();
    }
    const f = fixture(problemOp, { problem_statement: "Invented value" });
    f.c.userTexts = [
      intents[problemOp],
      "My answers: 1) Invented value → Different user value",
    ];
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
  });
  it("asks which action to prepare when a request includes several actions", async () => {
    const f = fixture(lessonsOp);
    f.c.userTexts = [
      "Record lessons learned and close the case PS-0007: " +
        happened +
        "; " +
        learnt,
    ];
    const r = await prepareWorkspaceCaseSustainClosure(f.c);
    expect(r.ok).toBe(false);
    if (r.ok || !("questionCard" in r)) throw Error("Expected Question Card");
    expect(
      parseWorkspaceQuestionCard(r.questionCard)?.questions[0]?.field_key,
    ).toBe("case_sustain_closure_action");
  });
  it("blocks stale related closure records and all sites", async () => {
    const f = fixture(closeOp),
      p = await prepare(f);
    f.checks[0]!.result = "fail";
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
    f.c.site = {
      mode: "all",
      sites: f.c.site.sites,
      locked: false,
    } as ActiveSiteContext;
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
  });
  it("rejects a review date before London today even when still current in UTC", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-06-01T23:30:00Z"));
    const f = fixture(sustainOp, { review_date: "2027-06-01" });
    f.c.userTexts = [
      intents[sustainOp] +
        ": " +
        [standardised, ownerName, monitoring, "2027-06-01"].join("; "),
    ];
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
    f.c.proposal = proposal(sustainOp, { review_date: "2027-06-02" });
    f.c.userTexts = [
      intents[sustainOp] +
        ": " +
        [standardised, ownerName, monitoring, "2027-06-02"].join("; "),
    ];
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
  });
  it.each(ops)(
    "signs exact RPC and replays receipt only for same authorised approval: %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
      const binding = {
        proposal: f.c.proposal,
        organisationId: f.org,
        membershipId: f.member,
        siteMode: "site",
        siteUnitId: f.siteId,
        sessionId: randomUUID(),
        turnId: randomUUID(),
        proposalKey: randomUUID(),
      };
      const token = signWorkspaceApproval(binding, {
        caseSustainClosurePlan: p,
      })!;
      expect(token).toBeTruthy();
      const args = {
        input: { ...binding, approvalToken: token },
        supabase: f.c.supabase,
        site: f.c.site,
        organisationId: f.org,
        membershipId: f.member,
      };
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...args,
            input: { ...args.input, approvalToken: token + "tamper" },
          })
        ).ok,
      ).toBe(false);
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...args,
            input: {
              ...args.input,
              proposal: proposal(op === problemOp ? targetOp : problemOp),
            },
          })
        ).ok,
      ).toBe(false);
      expect(
        (
          await applyValidatedWorkspaceProposal({
            ...args,
            membershipId: f.other,
          })
        ).ok,
      ).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
      expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(true);
      expect(await applyValidatedWorkspaceProposal(args)).toMatchObject({
        ok: true,
        alreadyCreated: true,
      });
      const expected = {
        [problemOp]: {
          target_case_id: f.caseId,
          target_problem_statement: newProblem,
        },
        [targetOp]: {
          target_case_id: f.caseId,
          target_target_condition: newTarget,
        },
        [sustainOp]: {
          target_case_id: f.caseId,
          target_sustain_plan_standardised: standardised,
          target_sustain_plan_owner_membership_id: f.other,
          target_sustain_plan_monitoring: monitoring,
          target_sustain_plan_review_date: reviewDate,
        },
        [lessonsOp]: {
          target_case_id: f.caseId,
          target_what_happened: happened,
          target_what_learned: learnt,
          target_standardise: null,
          target_apply_elsewhere: null,
          target_notes: null,
        },
        [closeOp]: {
          target_case_id: f.caseId,
          target_closure_outcome: "resolved_verified_cause",
          target_closure_rationale: reason,
        },
      };
      expect(f.mutate).toHaveBeenCalledExactlyOnceWith(op, expected[op]);
      f.billing.length = 0;
      expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(ops)(
    "lost response recovers only matching own attempted result for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f),
        original = f.mutate.getMockImplementation()!;
      f.mutate.mockImplementationOnce(async (name, args) => {
        await original(name, args);
        throw Error("lost");
      });
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(true);
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("refuses expired, changed-site, and entitlement-revoked approval", async () => {
    const f = fixture(targetOp),
      p = await prepare(f);
    vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
    const binding = {
      proposal: f.c.proposal,
      organisationId: f.org,
      membershipId: f.member,
      siteMode: "site",
      siteUnitId: f.siteId,
      sessionId: randomUUID(),
      turnId: randomUUID(),
      proposalKey: randomUUID(),
    };
    const token = signWorkspaceApproval(binding, {
      caseSustainClosurePlan: p,
    })!;
    const args = {
      input: { ...binding, approvalToken: token },
      supabase: f.c.supabase,
      site: f.c.site,
      organisationId: f.org,
      membershipId: f.member,
    };
    const newSite = randomUUID();
    expect(
      (
        await applyValidatedWorkspaceProposal({
          ...args,
          site: { ...f.c.site, activeSiteId: newSite },
        } as typeof args)
      ).ok,
    ).toBe(false);
    entitlement.mockResolvedValue({ ok: false, message: "denied" });
    expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
    entitlement.mockResolvedValue({ ok: true });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 3600_000);
    expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("retains natural lesson request after a verb-bearing answer", async () => {
    const value =
      "Close the valve and set the target condition before the trial";
    const f = fixture(lessonsOp, { what_learned: value });
    f.c.userTexts = [
      "I'd like to capture lessons learned on PS-0007: " + happened,
      value,
    ];
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(true);
    f.c.userTexts.push("Actually, close the case instead");
    expect((await prepareWorkspaceCaseSustainClosure(f.c)).ok).toBe(false);
  });
  it("refuses fresh approvals with final values already present, even with matching audit", async () => {
    const f = fixture(problemOp),
      p = await prepare(f);
    f.row.problem_statement = newProblem;
    f.row.updated_at = new Date(Date.now() + 1).toISOString();
    f.audit.push({
      id: randomUUID(),
      event_action: "problem_solving.problem_statement_updated",
      event_outcome: "succeeded",
      actor_membership_id: f.member,
      metadata: { excerpt: newProblem },
      created_at: f.row.updated_at,
    });
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("does not recover a lost definition write without matching audit by caller", async () => {
    const f = fixture(targetOp),
      p = await prepare(f),
      original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      f.audit[0]!.actor_membership_id = f.other;
      throw Error("lost");
    });
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it("does not recover multiple matching lessons", async () => {
    const f = fixture(lessonsOp),
      p = await prepare(f),
      original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      f.lessons.push({ ...f.lessons[0], id: randomUUID() });
      throw Error("lost");
    });
    expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(ops)(
    "uncertain or invalid response never retries for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      f.mutate.mockResolvedValueOnce({ data: false, error: null });
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
      expect((await applyWorkspaceCaseSustainClosure(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["42501", "P0002", "22023", "23503", "23505", "23514", "55000"])(
    "maps %s without exposing raw database errors",
    async (code) => {
      const f = fixture(closeOp),
        p = await prepare(f);
      f.mutate.mockResolvedValueOnce({
        data: null,
        error: { code, message: "SECRET INTERNAL ERROR" },
      });
      const r = await applyWorkspaceCaseSustainClosure(f.c, p);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain("SECRET INTERNAL ERROR");
    },
  );
});
