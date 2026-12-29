import { REQUEST_COURTESY_PHRASES } from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  nameVariants,
  nameModes,
  cancelPhrases,
  cancelModes,
  nameMessages,
  cancelMessages,
  expectUniqueReportCard,
} from "../fixtures/leanai-name-review-matrix";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  parseWorkspaceQuestionCard,
  type WorkspaceFiveSAuditProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceFiveSAudit,
  applyWorkspaceFiveSAudit,
} from "@/app/(platform)/platform/leanai/assistant/five-s-audit-plan";
import {
  applyValidatedWorkspaceProposal,
  signWorkspaceApproval,
} from "@/app/(platform)/platform/leanai/assistant/apply-proposal";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const {
  scoped,
  permission,
  orgScoped,
  entitlement,
  scope,
  trial,
  actionContext,
} = vi.hoisted(() => ({
  scoped: vi.fn(),
  permission: vi.fn(),
  orgScoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
  trial: vi.fn(),
  actionContext: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: permission,
  currentMemberHasScopedPermission: scoped,
  currentMemberHasOrganisationScopedPermission: orgScoped,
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
  "start_five_s_audit",
  "upsert_five_s_audit_answer",
  "create_five_s_finding",
  "create_five_s_action",
  "complete_five_s_audit",
] as const;
type Op = (typeof ops)[number];
const [startOp, answerOp, findingOp, actionOp, completeOp] = ops;
const keys = {
  [startOp]: "five_s_audit_start",
  [answerOp]: "five_s_answer_upsert",
  [findingOp]: "five_s_finding_create",
  [actionOp]: "five_s_action_create",
  [completeOp]: "five_s_audit_complete",
} as const;
const standardName = "Workplace 5S Standard";
const areaName = "Packing";
const questionName = "Cleanliness of benches";
const sectionName = "Shine";
const observation = "Dust collected underneath the cabinet";
const actionTitle = "Clean beneath the cabinet";
const ownerName = "Jane Smith";
const dueDate = "2030-07-15";
const intents = {
  [startOp]: "Start a 5S audit using Workplace 5S Standard in Packing",
  [answerOp]:
    "Score the Cleanliness of benches question in the Packing audit as 4",
  [findingOp]: "Record a finding in the Packing audit: " + observation,
  [actionOp]:
    "Raise an action in the Packing audit for Cleanliness of benches: " +
    [actionTitle, ownerName, dueDate].join("; "),
  [completeOp]: "Complete the Packing audit",
};
function rawProposal(op: Op, patch: DataRow = {}) {
  const body =
    op === startOp
      ? { standard: standardName, area: areaName, schedule: null }
      : op === answerOp
        ? {
            target: areaName,
            question: questionName,
            answer: "4",
            not_applicable: null,
          }
        : op === findingOp
          ? {
              target: areaName,
              observation,
              section: null,
              question: null,
              severity: null,
              priority: null,
              action_required: null,
            }
          : op === actionOp
            ? {
                target: areaName,
                title: actionTitle,
                description: null,
                assignee: ownerName,
                due_date: dueDate,
                priority: null,
                section: null,
                question: questionName,
                finding: null,
              }
            : { target: areaName };
  return {
    type: "five_s." + op,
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
        "problem_statement_update",
        "target_condition_update",
        "sustain_plan_upsert",
        "lessons_learned_create",
        "case_close",
        ...Object.values(keys),
      ].map((k) => [k, null]),
    ),
    [keys[op]]: { ...body, ...patch },
    why: "Prepare a 5S audit operation",
  };
}
function proposal(op: Op, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw Error("Fixture proposal failed parsing");
  return parsed as WorkspaceFiveSAuditProposal;
}

function fixture(op: Op, patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    standardId = randomUUID(),
    versionId = randomUUID(),
    templateId = randomUUID(),
    templateVersionId = randomUUID(),
    sectionId = randomUUID(),
    questionId = randomUUID(),
    submissionId = randomUUID(),
    auditId = randomUUID(),
    findingId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Main site", code: "MAIN" }],
    locked: false,
  };
  const at = "2026-12-20T10:00:00Z";
  const row = {
    id: auditId,
    organisation_id: org,
    site_unit_id: siteId,
    unit_id: unitId,
    standard_version_id: versionId,
    submission_id: submissionId,
    schedule_occurrence_id: null as string | null,
    auditor_membership_id: member,
    created_by_membership_id: member,
    status: "in_progress",
    started_at: at,
    created_at: at,
    updated_at: at,
    completed_at: null,
    overall_score_percent: null,
    target_percent: null,
    result_status: null,
    standard_name_snapshot: null,
    template_version_number_snapshot: null,
    unit_name_snapshot: null,
    unit_code_snapshot: null,
  };
  const standard = {
    id: standardId,
    organisation_id: org,
    template_id: templateId,
    display_name: standardName,
    description: null,
    visibility_scope: "site",
    updated_at: at,
  };
  const version = {
    id: versionId,
    organisation_id: org,
    standard_id: standardId,
    template_version_id: templateVersionId,
    version_number: 1,
    status: "published",
    target_threshold_percent: 80,
    weighting_enabled: false,
    result_status_mappings: {},
    scoring_scale: { min: 1, max: 5, step: 1 } as DataRow | null,
  };
  const area = {
    id: unitId,
    organisation_id: org,
    parent_unit_id: siteId,
    code: "PACK",
    name: areaName,
    unit_type: "area",
    status: "active",
  };
  const submission = {
    id: submissionId,
    organisation_id: org,
    template_version_id: templateVersionId,
    status: "draft",
    created_by_membership_id: member,
    completed_at: null,
    created_at: at,
    updated_at: at,
  };
  const question = {
    id: questionId,
    organisation_id: org,
    template_version_id: templateVersionId,
    section_id: sectionId,
    question_type: "score",
    prompt: questionName,
    position: 1,
    is_required: true,
    allows_not_applicable: false,
    help_text: null,
    options: { type: "direct" },
  };
  const finding = {
    id: findingId,
    organisation_id: org,
    audit_id: auditId,
    section_id: sectionId,
    question_id: questionId,
    observation: "Existing finding",
    severity: null,
    priority: null,
    action_required: true,
    created_by_membership_id: member,
    created_at: at,
    linked_project_id: null,
  };
  const tables: Record<string, DataRow[]> = {
    five_s_audits: op === startOp ? [] : [row],
    five_s_standards: [standard],
    five_s_standard_versions: [version],
    five_s_standard_applicable_units: [
      {
        id: randomUUID(),
        organisation_id: org,
        standard_id: standardId,
        unit_id: unitId,
      },
    ],
    organisation_units: [
      area,
      {
        ...area,
        id: siteId,
        parent_unit_id: null,
        name: "Main site",
        code: "MAIN",
        unit_type: "site",
      },
    ],
    template_versions: [
      {
        id: templateVersionId,
        organisation_id: org,
        template_id: templateId,
        version_number: 1,
        status: "published",
      },
    ],
    template_sections: [
      {
        id: sectionId,
        organisation_id: org,
        template_version_id: templateVersionId,
        title: sectionName,
        position: 1,
      },
    ],
    template_questions: [question],
    template_submissions: [submission],
    template_answers: [],
    five_s_audit_findings: [finding],
    five_s_action_context: [],
    actions: [],
    action_assignees: [],
    five_s_audit_score_snapshots: [],
    five_s_evidence_links: [],
    schedule_occurrences: [],
    schedule_definitions: [],
  };
  const people = [
    { membership_id: member, display_name: "Actor", status: "active" },
    { membership_id: other, display_name: ownerName, status: "active" },
  ];
  const billing: DataRow[] = [
    {
      organisation_id: org,
      organisation_status: "active",
      plan_code: "professional",
      billing_state: "active",
      provider_status: "active",
    },
  ];
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  permission.mockResolvedValue(true);
  scoped.mockResolvedValue(true);
  orgScoped.mockResolvedValue(true);
  actionContext.mockResolvedValue({
    assignablePeople: people.map((p) => ({ ...p, avatar_url: null })),
    labels: [],
    currentMembershipId: member,
    canAssign: true,
    canManageLabels: true,
  });
  const from = vi.fn((name: string) => {
    if (!(name in tables)) throw new Error("Unmocked table " + name);
    let rows = [...tables[name]!];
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
      const now = new Date(Date.now() + 1).toISOString(),
        id = randomUUID();
      if (name === startOp) {
        const newSubmission = randomUUID();
        tables.template_submissions!.push({
          ...submission,
          id: newSubmission,
          created_at: now,
          updated_at: now,
        });
        tables.five_s_audits!.push({
          ...row,
          id,
          submission_id: newSubmission,
          schedule_occurrence_id: args.target_schedule_occurrence_id ?? null,
          started_at: now,
          updated_at: now,
          created_at: now,
        });
      } else if (name === answerOp) {
        const existing = tables.template_answers!.find(
          (r) => r.question_id === args.target_question_id,
        );
        const value = {
          organisation_id: org,
          submission_id: submissionId,
          question_id: args.target_question_id,
          is_not_applicable: args.target_is_not_applicable,
          text_value: args.target_text_value ?? null,
          number_value: args.target_number_value ?? null,
          date_value: args.target_date_value ?? null,
          json_value: args.target_json_value ?? null,
          updated_at: now,
        };
        if (existing) {
          Object.assign(existing, value);
          return { data: existing.id, error: null };
        }
        tables.template_answers!.push({ ...value, id, created_at: now });
      } else if (name === findingOp) {
        tables.five_s_audit_findings!.push({
          ...finding,
          id,
          section_id: args.target_section_id ?? null,
          question_id: args.target_question_id ?? null,
          observation: args.target_observation,
          severity: args.target_severity ?? null,
          priority: args.target_priority ?? null,
          action_required: args.target_action_required,
          created_at: now,
        });
      } else if (name === actionOp) {
        tables.actions!.push({
          id,
          organisation_id: org,
          title: args.target_title,
          description: args.target_description ?? null,
          status: "open",
          priority: args.target_priority,
          unit_id: unitId,
          site_unit_id: siteId,
          source_resource_id: auditId,
          created_by_membership_id: member,
          due_at: args.target_due_at,
          idempotency_key:
            "five_s:" + member + ":" + args.target_idempotency_key,
          created_at: now,
          updated_at: now,
          action_number: "ACT-001",
        });
        tables.five_s_action_context!.push({
          id: randomUUID(),
          organisation_id: org,
          audit_id: auditId,
          action_id: id,
          section_id: args.target_section_id ?? null,
          question_id: args.target_question_id ?? null,
          finding_id: args.target_finding_id ?? null,
          created_by_membership_id: member,
          created_at: now,
        });
        tables.action_assignees!.push({
          organisation_id: org,
          action_id: id,
          membership_id: args.target_assignee_membership_id,
        });
      } else if (name === completeOp) {
        Object.assign(row, {
          status: "completed",
          completed_at: now,
          updated_at: now,
          overall_score_percent: 75,
          standard_name_snapshot: standardName,
          unit_name_snapshot: areaName,
        });
        Object.assign(submission, {
          status: "completed",
          completed_at: now,
          updated_at: now,
        });
        for (const occurrence of tables.schedule_occurrences!)
          if (occurrence.id === row.schedule_occurrence_id)
            Object.assign(occurrence, {
              lifecycle_status: "completed",
              completion_resource_id: auditId,
            });
        return { data: true, error: null };
      } else throw Error(name);
      return { data: id, error: null };
    },
  );
  const rpc = vi.fn(async (name: string, args: DataRow) =>
    name === "get_current_organisation_billing"
      ? { data: billing, error: null }
      : name === "get_people_directory"
        ? {
            data: { people, total_count: people.length, page_size: 100 },
            error: faults.has(name) ? { message: "read failed" } : null,
          }
        : mutate(name, args),
  );
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: org,
    membershipId: member,
    proposal: proposal(op, patch),
    userTexts: [intents[op]],
  };
  return {
    c,
    row,
    org,
    member,
    other,
    siteId,
    unitId,
    standardId,
    versionId,
    templateVersionId,
    sectionId,
    questionId,
    submissionId,
    auditId,
    findingId,
    standard,
    version,
    area,
    submission,
    question,
    people,
    tables,
    mutate,
    rpc,
    faults,
    billing,
  };
}
async function prepare(f: ReturnType<typeof fixture>) {
  const r = await prepareWorkspaceFiveSAudit(f.c);
  if (!r.ok) throw Error(r.message);
  return r.fiveSAuditPlan;
}

beforeEach(() => {
  scoped.mockReset().mockResolvedValue(false);
  permission.mockReset().mockResolvedValue(false);
  orgScoped.mockReset().mockResolvedValue(false);
  entitlement.mockReset().mockResolvedValue({ ok: true });
  scope.mockReset();
  trial.mockReset().mockResolvedValue({ active: false });
  actionContext.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Step 31 5S audit approvals", () => {
  it.each(ops)(
    "strictly parses %s and rejects unknown/mixed payloads",
    (op) => {
      expect(parseWorkspaceRecordProposal(rawProposal(op))?.type).toBe(
        "five_s." + op,
      );
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, { surprise: "x" })),
      ).toBeUndefined();
      expect(
        parseWorkspaceRecordProposal({
          ...rawProposal(op),
          [keys[op === startOp ? completeOp : startOp]]: {},
        }),
      ).toBeUndefined();
    },
  );
  it("rejects invalid values and over-length fields", () => {
    for (const [op, patch] of [
      [answerOp, { not_applicable: "true" }],
      [answerOp, { answer: "a".repeat(4001) }],
      [findingOp, { observation: "a".repeat(2001) }],
      [findingOp, { action_required: "false" }],
      [findingOp, { severity: "a".repeat(101) }],
      [actionOp, { title: "a".repeat(201) }],
      [actionOp, { priority: "critical" }],
    ] as const)
      expect(
        parseWorkspaceRecordProposal(rawProposal(op, patch)),
      ).toBeUndefined();
  });
  it.each(ops)("prepares and applies %s only after approval", async (op) => {
    const f = fixture(op);
    const p = await prepare(f);
    expect(f.mutate).not.toHaveBeenCalled();
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
    const expected: Record<Op, DataRow> = {
      [startOp]: {
        target_standard_id: f.standardId,
        target_unit_id: f.unitId,
        target_schedule_occurrence_id: null,
      },
      [answerOp]: {
        target_audit_id: f.auditId,
        target_question_id: f.questionId,
        target_is_not_applicable: false,
        target_text_value: null,
        target_number_value: 4,
        target_date_value: null,
        target_json_value: null,
      },
      [findingOp]: {
        target_audit_id: f.auditId,
        target_observation: observation,
        target_section_id: null,
        target_question_id: null,
        target_severity: null,
        target_priority: null,
        target_action_required: true,
      },
      [actionOp]: {
        target_title: actionTitle,
        target_audit_id: f.auditId,
        target_assignee_membership_id: f.other,
        target_due_at: "2030-07-15T11:00:00.000Z",
        target_idempotency_key: expect.any(String),
        target_section_id: f.sectionId,
        target_question_id: f.questionId,
        target_finding_id: null,
        target_description: null,
        target_priority: "normal",
      },
      [completeOp]: { target_audit_id: f.auditId },
    };
    expect(f.mutate).toHaveBeenCalledWith(op, expected[op]);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(ops)(
    "rejects site, billing and module entitlement violations for %s",
    async (op) => {
      const f = fixture(op);
      entitlement.mockResolvedValue({ ok: false, error: "No entitlement" });
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      entitlement.mockResolvedValue({ ok: true });
      f.billing.length = 0;
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: true,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
      f.c.site = {
        mode: "all",
        sites: f.c.site.sites,
        locked: false,
      } as ActiveSiteContext;
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(ops)(
    "rechecks permission and entitlement at approval for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      scoped.mockResolvedValue(false);
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      scoped.mockResolvedValue(true);
      entitlement.mockResolvedValue({ ok: false, error: "No entitlement" });
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([answerOp, findingOp, actionOp, completeOp])(
    "refuses non-active audits for %s",
    async (op) => {
      const f = fixture(op);
      for (const status of ["draft", "completed", "cancelled"]) {
        f.row.status = status;
        expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      }
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([answerOp, findingOp, actionOp, completeOp])(
    "refuses cross-site, org and null-site audits for %s",
    async (op) => {
      const f = fixture(op);
      for (const site of [null, randomUUID()]) {
        Object.assign(f.row, { site_unit_id: site });
        expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      }
      f.row.site_unit_id = f.siteId;
      f.row.organisation_id = randomUUID();
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    },
  );
  it("checks start published version and area applicability; supports organisation visibility", async () => {
    const f = fixture(startOp);
    f.version.status = "draft";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.version.status = "archived";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.version.status = "published";
    f.area.status = "inactive";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.area.status = "active";
    f.tables.five_s_standard_applicable_units!.length = 0;
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.standard.visibility_scope = "org";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
  });
  it("requires confirmation before starting a separate in-progress audit", async () => {
    const f = fixture(startOp);
    f.tables.five_s_audits!.push(f.row);
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("uses a pinned older standard version, not a newly published version", async () => {
    const f = fixture(answerOp);
    f.tables.five_s_standard_versions!.push({
      ...f.version,
      id: randomUUID(),
      version_number: 2,
      template_version_id: randomUUID(),
      scoring_scale: { min: 1, max: 3, step: 1 },
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
  });
  it.each([answerOp, completeOp])(
    "fails closed on unreadable submission or answer data for %s",
    async (op) => {
      const f = fixture(op);
      f.tables.template_submissions!.length = 0;
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      f.tables.template_submissions!.push(f.submission);
      f.faults.add("template_answers");
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["6", "3.5", "4.001", "0", "100"])(
    "refuses off-scale score %s",
    async (answer) => {
      const f = fixture(answerOp, { answer });
      f.c.userTexts = [
        "Score Cleanliness of benches in the Packing audit as " + answer,
      ];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    },
  );
  it("uses legacy scale when absent, preserves numeric values and refuses no-op", async () => {
    const f = fixture(answerOp, { answer: "80" });
    f.version.scoring_scale = null;
    f.c.userTexts = ["Score Cleanliness of benches in the Packing audit as 80"];
    const p = await prepare(f);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.tables.template_answers![0]).toMatchObject({
      number_value: 80,
      text_value: null,
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it.each(["yes", "no"])(
    "saves yes/no answer %s and clears other columns",
    async (answer) => {
      const f = fixture(answerOp, { answer });
      f.question.question_type = "yes_no";
      f.c.userTexts = [
        "Answer Cleanliness of benches in the Packing audit",
        answer,
      ];
      const p = await prepare(f);
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
      expect(f.tables.template_answers![0]).toMatchObject({
        text_value: answer,
        number_value: null,
        date_value: null,
        json_value: null,
      });
    },
  );
  it("does not treat a yes/no question label as an answer", async () => {
    const f = fixture(answerOp, { answer: "yes", question: "Yes/no question" });
    f.question.prompt = "Yes/no question";
    f.question.question_type = "yes_no";
    f.c.userTexts = ["Answer Yes/no question in the Packing audit"];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("accepts a clear natural yes answer", async () => {
    const f = fixture(answerOp, { answer: "yes" });
    f.question.question_type = "yes_no";
    f.c.userTexts = [
      "Answer Cleanliness of benches in the Packing audit with yep",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
  });
  it("accepts an unambiguous expanded due date and signs London noon", async () => {
    const f = fixture(actionOp);
    f.c.userTexts = [intents[actionOp].replace(dueDate, "15 July 2030")];
    const p = await prepare(f);
    expect(p.values.target_due_at).toBe("2030-07-15T11:00:00.000Z");
  });
  it("accepts text and refuses other question types", async () => {
    const f = fixture(answerOp, { answer: "Benches clean" });
    f.question.question_type = "long_text";
    f.c.userTexts = [
      "Answer Cleanliness of benches in the Packing audit: Benches clean",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    f.question.question_type = "date";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("allows N/A only when the question permits it", async () => {
    const f = fixture(answerOp, { answer: null, not_applicable: true });
    f.c.userTexts = [
      "Mark the Cleanliness of benches question in the Packing audit N/A",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.question.allows_not_applicable = true;
    const p = await prepare(f);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.tables.template_answers![0]).toMatchObject({
      is_not_applicable: true,
      text_value: null,
      number_value: null,
      date_value: null,
      json_value: null,
    });
  });
  it("refuses missing action permission, other assignee permission and inactive assignee", async () => {
    const f = fixture(actionOp);
    permission.mockImplementation(
      async (name: string) => name !== "actions.create",
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    permission.mockResolvedValue(true);
    scoped.mockImplementation(
      async (name: string) => name !== "actions.assign",
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    scoped.mockResolvedValue(true);
    f.people[1]!.status = "inactive";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("warns unanswered questions and refuses off-scale answers or missing organisation submission permission", async () => {
    const f = fixture(completeOp);
    const r = await prepareWorkspaceFiveSAudit(f.c);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).toContain("Cleanliness of benches");
    expect(JSON.stringify(r)).toContain(
      "This will complete the 5S audit and save its final score.",
    );
    orgScoped.mockResolvedValue(false);
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    orgScoped.mockResolvedValue(true);
    f.tables.template_answers!.push({
      id: randomUUID(),
      organisation_id: f.org,
      submission_id: f.submissionId,
      question_id: f.questionId,
      is_not_applicable: false,
      number_value: 9,
      text_value: null,
      date_value: null,
      json_value: null,
      created_at: f.row.created_at,
      updated_at: f.row.updated_at,
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it.each([
    [startOp, "I don't want to start a 5S audit"],
    [startOp, "We shouldn’t start another audit"],
    [startOp, "Is it possible to start a 5S audit?"],
    [startOp, "Start a 5S audit when the shift ends"],
    [findingOp, "I don't need you to record a finding"],
    [completeOp, "Don't complete the Packing audit"],
    [completeOp, "I do not want you to complete it"],
    [completeOp, "Please do not, under any circumstances, complete this audit"],
    [completeOp, "Did we complete the Packing audit?"],
    [completeOp, "Suppose we complete the Packing audit"],
    [completeOp, "What if we complete the Packing audit?"],
    [completeOp, "How do I complete the Packing audit?"],
    [completeOp, "Complete the Packing audit if every question is answered"],
    [completeOp, "Complete the Packing audit. Don't complete it actually"],
  ] as const)(
    "refuses negated, informational or conditional request %s %s",
    async (op, request) => {
      const f = fixture(op);
      f.c.userTexts = [request];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("accepts user observation including other action words and punctuation follow-up", async () => {
    const content =
      "The team did not close the cabinet, and we should complete the audit later";
    const f = fixture(findingOp, { observation: content });
    f.c.userTexts = ["Record a finding in the Packing audit: " + content];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    f.c.userTexts = ["Record a finding in the Packing audit", content + "."];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    f.c.userTexts.push("Never mind");
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("accepts polite intent with area-only reference and refuses several actions", async () => {
    const f = fixture(completeOp);
    f.c.userTexts = ["Could you please complete the Packing one?"];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    const g = fixture(findingOp);
    g.c.userTexts = [
      "Record this finding and raise an action in the Packing audit: " +
        observation,
    ];
    const r = await prepareWorkspaceFiveSAudit(g.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("five_s_audit_action");
  });
  it.each(ops)(
    "fails closed after an uncertain write and does not retry %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      f.mutate.mockResolvedValueOnce({
        data: null,
        error: { message: "transport disconnected" },
      });
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each([answerOp, findingOp, actionOp, completeOp])(
    "rejects stale audit before %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      f.row.updated_at = new Date().toISOString();
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(ops)(
    "recovers a lost response for %s without repeating the mutation",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      const original = f.mutate.getMockImplementation()!;
      f.mutate.mockImplementationOnce(async (name, args) => {
        await original(name, args);
        return { data: null, error: { message: "response lost" } };
      });
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("requires correct unit read/perform permissions; self applies only to actual auditor", async () => {
    const f = fixture(answerOp);
    scoped.mockImplementation(
      async (name: string, unit: string | null, membership: string | null) =>
        ["five_s.read", "five_s.audit.perform", "submissions.read"].includes(
          name,
        ) &&
        unit === null &&
        membership === f.member,
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    f.row.auditor_membership_id = f.other;
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    scoped.mockImplementation(
      async (name: string, unit: string) =>
        name === "five_s.audit.review" && unit === f.unitId,
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    scoped.mockImplementation(
      async (name: string, unit: string) =>
        (name === "submissions.read" && unit === null) ||
        (["five_s.read", "five_s.audit.perform"].includes(name) &&
          unit === f.unitId),
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    permission.mockResolvedValue(false);
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("requires both action and audit entitlement", async () => {
    const f = fixture(actionOp);
    entitlement.mockImplementation(async (name: string) =>
      name === "actions"
        ? { ok: false, error: "No actions entitlement" }
        : { ok: true },
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses a finding tied to a question in another standard version", async () => {
    const f = fixture(findingOp, { question: questionName });
    f.c.userTexts = [
      "Record a finding in Packing audit for " +
        questionName +
        ": " +
        observation,
    ];
    f.question.template_version_id = randomUUID();
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("refuses a duplicate finding and action linked to another audit", async () => {
    const f = fixture(findingOp);
    f.tables.five_s_audit_findings!.push({
      ...f.tables.five_s_audit_findings![0]!,
      id: randomUUID(),
      observation,
      section_id: null,
      question_id: null,
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    const g = fixture(actionOp, {
      question: null,
      finding: "Existing finding",
    });
    g.c.userTexts = [
      "Raise an action in the Packing audit linked to Existing finding: " +
        [actionTitle, ownerName, dueDate].join("; "),
    ];
    g.tables.five_s_audit_findings![0]!.audit_id = randomUUID();
    expect((await prepareWorkspaceFiveSAudit(g.c)).ok).toBe(false);
  });
  it("refuses completion with missing or non-open schedule occurrence", async () => {
    const f = fixture(completeOp);
    const occurrenceId = randomUUID(),
      definitionId = randomUUID();
    f.row.schedule_occurrence_id = occurrenceId;
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.tables.schedule_definitions!.push({
      id: definitionId,
      organisation_id: f.org,
      activity_resource_id: f.standardId,
      title: "Weekly audit",
      unit_id: f.unitId,
    });
    f.tables.schedule_occurrences!.push({
      id: occurrenceId,
      organisation_id: f.org,
      schedule_definition_id: definitionId,
      planned_local_date: "2026-12-20",
      planned_at: f.row.started_at,
      unit_id: f.unitId,
      site_unit_id: f.siteId,
      lifecycle_status: "cancelled",
      completion_resource_id: null,
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.tables.schedule_occurrences![0]!.lifecycle_status = "open";
    const p = await prepare(f);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.tables.schedule_occurrences![0]).toMatchObject({
      lifecycle_status: "completed",
      completion_resource_id: f.auditId,
    });
  });
  it("refuses non-grounded answer and generated question card text", async () => {
    const f = fixture(answerOp);
    f.c.userTexts = [
      "Answer Cleanliness of benches in Packing audit",
      "My answers: 1) Score 4? → 2",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("requires a unique offered audit when two in progress have the same area", async () => {
    const f = fixture(completeOp);
    f.tables.five_s_audits!.push({
      ...f.row,
      id: randomUUID(),
      started_at: "2026-12-20T11:00:00Z",
    });
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("starts only a selected open occurrence matching the chosen area's standard and unit", async () => {
    const schedule = "Weekly audit";
    const f = fixture(startOp, { schedule });
    const occurrenceId = randomUUID(),
      definitionId = randomUUID();
    const occurrence = {
      id: occurrenceId,
      organisation_id: f.org,
      schedule_definition_id: definitionId,
      planned_local_date: "2026-12-20",
      planned_at: f.row.started_at,
      unit_id: f.unitId,
      site_unit_id: f.siteId,
      lifecycle_status: "open",
      completion_resource_id: null,
    };
    const definition = {
      id: definitionId,
      organisation_id: f.org,
      activity_resource_id: f.standardId,
      title: schedule,
      unit_id: f.unitId,
    };
    f.tables.schedule_definitions!.push(definition);
    f.tables.schedule_occurrences!.push(occurrence);
    f.c.userTexts = [
      "Start the scheduled Workplace 5S Standard audit in Packing: Weekly audit",
    ];
    occurrence.lifecycle_status = "cancelled";
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    occurrence.lifecycle_status = "open";
    occurrence.unit_id = randomUUID();
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    occurrence.unit_id = f.unitId;
    definition.activity_resource_id = randomUUID();
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    definition.activity_resource_id = f.standardId;
    const p = await prepare(f);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledWith(startOp, {
      target_standard_id: f.standardId,
      target_unit_id: f.unitId,
      target_schedule_occurrence_id: occurrenceId,
    });
  });
  it("warns when start grants do not include readable submissions", async () => {
    const f = fixture(startOp);
    scoped.mockImplementation(
      async (name: string) => name !== "submissions.read",
    );
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toContain(
      "will not be able to read or save",
    );
  });
  it("can confirm a separate audit with a question card and refuses the unconfirmed duplicate", async () => {
    const f = fixture(startOp);
    f.tables.five_s_audits!.push(f.row);
    const r = await prepareWorkspaceFiveSAudit(f.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("Start a separate audit");
    f.c.userTexts.push(
      "My answers: 1) Start a separate audit? → Start a separate audit",
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
  });
  it("stale answer does not write even when audit timestamps are unchanged", async () => {
    const f = fixture(answerOp),
      p = await prepare(f);
    f.tables.template_answers!.push({
      id: randomUUID(),
      organisation_id: f.org,
      submission_id: f.submissionId,
      question_id: f.questionId,
      is_not_applicable: false,
      number_value: 4,
      text_value: null,
      date_value: null,
      json_value: null,
      created_at: f.row.created_at,
      updated_at: f.row.updated_at,
    });
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses stale completion after related evidence changes", async () => {
    const f = fixture(completeOp),
      p = await prepare(f);
    f.tables.five_s_evidence_links!.push({
      id: randomUUID(),
      organisation_id: f.org,
      audit_id: f.auditId,
      section_id: f.sectionId,
      question_id: f.questionId,
      finding_id: null,
      created_at: f.row.created_at,
      attachment_id: randomUUID(),
    });
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses a stale start after another standard version becomes latest", async () => {
    const f = fixture(startOp),
      p = await prepare(f);
    f.tables.five_s_standard_versions!.push({
      ...f.version,
      id: randomUUID(),
      version_number: 2,
    });
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses matching audit changes when approval moves to another site", async () => {
    const f = fixture(completeOp),
      p = await prepare(f);
    f.c.site = { ...f.c.site, activeSiteId: randomUUID() } as ActiveSiteContext;
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("accepts “No” as follow-up answer rather than withdrawal", async () => {
    const f = fixture(answerOp, { answer: "no" });
    f.question.question_type = "yes_no";
    f.c.userTexts = ["Answer Cleanliness of benches in Packing audit", "No"];
    const p = await prepare(f);
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.tables.template_answers![0]).toHaveProperty("text_value", "no");
  });
  it("allows user to preserve other fields while changing just one answer", async () => {
    const f = fixture(answerOp);
    f.c.userTexts = [
      "Change the answer for Cleanliness of benches question in Packing audit to 4 and don't change anything else",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
  });
  it.each([true, false])(
    "does not save an action-required flag opposite to the user's request (%s)",
    async (flag) => {
      const f = fixture(findingOp, { action_required: flag });
      f.c.userTexts = [
        "Record a finding in the Packing audit: " +
          observation +
          "; " +
          (flag ? "No action required" : "Action required"),
      ];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    },
  );
  it("does not extract extra observations or intent from a fixture marker", async () => {
    const f = fixture(findingOp);
    f.c.userTexts = [
      "Record a finding in Packing audit: leanai-e2e-5s-audit-finding Packing|" +
        observation,
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    f.c.userTexts = [
      "Don't record a finding in the Packing audit: " +
        observation +
        " leanai-e2e-5s-audit-finding Packing|" +
        observation,
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("does not ground a numeric answer from a date or question name", async () => {
    const f = fixture(answerOp, { answer: "4", question: "Question 4" });
    f.question.prompt = "Question 4";
    f.c.userTexts = ["Answer Question 4 in the Packing audit"];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
  });
  it("asks which question to answer when two are named", async () => {
    const f = fixture(answerOp);
    f.tables.template_questions!.push({
      ...f.question,
      id: randomUUID(),
      prompt: "Tools stored properly",
      position: 2,
    });
    f.c.userTexts = [
      "Score Cleanliness of benches and Tools stored properly in the Packing audit as 4",
    ];
    const r = await prepareWorkspaceFiveSAudit(f.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("five_s_audit_question");
  });
  it.each(ops)(
    "does not accept a malformed RPC result even when matching row persists for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f),
        original = f.mutate.getMockImplementation()!;
      f.mutate.mockImplementationOnce(async (name, args) => {
        await original(name, args);
        return {
          data: op === completeOp ? false : "malformed-id",
          error: null,
        };
      });
      expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("recovers the original approved start even when a later standard version is now published", async () => {
    const f = fixture(startOp),
      p = await prepare(f),
      original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      f.version.status = "archived";
      f.tables.five_s_standard_versions!.push({
        ...f.version,
        id: randomUUID(),
        version_number: 2,
        status: "published",
      });
      return { data: null, error: { message: "response lost" } };
    });
    expect((await applyWorkspaceFiveSAudit(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(ops)("checks signed binding and receipt for %s", async (op) => {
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
    const token = signWorkspaceApproval(binding, { fiveSAuditPlan: p })!;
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
            proposal: proposal(op === startOp ? answerOp : startOp),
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
    entitlement.mockResolvedValue({ ok: false, error: "No entitlement" });
    expect((await applyValidatedWorkspaceProposal(args)).ok).toBe(false);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
});

describe("Step 31 generated name and withdrawal matrix", () => {
  const targets = [
    [startOp, standardName, "Which 5S standard?"],
    [startOp, areaName, "Which active area?"],
    [answerOp, questionName, "Which 5S question?"],
    [completeOp, areaName, "Which 5S audit?"],
    [actionOp, ownerName, "Who should own the action?"],
  ] as const;
  const nameCases = targets.flatMap(([op, name, prompt]) =>
    nameVariants(name).flatMap(({ value, ok }) =>
      nameModes.map((mode) => ({
        op,
        name,
        value,
        ok,
        mode,
        prompt,
      })),
    ),
  );
  it.each(nameCases)(
    "report name $op $mode $value (expected $ok)",
    async ({ op, name, value, ok, mode, prompt }) => {
      const f = fixture(op);
      // One former suffix probe is textually identical to the valid compound
      // operation noun. Keep that unknown-name probe in the explicit area slot.
      const messages = nameMessages(
        (op === completeOp && mode === "request" && value === name + " 5S"
          ? "Complete the 5S audit in " + name
          : intents[op]
        ).replace(/"/g, ""),
        name,
        value,
        // A period inside an answer's question slot must not break the
        // requesting sentence. Keep this exact-name control expected true.
        op === answerOp &&
          name === questionName &&
          mode === "request" &&
          value === name + "."
          ? "quoted"
          : mode,
        prompt,
      );
      f.c.userTexts = messages;
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(f.mutate).not.toHaveBeenCalled();
      expectUniqueReportCard(result);
      expect(result.ok).toBe(ok);
    },
  );
  const withdrawalCases = ops.flatMap((op) =>
    cancelPhrases.flatMap((phrase) =>
      cancelModes.map((mode) => ({ op, phrase, mode })),
    ),
  );
  it.each(withdrawalCases)(
    "report withdrawal $op $mode $phrase",
    async ({ op, phrase, mode }) => {
      const f = fixture(op);
      const messages = cancelMessages(intents[op], phrase, mode);
      f.c.userTexts = messages;
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(f.mutate).not.toHaveBeenCalled();
      expectUniqueReportCard(result);
      expect(result.ok).toBe(false);
      expect("questionCard" in result && result.questionCard).toBeFalsy();
    },
  );

  it.each(cancelPhrases)(
    "report quoted supplied content %s",
    async (phrase) => {
      const f = fixture(findingOp, { observation: phrase });
      const messages = [
        "Record a finding in the Packing audit: " + '"' + phrase + '"',
      ];
      f.c.userTexts = messages;
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(f.mutate).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
    },
  );
});

describe("Step 31 complete operation-slot matrix", () => {
  const scheduledName = "Weekly audit";
  const linkedFinding = "Existing finding";
  type Extra = {
    op: Op;
    name: string;
    prompt: string;
    request: string;
    patch?: DataRow;
    scheduled?: boolean;
  };
  const categoryFinding =
    "Record a finding in the Packing audit under " +
    sectionName +
    " for " +
    questionName +
    ": " +
    observation;
  const categoryAction =
    "Raise an action in the Packing audit under " +
    sectionName +
    " for " +
    questionName +
    ": " +
    [actionTitle, ownerName, dueDate].join("; ");
  const linkedAction =
    "Raise an action in the Packing audit linked to " +
    linkedFinding +
    ": " +
    [actionTitle, ownerName, dueDate].join("; ");
  const extra: Extra[] = [
    {
      op: startOp,
      name: scheduledName,
      prompt: "Which open scheduled occurrence?",
      patch: { schedule: scheduledName },
      request:
        "Start the scheduled Workplace 5S Standard audit in Packing: " +
        scheduledName,
      scheduled: true,
    },
    {
      op: answerOp,
      name: areaName,
      prompt: "Which 5S audit?",
      request: intents[answerOp],
    },
    {
      op: findingOp,
      name: areaName,
      prompt: "Which 5S audit?",
      request: intents[findingOp],
    },
    {
      op: findingOp,
      name: sectionName,
      prompt: "Which category?",
      request: categoryFinding,
      patch: { section: sectionName, question: questionName },
    },
    {
      op: findingOp,
      name: questionName,
      prompt: "Which question?",
      request: categoryFinding,
      patch: { section: sectionName, question: questionName },
    },
    {
      op: actionOp,
      name: areaName,
      prompt: "Which 5S audit?",
      request: intents[actionOp],
    },
    {
      op: actionOp,
      name: sectionName,
      prompt: "Which category?",
      request: categoryAction,
      patch: { section: sectionName },
    },
    {
      op: actionOp,
      name: questionName,
      prompt: "Which question?",
      request: categoryAction,
      patch: { section: sectionName },
    },
    {
      op: actionOp,
      name: linkedFinding,
      prompt: "Which finding?",
      request: linkedAction,
      patch: { question: null, finding: linkedFinding },
    },
  ];
  for (const target of extra) {
    it.each(
      nameVariants(target.name).flatMap(({ value, ok }) =>
        nameModes.map((mode) => ({ value, ok, mode })),
      ),
    )(
      "strict " +
        target.op +
        " " +
        target.prompt +
        " $mode $value (expected $ok)",
      async ({ value, ok, mode }) => {
        const f = fixture(target.op, target.patch);
        if (target.scheduled) {
          const definitionId = randomUUID();
          f.tables.schedule_definitions!.push({
            id: definitionId,
            organisation_id: f.org,
            activity_resource_id: f.standardId,
            title: scheduledName,
            unit_id: f.unitId,
          });
          f.tables.schedule_occurrences!.push({
            id: randomUUID(),
            organisation_id: f.org,
            schedule_definition_id: definitionId,
            planned_local_date: "2026-12-20",
            planned_at: f.row.started_at,
            unit_id: f.unitId,
            site_unit_id: f.siteId,
            lifecycle_status: "open",
            completion_resource_id: null,
          });
        }
        f.c.userTexts = nameMessages(
          target.request,
          target.name,
          value,
          // Keep the trailing period inside the name slot rather than
          // generating a sentence break in the middle of the request.
          mode === "request" && value === target.name + "." ? "quoted" : mode,
          target.prompt,
        );
        const result = await prepareWorkspaceFiveSAudit(f.c);
        expectUniqueReportCard(result);
        expect(f.mutate).not.toHaveBeenCalled();
        expect(result.ok, JSON.stringify(result)).toBe(ok);
      },
    );
  }
  it.each(["PACK", "pack", '"PACK"', "PACK."])(
    "uses an exact area code alias %s",
    async (variant) => {
      const f = fixture(startOp, { area: "PACK" });
      f.c.userTexts = [intents[startOp].replace(areaName, variant)];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["request", "card"] as const)(
    "accepts the exact shortened question option from %s",
    async (mode) => {
      const full =
        "A long 5S question: " +
        "Is the bench clear and ready for safe efficient work? ".repeat(4);
      const f = fixture(answerOp, { question: null });
      f.question.prompt = full;
      f.c.userTexts = ["Score a question in the Packing audit as 4"];
      const clarify = await prepareWorkspaceFiveSAudit(f.c);
      expect(clarify.ok).toBe(false);
      expectUniqueReportCard(clarify);
      const option =
        "questionCard" in clarify
          ? parseWorkspaceQuestionCard(clarify.questionCard)?.questions[0]
              ?.options[0]
          : undefined;
      expect(option?.label.endsWith("…")).toBe(true);
      if (!option) throw Error("Expected a shortened question option");
      f.c.proposal = proposal(answerOp, { question: option.value });
      f.c.userTexts =
        mode === "card"
          ? [
              "Score a question in the Packing audit as 4",
              "My answers: 1) Which question? → " + option.value,
            ]
          : [
              'Score the "' +
                option.value +
                '" question in the Packing audit as 4',
            ];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("does not interpret an exact no answer on its question card as a withdrawal", async () => {
    const f = fixture(answerOp, { answer: "no" });
    f.question.question_type = "yes_no";
    f.c.userTexts = [
      "Answer Cleanliness of benches in the Packing audit",
      "My answers: 1) What answer should be saved? → No",
    ];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    f.c.userTexts[1] = "My answers: 1) Confirm? → No";
    const cancelled = await prepareWorkspaceFiveSAudit(f.c);
    expect(cancelled.ok).toBe(false);
    expect("questionCard" in cancelled && cancelled.questionCard).toBeFalsy();
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe("Step 31 unique exact catalogue choices", () => {
  const long =
    "A detailed 5S catalogue label " +
    "with verified workplace controls ".repeat(6);
  const fields = [
    "standard",
    "area",
    "schedule",
    "target",
    "section",
    "finding",
    "assignee",
  ] as const;
  it.each(fields)(
    "accepts the actual shortened offered %s label",
    async (field) => {
      let f: ReturnType<typeof fixture>;
      let op: Op;
      let patch: DataRow;
      let request: string;
      switch (field) {
        case "standard":
          op = startOp;
          patch = { standard: null };
          request = "Start a 5S audit in Packing";
          f = fixture(op, patch);
          f.standard.display_name = long;
          break;
        case "area":
          op = startOp;
          patch = { area: null };
          request = "Start a 5S audit using Workplace 5S Standard";
          f = fixture(op, patch);
          f.area.name = long;
          break;
        case "schedule": {
          op = startOp;
          patch = { schedule: null };
          request =
            "Start the scheduled Workplace 5S Standard audit in Packing";
          f = fixture(op, patch);
          const id = randomUUID();
          f.tables.schedule_definitions!.push({
            id,
            organisation_id: f.org,
            activity_resource_id: f.standardId,
            title: long,
            unit_id: f.unitId,
          });
          f.tables.schedule_occurrences!.push({
            id: randomUUID(),
            organisation_id: f.org,
            schedule_definition_id: id,
            planned_local_date: "2026-12-20",
            planned_at: f.row.started_at,
            unit_id: f.unitId,
            site_unit_id: f.siteId,
            lifecycle_status: "open",
            completion_resource_id: null,
          });
          break;
        }
        case "target":
          op = completeOp;
          patch = { target: null };
          request = "Complete the 5S audit";
          f = fixture(op, patch);
          f.standard.display_name = long;
          break;
        case "section":
          op = findingOp;
          patch = { section: "unknown category" };
          request =
            "Record a finding in Packing audit under unknown category: " +
            observation;
          f = fixture(op, patch);
          f.tables.template_sections![0]!.title = long;
          break;
        case "finding":
          op = actionOp;
          patch = { question: null, finding: "unknown finding" };
          request =
            "Raise an action in Packing audit linked to unknown finding: " +
            [actionTitle, ownerName, dueDate].join("; ");
          f = fixture(op, patch);
          f.tables.five_s_audit_findings![0]!.observation = long;
          break;
        case "assignee":
          op = actionOp;
          patch = { assignee: null };
          request =
            "Raise an action in Packing audit for Cleanliness of benches: " +
            [actionTitle, "", dueDate].join("; ");
          f = fixture(op, patch);
          f.people[1]!.display_name = long;
          break;
      }
      f.c.userTexts = [request];
      const clarify = await prepareWorkspaceFiveSAudit(f.c);
      expectUniqueReportCard(clarify);
      expect(clarify.ok).toBe(false);
      const question =
        "questionCard" in clarify
          ? parseWorkspaceQuestionCard(clarify.questionCard)?.questions[0]
          : undefined;
      const option = question?.options.find((o) => o.label.endsWith("…"));
      expect(option, JSON.stringify(clarify)).toBeDefined();
      if (!question || !option) throw Error("Missing exact offered label");
      f.c.proposal = proposal(op, { ...patch, [field]: option.value });
      f.c.userTexts.push(
        "My answers: 1) " + question.prompt + " → " + option.value,
      );
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(result.ok, result.ok ? "prepared" : result.message).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );

  it("does not guess a generic link label identifying a question and a finding", async () => {
    const f = fixture(actionOp, { question: null, finding: null });
    f.question.prompt = "Existing finding";
    f.c.userTexts = [
      "Raise an action in Packing audit: " +
        [actionTitle, ownerName, dueDate].join("; "),
    ];
    const clarify = await prepareWorkspaceFiveSAudit(f.c);
    expect(clarify.ok).toBe(false);
    expectUniqueReportCard(clarify);
    f.c.proposal = proposal(actionOp, {
      question: null,
      finding: "Existing finding",
    });
    f.c.userTexts.push(
      "My answers: 1) Link this action to a question or finding. → Existing finding",
    );
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });

  it("does not resolve two colliding shortened question options", async () => {
    const f = fixture(answerOp, {
      question: long.slice(0, 159).trimEnd() + "…",
    });
    f.question.prompt = long + " variant A";
    f.tables.template_questions!.push({
      ...f.question,
      id: randomUUID(),
      prompt: long + " variant B",
      position: 2,
    });
    f.c.userTexts = [
      "Score a question in Packing audit as 4",
      "My answers: 1) Which question? → " + long.slice(0, 159).trimEnd() + "…",
    ];
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok).toBe(false);
    expectUniqueReportCard(result);
    expect(f.mutate).not.toHaveBeenCalled();
  });

  it.each(
    ops
      .filter((op) => op !== startOp)
      .flatMap((op) =>
        ["PACK", "pack", '"PACK"', "PACK."].map((alias) => ({ op, alias })),
      ),
  )(
    "resolves an exact audit area code for $op: $alias",
    async ({ op, alias }) => {
      const f = fixture(op, { target: "PACK" });
      f.c.userTexts = [
        intents[op].replace(
          areaName,
          alias.endsWith(".") ? '"' + alias + '"' : alias,
        ),
      ];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    "Start a 5S audit using “Workplace 5S Standard” in “Packing”",
    "Start a 5S audit using 'Workplace 5S Standard' in 'Packing'",
    "Start a 5S audit using Workplace  5S Standard in Packing",
    "Start a 5S audit in Packing using Workplace 5S Standard",
  ])("preserves an exact natural start request: %s", async (message) => {
    const f = fixture(startOp);
    f.c.userTexts = [message];
    expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe("5S natural request courtesy regressions", () => {
  const courteousRequests = [
    (request: string) =>
      "Could you " + request[0]!.toLowerCase() + request.slice(1) + "?",
    (request: string) =>
      "Could you please " + request[0]!.toLowerCase() + request.slice(1) + "?",
    (request: string) => request + " please",
    (request: string) => request + ", thanks",
    (request: string) => request + ". Thanks",
    (request: string) => request + ", thank you",
    (request: string) => request + "?",
  ];
  it.each(ops)("preserves natural polite request for %s", async (op) => {
    for (const polite of courteousRequests) {
      const f = fixture(op);
      const request = polite(intents[op]);
      f.c.userTexts = [request];
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(result.ok, request + ": " + JSON.stringify(result)).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it.each(ops)("recognises polite cancellation for %s", async (op) => {
    for (const phrase of cancelPhrases) {
      for (const mode of cancelModes) {
        const f = fixture(op);
        f.c.userTexts = cancelMessages(intents[op], phrase + " please.", mode);
        const result = await prepareWorkspaceFiveSAudit(f.c);
        expect(result.ok, JSON.stringify(result)).toBe(false);
        expect("questionCard" in result && result.questionCard).toBeFalsy();
        expect(f.mutate).not.toHaveBeenCalled();
      }
    }
  });
  it.each([
    "Parking please",
    "Packing?",
    "Packing thanks",
    "Packing thank you",
  ])(
    "preserves an exact full area name ending in courtesy or punctuation: %s",
    async (name) => {
      const f = fixture(startOp, { area: name });
      f.area.name = name;
      f.c.userTexts = [intents[startOp].replace(areaName, name)];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["Packing please", "Packing?", "Packing thanks"])(
    "does not strip quoted literal area names to a shorter model proposal: %s",
    async (name) => {
      const f = fixture(startOp);
      f.c.userTexts = [intents[startOp].replace(areaName, '"' + name + '"')];
      expect((await prepareWorkspaceFiveSAudit(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([" please", " thanks", ", thank you"])(
    "preserves courtesy inside supplied free content %s",
    async (suffix) => {
      const content = observation + suffix;
      const f = fixture(findingOp, { observation: content });
      f.c.userTexts = [intents[findingOp].replace(observation, content)];
      const result = await prepareWorkspaceFiveSAudit(f.c);
      expect(result.ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).toContain(content);
    },
  );
});

describe("5S original fixture wording comparison", () => {
  it.each([
    {
      op: startOp,
      request:
        "Could you start a 5S audit in Packing using " + standardName + "?",
    },
    { op: startOp, request: "Start the " + standardName + " audit in Packing" },
    {
      op: startOp,
      request: "Please start a 5S audit at Packing with " + standardName,
    },
    {
      op: completeOp,
      request: "Please complete the 5S audit in Packing, thank you",
    },
    {
      op: answerOp,
      request:
        "Could you score question " +
        questionName +
        " in the Packing audit as 4?",
    },
    {
      op: answerOp,
      request:
        "Could you score the question in the Packing audit " +
        questionName +
        " with 4?",
    },
    {
      op: findingOp,
      request: intents[findingOp].replace(
        "in the Packing audit",
        "on the Packing audit",
      ),
    },
    {
      op: actionOp,
      request: intents[actionOp].replace(
        "Raise an action",
        "Create a corrective action",
      ),
    },
  ])("prepares $request", async ({ op, request }) => {
    const f = fixture(op);
    f.c.userTexts = [request];
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe("5S literal-name and polite-content controls", () => {
  it.each(["Packing please", "Packing?", "Packing.", "Packing thanks"])(
    "does not shorten a real longer area name to a conflicting model proposal: %s",
    async (name) => {
      const f = fixture(startOp);
      const literalId = randomUUID();
      f.tables.organisation_units!.push({
        ...f.area,
        id: literalId,
        name,
        code: "LITERAL",
      });
      f.tables.five_s_standard_applicable_units!.push({
        id: randomUUID(),
        organisation_id: f.org,
        standard_id: f.standardId,
        unit_id: literalId,
      });
      scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, literalId] });
      f.c.userTexts = [intents[startOp].replace(areaName, name)];
      const conflict = await prepareWorkspaceFiveSAudit(f.c);
      expect(conflict.ok).toBe(false);
      f.c.proposal = proposal(startOp, { area: name });
      const selected = await prepareWorkspaceFiveSAudit(f.c);
      expect(selected.ok, JSON.stringify(selected)).toBe(true);
      expect(JSON.stringify(selected)).toContain(literalId);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("keeps the polite cancellation phrase when explicitly supplied as quoted content", async () => {
    const f = fixture(findingOp, { observation: "Cancel that please" });
    f.c.userTexts = [
      intents[findingOp].replace(observation, '"Cancel that please"'),
    ];
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(JSON.stringify(result)).toContain("Cancel that please");
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("keeps polite wording in a supplied linked finding/observation", async () => {
    const actual = observation + ", thanks";
    const f = fixture(findingOp, {
      observation: actual,
      question: questionName,
      section: sectionName,
    });
    f.c.userTexts = [
      intents[findingOp].replace(
        ": " + observation,
        " under " + sectionName + " for " + questionName + ": " + actual,
      ),
    ];
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(JSON.stringify(result)).toContain(actual);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

it("5S preserves polite words in an actual authored action title", async () => {
  const title = actionTitle + " please";
  const f = fixture(actionOp, { title });
  f.c.userTexts = [intents[actionOp].replace(actionTitle, title)];
  const result = await prepareWorkspaceFiveSAudit(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(JSON.stringify(result)).toContain(title);
  expect(f.mutate).not.toHaveBeenCalled();
});

describe("5S shared courtesy round 2", () => {
  const separators = [" ", ", ", ". ", "! ", "\n"];
  const requests = REQUEST_COURTESY_PHRASES.flatMap((courtesy) =>
    separators.flatMap((separator) => [
      (request: string) => courtesy + separator + request,
      (request: string) => request + separator + courtesy,
    ]),
  );
  it.each(ops)(
    "preserves all courtesy forms for %s",
    async (op) => {
      const failures: string[] = [];
      for (const transform of requests) {
        const f = fixture(op);
        const request = transform(intents[op]);
        f.c.userTexts = [request];
        const result = await prepareWorkspaceFiveSAudit(f.c);
        if (!result.ok) failures.push(request + ": " + JSON.stringify(result));
        expect(f.mutate).not.toHaveBeenCalled();
      }
      expect(failures).toEqual([]);
    },
    60000,
  );
  it.each(ops)(
    "all courtesy cancellations for %s",
    async (op) => {
      const failures: string[] = [];
      for (const phrase of cancelPhrases) {
        for (const courtesy of REQUEST_COURTESY_PHRASES) {
          for (const ending of [
            phrase + ", " + courtesy,
            courtesy + ", " + phrase,
          ]) {
            for (const mode of cancelModes) {
              const f = fixture(op);
              f.c.userTexts = cancelMessages(intents[op], ending, mode);
              const result = await prepareWorkspaceFiveSAudit(f.c);
              if (
                result.ok ||
                ("questionCard" in result && result.questionCard)
              )
                failures.push(
                  JSON.stringify(f.c.userTexts) + ": " + JSON.stringify(result),
                );
              expect(f.mutate).not.toHaveBeenCalled();
            }
          }
        }
      }
      expect(failures).toEqual([]);
    },
    60000,
  );
});

it.each(["Complete the Packing 5S audit", "Complete the Packing five S audit"])(
  "accepts %s",
  async (request) => {
    const f = fixture(completeOp);
    f.c.userTexts = [request];
    const result = await prepareWorkspaceFiveSAudit(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  },
);

it("does not interpret a real longer area with no audit as the compound audit noun", async () => {
  const f = fixture(completeOp);
  const literalId = randomUUID();
  f.tables.organisation_units!.push({
    ...f.area,
    id: literalId,
    name: "Packing 5S",
    code: "LITERAL",
  });
  scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, literalId] });
  f.c.userTexts = ["Complete the Packing 5S audit"];
  const result = await prepareWorkspaceFiveSAudit(f.c);
  expect(result.ok).toBe(false);
  expect(f.mutate).not.toHaveBeenCalled();
});
