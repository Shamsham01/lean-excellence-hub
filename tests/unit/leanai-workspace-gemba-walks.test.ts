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
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceGembaWalkProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceGembaWalk,
  applyWorkspaceGembaWalk,
} from "@/app/(platform)/platform/leanai/assistant/gemba-walk-plan";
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
  "start_gemba_walk",
  "upsert_gemba_walk_answer",
  "create_gemba_observation",
  "create_gemba_action",
  "complete_gemba_walk",
] as const;
type Op = (typeof ops)[number];
const [startOp, answerOp, observationOp, actionOp, completeOp] = ops;
const keys = {
  [startOp]: "gemba_walk_start",
  [answerOp]: "gemba_answer_upsert",
  [observationOp]: "gemba_observation_create",
  [actionOp]: "gemba_action_create",
  [completeOp]: "gemba_walk_complete",
} as const;
const definitionName = "Workplace Gemba Definition";
const areaName = "Packing";
const questionName = "Cleanliness of benches";
const sectionName = "Shine";
const observation = "Dust collected underneath the cabinet";
const actionTitle = "Clean beneath the cabinet";
const ownerName = "Jane Smith";
const dueDate = "2030-07-15";
const intents = {
  [startOp]: "Start a Gemba walk using Workplace Gemba Definition in Packing",
  [answerOp]:
    "Answer the Cleanliness of benches question in the Packing walk: Benches clean",
  [observationOp]:
    "Record an observation of type issue in the Packing walk: " + observation,
  [actionOp]:
    "Raise an action in the Packing walk for Cleanliness of benches: " +
    [actionTitle, ownerName, dueDate].join("; "),
  [completeOp]: "Complete the Packing walk",
};
function rawProposal(op: Op, patch: DataRow = {}) {
  const body =
    op === startOp
      ? { definition: definitionName, area: areaName, schedule: null }
      : op === answerOp
        ? {
            target: areaName,
            question: questionName,
            answer: "Benches clean",
            not_applicable: null,
          }
        : op === observationOp
          ? {
              target: areaName,
              observation,
              observation_type: "issue",
              section: null,
              question: null,
              severity: null,
              priority: null,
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
                observation: null,
              }
            : { target: areaName, summary: null };
  return {
    type: "gemba." + op,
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
        "five_s_audit_start",
        "five_s_answer_upsert",
        "five_s_finding_create",
        "five_s_action_create",
        "five_s_audit_complete",
        ...Object.values(keys),
      ].map((k) => [k, null]),
    ),
    [keys[op]]: { ...body, ...patch },
    why: "Prepare a Gemba walk operation",
  };
}
function proposal(op: Op, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw Error("Fixture proposal failed parsing");
  return parsed as WorkspaceGembaWalkProposal;
}

function fixture(op: Op, patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    other = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    definitionId = randomUUID(),
    versionId = randomUUID(),
    templateId = randomUUID(),
    templateVersionId = randomUUID(),
    sectionId = randomUUID(),
    questionId = randomUUID(),
    submissionId = randomUUID(),
    walkId = randomUUID(),
    observationId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Main site", code: "MAIN" }],
    locked: false,
  };
  const at = "2026-12-20T10:00:00Z";
  const row = {
    id: walkId,
    organisation_id: org,
    site_unit_id: siteId,
    unit_id: unitId,
    definition_version_id: versionId,
    submission_id: submissionId,
    schedule_occurrence_id: null as string | null,
    leader_membership_id: member,
    created_by_membership_id: member,
    status: "in_progress",
    started_at: at,
    created_at: at,
    updated_at: at,
    completed_at: null,
    summary_notes: null as string | null,
    definition_name_snapshot: null,
    template_version_number_snapshot: null,
    unit_name_snapshot: null,
    unit_code_snapshot: null,
  };
  const definition = {
    id: definitionId,
    organisation_id: org,
    template_id: templateId,
    display_name: definitionName,
    description: null,
    archived_at: null as string | null,
    visibility_scope: "site",
    updated_at: at,
  };
  const version = {
    id: versionId,
    organisation_id: org,
    definition_id: definitionId,
    template_version_id: templateVersionId,
    version_number: 1,
    status: "published",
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
    question_type: "long_text",
    prompt: questionName,
    position: 1,
    is_required: true,
    allows_not_applicable: false,
    help_text: null,
    options: { type: "direct" },
  };
  const observation = {
    id: observationId,
    organisation_id: org,
    walk_id: walkId,
    section_id: sectionId,
    question_id: questionId,
    observation_text: "Existing observation",
    observation_type: "issue",
    client_request_id: null,
    severity: null,
    priority: null,
    created_by_membership_id: member,
    created_at: at,
    linked_project_id: null,
  };
  const tables: Record<string, DataRow[]> = {
    gemba_walks: op === startOp ? [] : [row],
    gemba_definitions: [definition],
    gemba_definition_versions: [version],
    gemba_definition_applicable_units: [
      {
        id: randomUUID(),
        organisation_id: org,
        definition_id: definitionId,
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
    template_answers:
      op === completeOp
        ? [
            {
              id: randomUUID(),
              organisation_id: org,
              submission_id: submissionId,
              question_id: questionId,
              is_not_applicable: false,
              text_value: "Benches clean",
              number_value: null,
              date_value: null,
              json_value: null,
              created_at: at,
              updated_at: at,
            },
          ]
        : [],
    gemba_walk_observations: [observation],
    gemba_action_context: [],
    actions: [],
    action_assignees: [],
    gemba_evidence_links: [],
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
        tables.gemba_walks!.push({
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
      } else if (name === observationOp) {
        tables.gemba_walk_observations!.push({
          ...observation,
          id,
          section_id: args.target_section_id ?? null,
          question_id: args.target_question_id ?? null,
          observation_text: args.target_observation_text,
          observation_type: args.target_observation_type,
          client_request_id: args.target_client_request_id,
          severity: args.target_severity ?? null,
          priority: args.target_priority ?? null,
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
          source_resource_id: walkId,
          created_by_membership_id: member,
          due_at: args.target_due_at,
          idempotency_key:
            "gemba:" + member + ":" + args.target_idempotency_key,
          created_at: now,
          updated_at: now,
          action_number: "ACT-001",
        });
        tables.gemba_action_context!.push({
          id: randomUUID(),
          organisation_id: org,
          walk_id: walkId,
          action_id: id,
          section_id: args.target_section_id ?? null,
          question_id: args.target_question_id ?? null,
          observation_id: args.target_observation_id ?? null,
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
          summary_notes: args.target_summary_notes ?? null,
          definition_name_snapshot: definitionName,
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
              completion_resource_id: walkId,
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
    definitionId,
    versionId,
    templateVersionId,
    sectionId,
    questionId,
    submissionId,
    walkId,
    observationId,
    definition,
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
  const r = await prepareWorkspaceGembaWalk(f.c);
  if (!r.ok) throw Error(r.message);
  return r.gembaWalkPlan;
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

describe("Step 32 Gemba walk approvals", () => {
  it("does not embed E2E marker handling in the planner", () => {
    expect(
      readFileSync(
        "src/app/(platform)/platform/leanai/assistant/gemba-walk-plan.ts",
        "utf8",
      ),
    ).not.toContain("leanai-e2e-");
  });
  it("blocks required unanswered prompts but allows optional unanswered prompts", async () => {
    const f = fixture(completeOp);
    f.tables.template_answers!.length = 0;
    const refused = await prepareWorkspaceGembaWalk(f.c);
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain(questionName);
    f.question.is_required = false;
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toContain(questionName);
    expect(JSON.stringify(result)).toContain(
      "This will complete the Gemba walk. Completed walks cannot be edited.",
    );
  });
  it("requires org-wide submissions.create for both answers and completion", async () => {
    for (const op of [answerOp, completeOp]) {
      const f = fixture(op);
      orgScoped.mockResolvedValue(false);
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it("refuses archived definitions", async () => {
    const f = fixture(startOp);
    f.definition.archived_at = "2026-12-21T10:00:00Z";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("never infers observation type", async () => {
    const f = fixture(observationOp, { observation_type: null });
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("keeps the primary linked observation unchanged while updating an answer", async () => {
    const f = fixture(answerOp);
    f.tables.gemba_walk_observations![0]!.client_request_id = f.questionId;
    const r = await prepareWorkspaceGembaWalk(f.c);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).toMatch(/observation/i);
    const before = structuredClone(f.tables.gemba_walk_observations);
    expect((await applyWorkspaceGembaWalk(f.c, await prepare(f))).ok).toBe(
      true,
    );
    expect(f.tables.gemba_walk_observations).toEqual(before);
  });
  it("allows a whole-walk follow-up action", async () => {
    const f = fixture(actionOp, { question: null });
    f.c.userTexts = [
      "Raise an action in Packing Gemba walk: " +
        [actionTitle, ownerName, dueDate].join("; "),
    ];
    const result = await applyWorkspaceGembaWalk(f.c, await prepare(f));
    expect(result.ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledWith(
      actionOp,
      expect.objectContaining({
        target_question_id: null,
        target_observation_id: null,
        target_section_id: null,
      }),
    );
  });
  it("uses the saved completion summary", async () => {
    const summary = "Benches clean, storage organised";
    const f = fixture(completeOp, { summary });
    f.c.userTexts = ["Complete the Packing walk: " + summary];
    const p = await prepare(f);
    const result = await applyWorkspaceGembaWalk(f.c, p);
    expect(result).toMatchObject({
      ok: true,
      completionSummary: summary,
      label: definitionName + " · " + areaName,
    });
    expect(await applyWorkspaceGembaWalk(f.c, p)).toMatchObject({
      ok: true,
      completionSummary: summary,
    });
  });
  it("does not substitute Packing for Packing Line 1", async () => {
    const f = fixture(startOp, { area: "Packing Line 1" });
    const lineId = randomUUID();
    f.tables.organisation_units!.push({
      ...f.area,
      id: lineId,
      name: "Packing Line 1",
      code: "PACK1",
    });
    scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, lineId] });
    f.tables.gemba_definition_applicable_units!.push({
      id: randomUUID(),
      organisation_id: f.org,
      definition_id: f.definitionId,
      unit_id: lineId,
    });
    f.c.userTexts = [
      "Start a Gemba walk using " + definitionName + " in Packing",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.c.userTexts = [
      "Start a Gemba walk using " + definitionName + " in Packing Line 1",
    ];
    const p = await prepare(f);
    expect(p.unitId).toBe(lineId);
  });
  it("rejects a conflicting N/A and text proposal", async () => {
    const f = fixture(answerOp, {
      answer: "Benches clean",
      not_applicable: true,
    });
    f.question.allows_not_applicable = true;
    f.c.userTexts = [
      "Answer Cleanliness of benches in Packing walk N/A: Benches clean",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("compacts a large completed-answer snapshot within the signed limit", async () => {
    const f = fixture(completeOp);
    for (let i = 0; i < 250; i++) {
      const id = randomUUID();
      f.tables.template_questions!.push({
        ...f.question,
        id,
        position: i + 2,
        prompt: "Required prompt " + i + " " + "x".repeat(200),
      });
      f.tables.template_answers!.push({
        id: randomUUID(),
        organisation_id: f.org,
        submission_id: f.submissionId,
        question_id: id,
        is_not_applicable: false,
        text_value: "Complete",
        number_value: null,
        date_value: null,
        json_value: null,
        created_at: f.row.created_at,
        updated_at: f.row.updated_at,
      });
    }
    const plan = await prepare(f);
    expect(Buffer.byteLength(JSON.stringify(plan), "utf8")).toBeLessThanOrEqual(
      36000,
    );
    expect((await applyWorkspaceGembaWalk(f.c, plan)).ok).toBe(true);
  });
  it("denies answer to another member's submission with only self read grant", async () => {
    const f = fixture(answerOp);
    f.submission.created_by_membership_id = f.other;
    orgScoped.mockImplementation(
      async (name: string) => name !== "submissions.read",
    );
    scoped.mockImplementation(
      async (name: string, unit: string | null, membership: string | null) =>
        name === "submissions.read"
          ? unit === null && membership === f.member
          : true,
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("accepts single-quoted supplied text with other verbs and negations", async () => {
    const observation = "Do not complete the walk yet.";
    const f = fixture(observationOp, { observation });
    f.c.userTexts = [
      "Record an issue observation in the Packing walk: '" + observation + "'",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it("honours a withdrawal after a newline in the same request", async () => {
    const f = fixture(completeOp);
    f.c.userTexts = ["Complete the Packing walk\nActually, don't complete it"];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("does not treat a negated follow-up request as summary content", async () => {
    const summary = "We don't want to complete it";
    const f = fixture(completeOp, { summary });
    f.c.userTexts = ["Complete the Packing walk", summary];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("honours an actually leave it withdrawal", async () => {
    const f = fixture(completeOp);
    f.c.userTexts.push("Actually, leave it");
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it.each(["Cancel", "Never mind", "Actually, leave it", "No"])(
    "honours the Question Card withdrawal %s",
    async (reply) => {
      const f = fixture(completeOp);
      f.c.userTexts = [
        "Complete the Packing walk",
        "My answers: 1) Confirm the walk? → " + reply,
      ];
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("accepts No as the actual Question Card answer", async () => {
    const f = fixture(answerOp, { answer: "No" });
    f.c.userTexts = [
      "Answer Cleanliness of benches in Packing walk",
      "My answers: 1) What answer should be saved? → No",
    ];
    const p = await prepare(f);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.tables.template_answers![0]).toHaveProperty("text_value", "No");
  });
  it.each([
    { messages: ["Complete the Packing Line 1 walk"] },
    {
      messages: [
        "Complete the Packing walk",
        "My answers: 1) Which Gemba walk? → Packing Line 1",
      ],
    },
    { messages: ["Complete the Packing and Packing Line 1 walks"] },
  ])(
    "never substitutes a shorter area with an existing walk (%j)",
    async ({ messages }) => {
      const f = fixture(completeOp);
      const lineId = randomUUID();
      f.tables.organisation_units!.push({
        ...f.area,
        id: lineId,
        name: "Packing Line 1",
        code: "PACK1",
      });
      scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, lineId] });
      f.c.userTexts = messages;
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("never substitutes a shorter active definition for an archived one", async () => {
    const f = fixture(startOp);
    f.tables.gemba_definitions!.push({
      ...f.definition,
      id: randomUUID(),
      display_name: definitionName + " Old",
      archived_at: "2026-12-21T10:00:00Z",
    });
    f.c.userTexts = [
      "Start a Gemba walk using " + definitionName + " Old in Packing",
    ];
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toMatch(/archived/i);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("does not choose a shorter start area even when the longer area is inactive", async () => {
    const f = fixture(startOp);
    const lineId = randomUUID();
    f.tables.organisation_units!.push({
      ...f.area,
      id: lineId,
      name: "Packing Line 1",
      code: "PACK1",
      status: "inactive",
    });
    scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, lineId] });
    f.c.userTexts = [
      "Start a Gemba walk using " + definitionName + " in Packing Line 1",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("intersects the definition and area instead of selecting by one alone", async () => {
    const f = fixture(completeOp);
    f.tables.gemba_definitions!.push({
      ...f.definition,
      id: randomUUID(),
      display_name: "Other Definition",
    });
    f.c.userTexts = ["Complete the Other Definition walk in Packing"];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.c.userTexts = ["Complete the " + definitionName + " walk in Packing"];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it("does not interpret a generated Question Card prompt as a withdrawal or a selector", async () => {
    const f = fixture(completeOp);
    f.c.userTexts = [
      "Complete the Packing walk",
      "My answers: 1) Cancel the Packing Line 1 walk? → Packing",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it("does not accept No as a walk selector even in an answer proposal", async () => {
    const f = fixture(answerOp, { answer: "No" });
    f.c.userTexts = [
      "Answer Cleanliness of benches in Packing walk",
      "My answers: 1) Which Gemba walk? → No",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it.each(ops)(
    "strictly parses %s and rejects unknown/mixed payloads",
    (op) => {
      expect(parseWorkspaceRecordProposal(rawProposal(op))?.type).toBe(
        "gemba." + op,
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
      [observationOp, { observation: "a".repeat(2001) }],
      [observationOp, { observation_type: "bogus" }],
      [observationOp, { severity: "a".repeat(101) }],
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
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
    const expected: Record<Op, DataRow> = {
      [startOp]: {
        target_definition_id: f.definitionId,
        target_unit_id: f.unitId,
        target_schedule_occurrence_id: null,
      },
      [answerOp]: {
        target_walk_id: f.walkId,
        target_question_id: f.questionId,
        target_is_not_applicable: false,
        target_text_value: "Benches clean",
        target_number_value: null,
        target_date_value: null,
        target_json_value: null,
      },
      [observationOp]: {
        target_walk_id: f.walkId,
        target_observation_text: observation,
        target_section_id: null,
        target_question_id: null,
        target_severity: null,
        target_priority: null,
        target_observation_type: "issue",
        target_client_request_id: expect.any(String),
      },
      [actionOp]: {
        target_title: actionTitle,
        target_walk_id: f.walkId,
        target_assignee_membership_id: f.other,
        target_due_at: "2030-07-15T11:00:00.000Z",
        target_idempotency_key: expect.any(String),
        target_section_id: f.sectionId,
        target_question_id: f.questionId,
        target_observation_id: null,
        target_description: null,
        target_priority: "normal",
      },
      [completeOp]: { target_walk_id: f.walkId, target_summary_notes: null },
    };
    expect(f.mutate).toHaveBeenCalledWith(op, expected[op]);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(ops)(
    "rejects site, billing and module entitlement violations for %s",
    async (op) => {
      const f = fixture(op);
      entitlement.mockResolvedValue({ ok: false, error: "No entitlement" });
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      entitlement.mockResolvedValue({ ok: true });
      f.billing.length = 0;
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: true,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      trial.mockResolvedValue({
        active: true,
        readOnly: false,
        status: "provisioned",
        expiresAt: "2099-01-01",
      });
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
      f.c.site = {
        mode: "all",
        sites: f.c.site.sites,
        locked: false,
      } as ActiveSiteContext;
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(ops)(
    "rechecks permission and entitlement at approval for %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      scoped.mockResolvedValue(false);
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
      scoped.mockResolvedValue(true);
      entitlement.mockResolvedValue({ ok: false, error: "No entitlement" });
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([answerOp, observationOp, actionOp, completeOp])(
    "refuses non-active walks for %s",
    async (op) => {
      const f = fixture(op);
      for (const status of ["draft", "completed", "cancelled"]) {
        f.row.status = status;
        expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      }
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([answerOp, observationOp, actionOp, completeOp])(
    "refuses cross-site, org and null-site walks for %s",
    async (op) => {
      const f = fixture(op);
      for (const site of [null, randomUUID()]) {
        Object.assign(f.row, { site_unit_id: site });
        expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      }
      f.row.site_unit_id = f.siteId;
      f.row.organisation_id = randomUUID();
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    },
  );
  it("checks start published version and area applicability; supports organisation visibility", async () => {
    const f = fixture(startOp);
    f.version.status = "draft";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.version.status = "archived";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.version.status = "published";
    f.area.status = "inactive";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.area.status = "active";
    f.tables.gemba_definition_applicable_units!.length = 0;
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.definition.visibility_scope = "org";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it("requires confirmation before starting a separate in-progress walk", async () => {
    const f = fixture(startOp);
    f.tables.gemba_walks!.push(f.row);
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("uses a pinned older definition version, not a newly published version", async () => {
    const f = fixture(answerOp);
    f.tables.gemba_definition_versions!.push({
      ...f.version,
      id: randomUUID(),
      version_number: 2,
      template_version_id: randomUUID(),
    });
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it.each([answerOp, completeOp])(
    "fails closed on unreadable submission or answer data for %s",
    async (op) => {
      const f = fixture(op);
      f.tables.template_submissions!.length = 0;
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      f.tables.template_submissions!.push(f.submission);
      f.faults.add("template_answers");
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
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
      "Answer Cleanliness of benches in the Packing walk: Benches clean",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    f.question.question_type = "date";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("allows N/A only when the question permits it", async () => {
    const f = fixture(answerOp, { answer: null, not_applicable: true });
    f.c.userTexts = [
      "Mark the Cleanliness of benches question in the Packing walk N/A",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.question.allows_not_applicable = true;
    const p = await prepare(f);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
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
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    permission.mockResolvedValue(true);
    scoped.mockImplementation(
      async (name: string) => name !== "actions.assign",
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    scoped.mockResolvedValue(true);
    f.people[1]!.status = "inactive";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it.each([
    [startOp, "I don't want to start a Gemba walk"],
    [startOp, "We shouldn’t start another walk"],
    [startOp, "Is it possible to start a Gemba walk?"],
    [startOp, "Start a Gemba walk when the shift ends"],
    [observationOp, "I don't need you to record a observation"],
    [completeOp, "Don't complete the Packing walk"],
    [completeOp, "I do not want you to complete it"],
    [completeOp, "Please do not, under any circumstances, complete this walk"],
    [completeOp, "Did we complete the Packing walk?"],
    [completeOp, "Suppose we complete the Packing walk"],
    [completeOp, "What if we complete the Packing walk?"],
    [completeOp, "How do I complete the Packing walk?"],
    [completeOp, "Complete the Packing walk if every question is answered"],
    [completeOp, "Complete the Packing walk. Don't complete it actually"],
  ] as const)(
    "refuses negated, informational or conditional request %s %s",
    async (op, request) => {
      const f = fixture(op);
      f.c.userTexts = [request];
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("accepts user observation including other action words and punctuation follow-up", async () => {
    const content =
      "The team did not close the cabinet, and we should complete the walk later";
    const f = fixture(observationOp, { observation: content });
    f.c.userTexts = [
      "Record an observation of type issue in the Packing walk: " + content,
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    f.c.userTexts = [
      "Record an observation of type issue in the Packing walk",
      content + ".",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    f.c.userTexts.push("Never mind");
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("accepts polite intent with area-only reference and refuses several actions", async () => {
    const f = fixture(completeOp);
    f.c.userTexts = ["Could you please complete the Packing one?"];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    const g = fixture(observationOp);
    g.c.userTexts = [
      "Record this observation as an issue and raise an action in the Packing walk: " +
        observation,
    ];
    const r = await prepareWorkspaceGembaWalk(g.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("gemba_walk_action");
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
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it.each([answerOp, observationOp, actionOp, completeOp])(
    "rejects stale walk before %s",
    async (op) => {
      const f = fixture(op),
        p = await prepare(f);
      f.row.updated_at = new Date().toISOString();
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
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
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("requires correct unit read/perform permissions; self applies only to actual walkor", async () => {
    const f = fixture(answerOp);
    scoped.mockImplementation(
      async (name: string, unit: string | null, membership: string | null) =>
        ["gemba.read", "gemba.walk.perform", "submissions.read"].includes(
          name,
        ) &&
        unit === null &&
        membership === f.member,
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    f.row.leader_membership_id = f.other;
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    scoped.mockImplementation(
      async (name: string, unit: string) =>
        name === "gemba.walk.review" && unit === f.unitId,
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    scoped.mockImplementation(
      async (name: string, unit: string) =>
        (name === "submissions.read" && unit === null) ||
        (["gemba.read", "gemba.walk.perform"].includes(name) &&
          unit === f.unitId),
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    permission.mockResolvedValue(false);
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("requires both action and walk entitlement", async () => {
    const f = fixture(actionOp);
    entitlement.mockImplementation(async (name: string) =>
      name === "actions"
        ? { ok: false, error: "No actions entitlement" }
        : { ok: true },
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses a observation tied to a question in another definition version", async () => {
    const f = fixture(observationOp, { question: questionName });
    f.c.userTexts = [
      "Record an observation of type issue in Packing walk for " +
        questionName +
        ": " +
        observation,
    ];
    f.question.template_version_id = randomUUID();
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("refuses a duplicate observation and action linked to another walk", async () => {
    const f = fixture(observationOp);
    f.tables.gemba_walk_observations!.push({
      ...f.tables.gemba_walk_observations![0]!,
      id: randomUUID(),
      observation_text: observation,
      section_id: null,
      question_id: null,
    });
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    const g = fixture(actionOp, {
      question: null,
      observation: "Existing observation",
    });
    g.c.userTexts = [
      "Raise an action in the Packing walk linked to Existing observation: " +
        [actionTitle, ownerName, dueDate].join("; "),
    ];
    g.tables.gemba_walk_observations![0]!.walk_id = randomUUID();
    expect((await prepareWorkspaceGembaWalk(g.c)).ok).toBe(false);
  });
  it("refuses completion with missing or non-open schedule occurrence", async () => {
    const f = fixture(completeOp);
    const occurrenceId = randomUUID(),
      definitionId = randomUUID();
    f.row.schedule_occurrence_id = occurrenceId;
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.tables.schedule_definitions!.push({
      id: definitionId,
      organisation_id: f.org,
      activity_resource_id: f.definitionId,
      title: "Weekly walk",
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
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    f.tables.schedule_occurrences![0]!.lifecycle_status = "open";
    const p = await prepare(f);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.tables.schedule_occurrences![0]).toMatchObject({
      lifecycle_status: "completed",
      completion_resource_id: f.walkId,
    });
  });
  it("refuses non-grounded answer and generated question card text", async () => {
    const f = fixture(answerOp);
    f.c.userTexts = [
      "Answer Cleanliness of benches in Packing walk",
      "My answers: 1) Benches clean? → Different answer",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("requires a unique offered walk when two in progress have the same area", async () => {
    const f = fixture(completeOp);
    f.tables.gemba_walks!.push({
      ...f.row,
      id: randomUUID(),
      started_at: "2026-12-20T11:00:00Z",
    });
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
  });
  it("starts only a selected open occurrence matching the chosen area's definition and unit", async () => {
    const schedule = "Weekly walk";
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
      activity_resource_id: f.definitionId,
      title: schedule,
      unit_id: f.unitId,
    };
    f.tables.schedule_definitions!.push(definition);
    f.tables.schedule_occurrences!.push(occurrence);
    f.c.userTexts = [
      "Start the scheduled Workplace Gemba Definition walk in Packing: Weekly walk",
    ];
    occurrence.lifecycle_status = "cancelled";
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    occurrence.lifecycle_status = "open";
    occurrence.unit_id = randomUUID();
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    occurrence.unit_id = f.unitId;
    definition.activity_resource_id = randomUUID();
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
    definition.activity_resource_id = f.definitionId;
    const p = await prepare(f);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.mutate).toHaveBeenCalledWith(startOp, {
      target_definition_id: f.definitionId,
      target_unit_id: f.unitId,
      target_schedule_occurrence_id: occurrenceId,
    });
  });
  it("warns when start grants do not include readable submissions", async () => {
    const f = fixture(startOp);
    scoped.mockImplementation(
      async (name: string) => name !== "submissions.read",
    );
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toMatch(/(answer|complete|submission)/i);
  });
  it("can confirm a separate walk with a question card and refuses the unconfirmed duplicate", async () => {
    const f = fixture(startOp);
    f.tables.gemba_walks!.push(f.row);
    const r = await prepareWorkspaceGembaWalk(f.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("Start a separate walk");
    f.c.userTexts.push(
      "My answers: 1) Start a separate walk? → Start a separate walk",
    );
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
  });
  it("stale answer does not write even when walk timestamps are unchanged", async () => {
    const f = fixture(answerOp),
      p = await prepare(f);
    f.tables.template_answers!.push({
      id: randomUUID(),
      organisation_id: f.org,
      submission_id: f.submissionId,
      question_id: f.questionId,
      is_not_applicable: false,
      number_value: null,
      text_value: "Benches clean",
      date_value: null,
      json_value: null,
      created_at: f.row.created_at,
      updated_at: f.row.updated_at,
    });
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses stale completion after related evidence changes", async () => {
    const f = fixture(completeOp),
      p = await prepare(f);
    f.tables.gemba_evidence_links!.push({
      id: randomUUID(),
      organisation_id: f.org,
      walk_id: f.walkId,
      section_id: f.sectionId,
      question_id: f.questionId,
      observation_id: null,
      created_at: f.row.created_at,
      attachment_id: randomUUID(),
    });
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses a stale start after another definition version becomes latest", async () => {
    const f = fixture(startOp),
      p = await prepare(f);
    f.tables.gemba_definition_versions!.push({
      ...f.version,
      id: randomUUID(),
      version_number: 2,
    });
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("refuses matching walk changes when approval moves to another site", async () => {
    const f = fixture(completeOp),
      p = await prepare(f);
    f.c.site = { ...f.c.site, activeSiteId: randomUUID() } as ActiveSiteContext;
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("accepts “No” as follow-up answer rather than withdrawal", async () => {
    const f = fixture(answerOp, { answer: "No" });
    f.question.question_type = "long_text";
    f.c.userTexts = ["Answer Cleanliness of benches in Packing walk", "No"];
    const p = await prepare(f);
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
    expect(f.tables.template_answers![0]).toHaveProperty("text_value", "No");
  });
  it("allows user to preserve other fields while changing just one answer", async () => {
    const f = fixture(answerOp);
    f.c.userTexts = [
      "Change the answer for Cleanliness of benches question in Packing walk to Benches clean and don't change anything else",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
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
      "Answer Cleanliness of benches and Tools stored properly in the Packing walk: Benches clean",
    ];
    const r = await prepareWorkspaceGembaWalk(f.c);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("gemba_walk_question");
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
      expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(false);
      expect(f.mutate).toHaveBeenCalledTimes(1);
    },
  );
  it("recovers the original approved start even when a later definition version is now published", async () => {
    const f = fixture(startOp),
      p = await prepare(f),
      original = f.mutate.getMockImplementation()!;
    f.mutate.mockImplementationOnce(async (name, args) => {
      await original(name, args);
      f.version.status = "archived";
      f.tables.gemba_definition_versions!.push({
        ...f.version,
        id: randomUUID(),
        version_number: 2,
        status: "published",
      });
      return { data: null, error: { message: "response lost" } };
    });
    expect((await applyWorkspaceGembaWalk(f.c, p)).ok).toBe(true);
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
    const token = signWorkspaceApproval(binding, { gembaWalkPlan: p })!;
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

// Required regressions for exact name slots and withdrawals.
describe("Step 32 generated name and withdrawal matrix", () => {
  const targets = [
    [startOp, definitionName, "Which Gemba definition?"],
    [startOp, areaName, "Which active area?"],
    [answerOp, questionName, "Which Gemba question?"],
    [completeOp, areaName, "Which Gemba walk?"],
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
        (op === completeOp && mode === "request" && value === name + " Gemba"
          ? "Complete the Gemba walk in " + name
          : intents[op]
        ).replace(/"/g, ""),
        name,
        value,
        // A period within the question slot is quoted, so the control
        // doesn't inadvertently create a sentence boundary mid-request.
        op === answerOp && mode === "request" && value === name + "."
          ? "quoted"
          : mode,
        prompt,
      );
      f.c.userTexts = messages;
      const result = await prepareWorkspaceGembaWalk(f.c);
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
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(f.mutate).not.toHaveBeenCalled();
      expectUniqueReportCard(result);
      expect(result.ok).toBe(false);
      expect("questionCard" in result && result.questionCard).toBeFalsy();
    },
  );

  it.each(cancelPhrases)(
    "report quoted supplied content %s",
    async (phrase) => {
      const f = fixture(observationOp, { observation: phrase });
      const messages = [
        "Record an issue observation in the Packing walk: " +
          '"' +
          phrase +
          '"',
      ];
      f.c.userTexts = messages;
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(f.mutate).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
    },
  );
});

// Generate positive controls independently of the negative matrix, including
// optional named links and scheduled starts instead of just the five defaults.
describe("Step 32 valid exact slots", () => {
  type ValidTarget = {
    op: Op;
    field: string;
    name: string;
    prompt: string;
    request: string;
    setup?: (f: ReturnType<typeof fixture>) => void;
    patch?: DataRow;
  };
  const targets: ValidTarget[] = [
    {
      op: startOp,
      field: "definition",
      name: definitionName,
      prompt: "Which Gemba definition?",
      request: "Start a Gemba walk using {name} in Packing",
    },
    {
      op: startOp,
      field: "area",
      name: areaName,
      prompt: "Which active applicable area?",
      request: "Start a Gemba walk using Workplace Gemba Definition in {name}",
    },
    {
      op: startOp,
      field: "schedule",
      name: "Weekly walk",
      prompt: "Which open scheduled occurrence?",
      request:
        "Start the scheduled Workplace Gemba Definition walk in Packing: {name}",
      setup(f) {
        const id = randomUUID();
        f.tables.schedule_definitions!.push({
          id,
          organisation_id: f.org,
          activity_resource_id: f.definitionId,
          title: "Weekly walk",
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
      },
    },
    {
      op: answerOp,
      field: "target",
      name: areaName,
      prompt: "Which Gemba walk?",
      request:
        "Answer the Cleanliness of benches question in the {name} walk: Benches clean",
    },
    {
      op: answerOp,
      field: "question",
      name: questionName,
      prompt: "Which question?",
      request: "Answer the {name} question in the Packing walk: Benches clean",
    },
    {
      op: observationOp,
      field: "target",
      name: areaName,
      prompt: "Which Gemba walk?",
      request: "Record an issue observation in the {name} walk: " + observation,
    },
    {
      op: observationOp,
      field: "section",
      name: sectionName,
      prompt: "Which category?",
      request:
        "Record an issue observation in the Packing walk under {name}: " +
        observation,
    },
    {
      op: observationOp,
      field: "question",
      name: questionName,
      prompt: "Which question?",
      request:
        "Record an issue observation in the Packing walk for {name}: " +
        observation,
    },
    {
      op: actionOp,
      field: "target",
      name: areaName,
      prompt: "Which Gemba walk?",
      request:
        "Raise an action in the {name} walk for Cleanliness of benches: " +
        [actionTitle, ownerName, dueDate].join("; "),
    },
    {
      op: actionOp,
      field: "question",
      name: questionName,
      prompt: "Which question?",
      request:
        "Raise an action in the Packing walk for {name}: " +
        [actionTitle, ownerName, dueDate].join("; "),
    },
    {
      op: actionOp,
      field: "section",
      name: sectionName,
      prompt: "Which category?",
      request:
        "Raise an action in the Packing walk under {name}: " +
        [actionTitle, ownerName, dueDate].join("; "),
      patch: { question: null },
    },
    {
      op: actionOp,
      field: "observation",
      name: "Existing observation",
      prompt: "Which observation?",
      request:
        "Raise an action in the Packing walk linked to {name}: " +
        [actionTitle, ownerName, dueDate].join("; "),
      patch: { question: null },
    },
    {
      op: actionOp,
      field: "assignee",
      name: ownerName,
      prompt: "Who should own the action?",
      request:
        "Raise an action in the Packing walk for Cleanliness of benches: " +
        [actionTitle, "{name}", dueDate].join("; "),
    },
    {
      op: completeOp,
      field: "target",
      name: areaName,
      prompt: "Which Gemba walk?",
      request: "Complete the Gemba walk in {name}",
    },
  ];
  const valid = targets.flatMap((target) => [
    { target, variant: target.name, card: false },
    { target, variant: target.name.toUpperCase(), card: false },
    { target, variant: target.name.toLowerCase(), card: false },
    { target, variant: '"' + target.name + '"', card: false },
    { target, variant: '"' + target.name + '."', card: false },
    { target, variant: target.name, card: true },
  ]);
  it.each(valid)(
    "accepts $target.op $target.field $variant (card=$card)",
    async ({ target, variant, card }) => {
      const { op, field, name, prompt, request, setup, patch } = target;
      const f = fixture(op, { ...patch, [field]: name });
      setup?.(f);
      f.c.userTexts = card
        ? [
            request.replace("{name}", ""),
            "My answers: 1) " + prompt + " → " + variant,
          ]
        : [request.replace("{name}", variant)];
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
      expectUniqueReportCard(result);
    },
  );

  it.each(targets)(
    "resolves the actual shortened offered label for $op $field",
    async ({ op, field, prompt, patch, request, setup }) => {
      const name =
        "A long operational name with an internal in Packing clause " +
        "x".repeat(140);
      const f = fixture(op, { ...patch, [field]: null });
      setup?.(f);
      if (field === "question") f.question.prompt = name;
      else if (field === "observation")
        f.tables.gemba_walk_observations![0]!.observation_text = name;
      else if (field === "definition" || field === "target")
        f.definition.display_name = name;
      else if (field === "area") f.area.name = name;
      else if (field === "section")
        f.tables.template_sections![0]!.title = name;
      else if (field === "schedule")
        f.tables.schedule_definitions![0]!.title = name;
      else if (field === "assignee") {
        f.people[1]!.display_name = name;
        actionContext.mockResolvedValue({
          assignablePeople: f.people.map((p) => ({ ...p, avatar_url: null })),
          labels: [],
          currentMembershipId: f.member,
          canAssign: true,
          canManageLabels: true,
        });
      }
      // Ask with an unresolved selector, then pick the actual offered label.
      f.c.userTexts = [request.replace("{name}", "Unresolved selection")];
      const missing = await prepareWorkspaceGembaWalk(f.c);
      expect(missing.ok).toBe(false);
      if (!("questionCard" in missing) || !missing.questionCard)
        throw Error(JSON.stringify(missing));
      expectUniqueReportCard(missing);
      const label = missing.questionCard.questions[0]!.options.find((o) =>
        o.label.endsWith("…"),
      )?.label;
      if (!label) throw Error(JSON.stringify(missing));
      f.c.proposal = proposal(op, { ...patch, [field]: label });
      f.c.userTexts.push("My answers: 1) " + prompt + " → " + label);
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      // The same exact offered label also works if written in the request.
      f.c.userTexts = [request.replace("{name}", '"' + label + '"')];
      const repeated = await prepareWorkspaceGembaWalk(f.c);
      expect(repeated.ok, JSON.stringify(repeated)).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      op: completeOp,
      patch: {},
      request: "Complete the Gemba walk in Packing: North",
    },
    {
      op: completeOp,
      patch: {},
      request: "Complete the Packing walk North walk",
    },
    {
      op: observationOp,
      patch: { question: questionName },
      request:
        "Record an issue observation in the Packing walk for " +
        questionName +
        ": North: " +
        observation,
    },
    {
      op: observationOp,
      patch: { section: sectionName },
      request:
        "Record an issue observation in the Packing walk under " +
        sectionName +
        ": North: " +
        observation,
    },
  ])(
    "refuses the complete unknown name slot in $request",
    async ({ op, patch, request }) => {
      const f = fixture(op, patch);
      f.c.userTexts = [request];
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );

  it("handles quote-protected grammar delimiters and question punctuation", async () => {
    const name = "Is everything in its place, ready for work?";
    const f = fixture(answerOp, { question: name });
    f.question.prompt = name;
    f.c.userTexts = [
      'Answer the "' + name + '" question in the Packing walk: Benches clean',
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    f.c.userTexts = [
      "Answer the " + name + " question in the Packing walk: Benches clean",
    ];
    expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe("Gemba natural request courtesy regressions", () => {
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
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(result.ok, request + ": " + JSON.stringify(result)).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    }
  });
  it.each(ops)("recognises polite cancellation for %s", async (op) => {
    for (const phrase of cancelPhrases) {
      for (const mode of cancelModes) {
        const f = fixture(op);
        f.c.userTexts = cancelMessages(intents[op], phrase + " please.", mode);
        const result = await prepareWorkspaceGembaWalk(f.c);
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
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each(["Packing please", "Packing?", "Packing thanks"])(
    "does not strip quoted literal area names to a shorter model proposal: %s",
    async (name) => {
      const f = fixture(startOp);
      f.c.userTexts = [intents[startOp].replace(areaName, '"' + name + '"')];
      expect((await prepareWorkspaceGembaWalk(f.c)).ok).toBe(false);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it.each([" please", " thanks", ", thank you"])(
    "preserves courtesy inside supplied free content %s",
    async (suffix) => {
      const content = observation + suffix;
      const f = fixture(observationOp, { observation: content });
      f.c.userTexts = [intents[observationOp].replace(observation, content)];
      const result = await prepareWorkspaceGembaWalk(f.c);
      expect(result.ok).toBe(true);
      expect(f.mutate).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).toContain(content);
    },
  );
});

describe("Gemba original fixture wording comparison", () => {
  it.each([
    {
      op: startOp,
      request:
        "Could you start a Gemba walk in Packing using " + definitionName + "?",
    },
    {
      op: startOp,
      request: "Start the " + definitionName + " walk in Packing",
    },
    {
      op: startOp,
      request: "Please start a Gemba walk at Packing with " + definitionName,
    },
    {
      op: completeOp,
      request: "Please complete the Gemba walk in Packing, thank you",
    },
    {
      op: answerOp,
      request:
        "Could you answer question " +
        questionName +
        " in the Packing walk : Benches clean?",
    },
    {
      op: answerOp,
      request:
        "Could you answer the question in the Packing walk " +
        questionName +
        " with Benches clean?",
    },
    {
      op: observationOp,
      request: intents[observationOp].replace(
        "in the Packing walk",
        "on the Packing walk",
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
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe("Gemba literal-name and polite-content controls", () => {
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
      f.tables.gemba_definition_applicable_units!.push({
        id: randomUUID(),
        organisation_id: f.org,
        definition_id: f.definitionId,
        unit_id: literalId,
      });
      scope.mockResolvedValue({ unitIds: [f.siteId, f.unitId, literalId] });
      f.c.userTexts = [intents[startOp].replace(areaName, name)];
      const conflict = await prepareWorkspaceGembaWalk(f.c);
      expect(conflict.ok).toBe(false);
      f.c.proposal = proposal(startOp, { area: name });
      const selected = await prepareWorkspaceGembaWalk(f.c);
      expect(selected.ok, JSON.stringify(selected)).toBe(true);
      expect(JSON.stringify(selected)).toContain(literalId);
      expect(f.mutate).not.toHaveBeenCalled();
    },
  );
  it("keeps the polite cancellation phrase when explicitly supplied as quoted content", async () => {
    const f = fixture(observationOp, { observation: "Cancel that please" });
    f.c.userTexts = [
      intents[observationOp].replace(observation, '"Cancel that please"'),
    ];
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(JSON.stringify(result)).toContain("Cancel that please");
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it("keeps polite wording in a supplied linked finding/observation", async () => {
    const actual = observation + ", thanks";
    const f = fixture(observationOp, {
      observation: actual,
      question: questionName,
      section: sectionName,
    });
    f.c.userTexts = [
      intents[observationOp].replace(
        ": " + observation,
        " under " + sectionName + " for " + questionName + ": " + actual,
      ),
    ];
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(JSON.stringify(result)).toContain(actual);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

it("Gemba preserves polite words in an actual authored action title", async () => {
  const title = actionTitle + " please";
  const f = fixture(actionOp, { title });
  f.c.userTexts = [intents[actionOp].replace(actionTitle, title)];
  const result = await prepareWorkspaceGembaWalk(f.c);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(JSON.stringify(result)).toContain(title);
  expect(f.mutate).not.toHaveBeenCalled();
});

describe("Gemba shared courtesy round 2", () => {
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
        const result = await prepareWorkspaceGembaWalk(f.c);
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
              const result = await prepareWorkspaceGembaWalk(f.c);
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

describe("Gemba compound walk completion grammar", () => {
  it.each([
    "Complete the Packing Gemba walk",
    "Complete the Packing Gemba walk with summary Follow-up action agreed",
    "Finish the Packing Gemba walk",
    "Complete Packing Gemba walk",
    "Complete the Gemba walk for Packing",
  ])("accepts %s", async (request) => {
    const f = fixture(completeOp, {
      summary: request.includes("summary") ? "Follow-up action agreed" : null,
    });
    f.c.userTexts = [request];
    const result = await prepareWorkspaceGembaWalk(f.c);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});
