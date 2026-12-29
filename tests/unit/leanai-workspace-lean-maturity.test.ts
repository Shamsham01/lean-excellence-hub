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
import { LEH_OPERATIONAL_EXCELLENCE_STANDARD } from "@/modules/maturity/templates/leh-operational-excellence-standard";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  parseWorkspaceRecordProposal,
  type WorkspaceLeanMaturityProposal,
} from "@/platform/ai/workspace-interactive";
import {
  prepareWorkspaceLeanMaturity,
  maturityNames,
  maturityIntent,
  maturityModuleText,
  otherMaturityModule,
  maturityWithdrawal,
  rememberMaturityCard,
  readWorkspaceLeanMaturity,
  userAnswerTexts,
  cancelledSince,
} from "@/app/(platform)/platform/leanai/assistant/lean-maturity-plan";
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
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: async () => ({
    modules: { maturity: true },
  }),
}));
const ops = [
  "start_maturity_assessment",
  "upsert_maturity_assessment_answer",
  "upsert_maturity_assessment_note",
  "create_maturity_action",
  "complete_self_assessment",
  "submit_maturity_assessment",
] as const;
type Op = (typeof ops)[number];
const keys = {
  start_maturity_assessment: "maturity_assessment_start",
  upsert_maturity_assessment_answer: "maturity_answer_upsert",
  upsert_maturity_assessment_note: "maturity_note_upsert",
  create_maturity_action: "maturity_action_create",
  complete_self_assessment: "maturity_self_complete",
  submit_maturity_assessment: "maturity_formal_submit",
};
const [start, answer, note, action, complete, submit] = ops;
const framework = "Lean Standard",
  unit = "Packing",
  prompt = "Are checks visible?",
  criterion = "Standard Work";
const intents = {
  [start]: "Start a self maturity assessment at Packing using Lean Standard",
  [answer]:
    'Set the self maturity assessment question "Are checks visible?" to 3',
  [note]:
    "Add a criterion note for Standard Work in the self maturity assessment: Check tomorrow",
  [action]:
    "Raise an action for Standard Work in the self maturity assessment: Train staff",
  [complete]: "Complete the self maturity assessment",
  [submit]: "Submit the formal maturity assessment",
};
function rawProposal(op: Op, patch: DataRow = {}) {
  const target = op === submit ? "formal" : "self";
  const body =
    op === start
      ? { framework, unit, assessment_type: "self" }
      : op === answer
        ? { target, question: prompt, answer: "3", not_applicable: false }
        : op === note
          ? {
              target,
              note_kind: "criterion",
              item: criterion,
              note: "Check tomorrow",
            }
          : op === action
            ? {
                target,
                pillar: null,
                criterion,
                question: null,
                title: "Train staff",
                due_date: null,
                description: null,
                priority: null,
              }
            : { target };
  return {
    type: "maturity." + op,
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
    why: "Prepare a Maturity operation",
  };
}
function proposal(op: Op, patch: DataRow = {}) {
  const parsed = parseWorkspaceRecordProposal(rawProposal(op, patch));
  if (!parsed) throw Error("Fixture proposal failed parsing");
  return parsed as WorkspaceLeanMaturityProposal;
}

function fixture(op: Op, patch: DataRow = {}) {
  const org = randomUUID(),
    member = randomUUID(),
    siteId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: unit, code: "PK" }],
    locked: false,
  };
  const row = <T extends DataRow>(data: T) => ({
    id: randomUUID(),
    organisation_id: org,
    ...data,
  });
  const model = row({ display_name: framework, template_id: randomUUID() });
  const template = row({ template_id: model.template_id });
  const v = row({
    display_name: framework,
    model_id: model.id,
    template_version_id: template.id,
    status: "published",
    archived_at: null,
    version_number: 1,
  });
  const pillar = row({ model_version_id: v.id, name: "Operations" });
  const r = row({ pillar_id: pillar.id, name: criterion });
  const q = row({
    template_version_id: template.id,
    prompt,
    question_type: "score",
    allows_not_applicable: true,
    is_required: true,
  });
  const sub = row({
    template_version_id: template.id,
    status: "draft",
    created_by_membership_id: member,
  });
  const a = row({
    model_version_id: v.id,
    unit_id: siteId,
    site_unit_id: siteId,
    assessment_type: op === submit ? "formal" : "self",
    assessment_scope_type: "site",
    lead_assessor_membership_id: op === submit ? member : null,
    created_by_membership_id: member,
    status: "in_progress",
    submission_id: sub.id,
    started_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  });
  const tables: Record<string, DataRow[]> = {
    organisation_units: [
      row({
        id: siteId,
        name: unit,
        code: "PK",
        unit_type: "site",
        status: "active",
      }),
    ],
    maturity_models: [model],
    maturity_model_versions: [v],
    maturity_model_version_assessment_scopes: [
      row({ model_version_id: v.id, scope_type: "site" }),
    ],
    template_versions: [template],
    template_submissions: [sub],
    maturity_assessments: op === start ? [] : [a],
    maturity_pillars: [pillar],
    maturity_criteria: [r],
    template_questions: [q],
    maturity_criterion_questions: [
      row({
        criterion_id: r.id,
        question_id: q.id,
        contributes_to_score: true,
      }),
    ],
    maturity_levels: [
      row({ model_version_id: v.id, level_number: 3, name: "Defined" }),
      row({ model_version_id: v.id, level_number: 5, name: "Excellence" }),
    ],
    template_answers:
      op === answer
        ? []
        : [
            row({
              submission_id: sub.id,
              question_id: q.id,
              number_value: 3,
              is_not_applicable: false,
            }),
          ],
    maturity_assessment_criterion_notes: [],
    maturity_assessment_question_notes: [],
    maturity_action_context: [],
    actions: [],
    maturity_assessment_transitions: [],
    maturity_assessment_scores: [],
  };
  const faults = new Set<string>();
  scope.mockResolvedValue({ unitIds: [siteId] });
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

  const writes = vi.fn();
  const mode = { lost: false, invalid: false };
  const rpc = (name: string, args: DataRow) => {
    if (name === "can_read_maturity_assessment")
      return { data: true, error: null };
    if (name === "list_maturity_assessment_scope_entities")
      return {
        order: () => ({
          range: () => ({
            data: tables.organisation_units!.map((u) => ({
              unit_id: u.id,
              unit_type: u.unit_type,
              unit_name: u.name,
            })),
            error: null,
          }),
        }),
      };
    writes(name, args);
    const now = new Date(Date.now() + 10).toISOString();
    const y = row({
      created_at: now,
      updated_at: now,
      created_by_membership_id: member,
      assessment_id: a.id,
    });
    let data: string | boolean = y.id;
    if (name === start)
      tables.maturity_assessments!.push({
        ...a,
        id: y.id,
        started_at: now,
        assessment_type: args.target_assessment_type,
        lead_assessor_membership_id: args.target_lead_assessor_membership_id,
      });
    else if (name === answer)
      tables.template_answers!.push({
        ...y,
        submission_id: sub.id,
        question_id: q.id,
        number_value: args.target_number_value,
        text_value: args.target_text_value,
        is_not_applicable: args.target_is_not_applicable,
        date_value: null,
        json_value: null,
      });
    else if (name.includes("_note"))
      tables[
        name.includes("question_note")
          ? "maturity_assessment_question_notes"
          : "maturity_assessment_criterion_notes"
      ]!.push({
        ...y,
        ...(args.target_question_id
          ? { question_id: q.id }
          : { criterion_id: r.id }),
        comment_text: args.target_comment_text,
      });
    else if (name === action) {
      tables.actions!.push({
        ...y,
        unit_id: siteId,
        site_unit_id: siteId,
        source_resource_id: a.id,
        title: args.target_title,
        description: null,
        due_at: args.target_due_at,
        priority: "normal",
      });
      tables.maturity_action_context!.push(
        row({
          assessment_id: a.id,
          action_id: y.id,
          criterion_id: r.id,
          pillar_id: pillar.id,
          question_id: null,
        }),
      );
    } else {
      data = true;
      const status = name === complete ? "completed" : "submitted";
      Object.assign(a, { status, [status + "_at"]: now });
      if (name === complete) {
        Object.assign(sub, { status });
        tables.maturity_assessment_scores!.push(
          row({
            assessment_id: a.id,
            score_level: "overall",
            entity_id: null,
            score: 3,
          }),
        );
      }
      tables.maturity_assessment_transitions!.push({
        ...y,
        actor_membership_id: member,
        from_status: "in_progress",
        to_status: status,
      });
    }
    if (mode.lost) throw Error("lost");
    return { data: mode.invalid ? false : data, error: null };
  };
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId: org,
    membershipId: member,
    proposal: proposal(op, patch),
  };
  const prepare = (...userTexts: string[]) =>
    prepareWorkspaceLeanMaturity({
      ...c,
      userTexts: userTexts.length ? userTexts : [intents[op]],
    });
  async function approve() {
    const result = await prepare();
    if (!result.ok) throw Error(result.message);
    const binding = {
      ...c,
      turnId: randomUUID(),
      proposalKey: randomUUID(),
      sessionId: randomUUID(),
      siteMode: "site",
      siteUnitId: siteId,
    };
    const approvalToken = signWorkspaceApproval(binding, result);
    if (!approvalToken) throw Error("signing failed");
    return (changes: DataRow = {}) =>
      applyValidatedWorkspaceProposal({
        ...c,
        input: { ...binding, approvalToken, ...changes },
      });
  }
  return { c, tables, mode, writes, approve, prepare, q, a, v, sub, faults };
}
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "test-key");
  vi.resetAllMocks();
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
  entitlement.mockResolvedValue({ ok: true });
  permission.mockResolvedValue(true);
  orgScoped.mockResolvedValue(true);
  scoped.mockImplementation(async (k) => k !== "submissions.create");
});
afterEach(() => vi.unstubAllEnvs());
describe.each(ops)("%s", (op) => {
  it("requires a signed, unmodified token and only writes once", async () => {
    const f = fixture(op),
      apply = await f.approve();
    expect(f.writes).not.toHaveBeenCalled();
    for (const approvalToken of ["bad", "x".repeat(64080)])
      expect((await apply({ approvalToken })).ok).toBe(false);
    expect(f.writes).not.toHaveBeenCalled();
    const result = await apply();
    expect(result).toMatchObject({ ok: true });
    expect(await apply()).toMatchObject({ ok: true, alreadyCreated: true });
    expect(f.writes).toHaveBeenCalledTimes(1);
    expect(f.writes.mock.calls[0]![0]).toBe(
      op === note ? "upsert_maturity_assessment_criterion_note" : op,
    );
    if (op === complete)
      expect(result).toMatchObject({
        completionSummary: expect.stringContaining("Overall: 3"),
      });
    if (op === start)
      expect(f.writes.mock.calls[0]![1]).toMatchObject({
        target_assessment_scope_type: "site",
        target_lead_assessor_membership_id: null,
      });
    if (op === action)
      expect(Object.keys(f.writes.mock.calls[0]![1])).toHaveLength(8);
  });
  it("recovers a lost response by reading", async () => {
    const f = fixture(op);
    f.mode.lost = true;
    const apply = await f.approve();
    expect(await apply()).toMatchObject({ ok: true });
    expect(f.writes).toHaveBeenCalledTimes(1);
  });
  it("does not retry invalid returns", async () => {
    const f = fixture(op);
    f.mode.invalid = true;
    const apply = await f.approve();
    expect((await apply()).ok).toBe(false);
    expect((await apply()).ok).toBe(false);
    expect(f.writes).toHaveBeenCalledTimes(1);
  });
  it("rechecks entitlement and pinned version", async () => {
    const f = fixture(op),
      apply = await f.approve();
    entitlement.mockResolvedValue({ ok: false, error: "Denied" });
    expect((await apply()).ok).toBe(false);
    entitlement.mockResolvedValue({ ok: true });
    Object.assign(f.v, { updated_at: "new" });
    expect((await apply()).ok).toBe(false);
    expect(f.writes).not.toHaveBeenCalled();
  });
  it("rejects unknown keys, hidden framework and all sites", async () => {
    expect(
      parseWorkspaceRecordProposal(rawProposal(op, { extra: null })),
    ).toBeUndefined();
    const f = fixture(op);
    f.faults.add("template_versions");
    expect((await f.prepare()).ok).toBe(false);
    f.faults.clear();
    Object.assign(f.c.site, { mode: "all" });
    expect((await f.prepare()).ok).toBe(false);
  });
  it.each(["Cancel.", "Never mind!", "No", "Actually, leave it"])(
    "withdraws %s",
    (value) => {
      const t = "My answers: 1) Choose an option → " + value;
      expect(maturityWithdrawal("session", "id", t)).toBe(
        "Maturity request cancelled.",
      );
      expect(
        cancelledSince(
          { messages: [{ id: "id" }, { role: "user", content: t }] },
          "id",
        ),
      ).toBe(true);
    },
  );
});
it("contains no production fixture markers", () =>
  expect(
    readFileSync(
      "src/app/(platform)/platform/leanai/assistant/lean-maturity-plan.ts",
      "utf8",
    ),
  ).not.toContain("leanai-e2e-"));
it.each([
  "Don't submit the formal assessment",
  "Suppose we complete the self-assessment",
  "Submit the formal assessment if ready",
  "Submit the formal assessment. Actually, leave it",
])("blocks %s", (t) => expect(maturityIntent(t)).toBe("refuse"));
it("separates content and intent", () => {
  expect(
    maturityIntent(
      "Could you please add a criterion note: Don't submit the assessment",
    ),
  ).toBe(note);
  expect(maturityIntent("Score this question and submit the assessment")).toBe(
    "multiple",
  );
  expect(maturityIntent("What were the results?")).toBe("read");
});
it("uses longest names across categories", () => {
  expect([
    ...maturityNames(
      ["using Packing Leadership Standard"],
      ["Packing", "Leadership", "Packing Leadership Standard"],
    ),
  ]).toEqual(["packing leadership standard"]);
  expect(() => maturityNames(["at Packing Line 1"], ["Packing"])).toThrow();
});
it.each(["Packing Line 1", "New Packing", "Packing-West", '"Packing North"'])(
  "guards against shortened %s",
  async (n) => {
    const f = fixture(start);
    expect((await f.prepare(intents[start].replace(unit, n))).ok).toBe(false);
  },
);
it("recognises a resolved No and ignores generated words", async () => {
  const card = "My answers: 1) Would you cancel? → No";
  expect(userAnswerTexts(card)).toEqual(["No"]);
  rememberMaturityCard("s", "t", "What is your Maturity answer (Yes or No)?");
  expect(maturityWithdrawal("s", "t", card)).toBeNull();
  expect(
    maturityWithdrawal("s", "t", card + "; 2) Example → Cancel"),
  ).toContain("cancelled");
  const f = fixture(answer, { answer: "No" });
  Object.assign(f.q, { question_type: "yes_no" });
  for (const reply of [card, "No"])
    expect(
      await f.prepare(intents[answer].replace(" to 3", ""), reply),
    ).toMatchObject({
      ok: true,
      leanMaturityPlan: { values: { target_text_value: "no" } },
    });
  Object.assign(f.q, { question_type: "short_text" });
  expect((await f.prepare(intents[answer].replace(" to 3", ""), card)).ok).toBe(
    false,
  );
});
it("reads saved progress without writing or inferring hidden answers", async () => {
  const f = fixture(complete),
    text = "Show the self maturity assessment";
  expect((await readWorkspaceLeanMaturity(f.c, text)).message).toContain(
    "1 of 1",
  );
  scoped.mockImplementation(async (k) => k !== "submissions.read");
  const read = await readWorkspaceLeanMaturity(f.c, text);
  expect(read.message).toContain("unavailable");
  expect(read.message).toContain("No score has been saved yet.");
  expect(f.writes).not.toHaveBeenCalled();
});
it("reads published snapshots on archived frameworks", async () => {
  const f = fixture(submit);
  Object.assign(f.v, { status: "archived" });
  Object.assign(f.a, { status: "published" });
  f.tables.maturity_official_results = [
    {
      id: "result",
      organisation_id: f.c.organisationId,
      assessment_id: f.a.id,
      model_version_id: f.v.id,
      unit_id_snapshot: f.a.unit_id,
      assessment_type_snapshot: "formal",
      overall_score: 4,
    },
  ];
  f.tables.maturity_official_result_pillars = [];
  f.tables.maturity_official_result_levels = [];
  expect(
    await readWorkspaceLeanMaturity(
      f.c,
      "Show last published maturity assessment",
    ),
  ).toMatchObject({
    message: expect.stringContaining("Official result"),
    href: "/platform/maturity/results/result",
  });
});
it.each([answer, complete, submit])(
  "requires readable submissions for %s",
  async (op) => {
    const f = fixture(op);
    scoped.mockImplementation(async (k) => k !== "submissions.read");
    expect((await f.prepare()).ok).toBe(false);
  },
);
it.each([start, note, action])(
  "does not require readable submissions for %s",
  async (op) => {
    const f = fixture(op);
    scoped.mockImplementation(async (k) => k !== "submissions.read");
    expect((await f.prepare()).ok).toBe(true);
  },
);
it.each([
  "draft",
  "approved",
  "submitted",
  "published",
  "cancelled",
  "completed",
  "assessor_review",
])("refuses %s", async (status) => {
  const f = fixture(note);
  Object.assign(f.a, { status });
  expect((await f.prepare()).ok).toBe(false);
});
it.each([complete, submit])(
  "checks required questions at approval %s",
  async (op) => {
    const f = fixture(op);
    const apply = await f.approve();
    f.tables.template_answers = [];
    expect((await apply()).ok).toBe(false);
    expect((await f.prepare()).ok).toBe(false);
    Object.assign(f.q, { is_required: false });
    expect((await f.prepare()).ok).toBe(true);
    expect(f.writes).not.toHaveBeenCalled();
  },
);
it("requires action access", async () => {
  const f = fixture(action);
  scoped.mockImplementation(async (k) => k !== "actions.create");
  expect((await f.prepare()).ok).toBe(false);
});
it("blocks stale answers and disabled scopes", async () => {
  const f = fixture(start);
  f.tables.maturity_model_version_assessment_scopes = [];
  expect((await f.prepare()).ok).toBe(false);
  const g = fixture(answer),
    apply = await g.approve();
  g.tables.template_answers = [
    {
      id: randomUUID(),
      organisation_id: g.c.organisationId,
      question_id: g.q.id,
      submission_id: g.sub.id,
      number_value: 3,
    },
  ];
  expect((await apply()).ok).toBe(false);
  expect((await g.prepare()).ok).toBe(false);
});
it("refuses invalid level combinations and ungrounded scores", async () => {
  const f = fixture(answer);
  for (const value of ["3 Excellence", "4", "3.5"])
    expect(
      (await f.prepare(intents[answer].replace("to 3", "to " + value))).ok,
    ).toBe(false);
});
it("requires an active trial", async () => {
  const f = fixture(start);
  trial.mockResolvedValue({
    active: true,
    status: "provisioned",
    expiresAt: "2020-01-01",
  });
  expect((await f.prepare()).ok).toBe(false);
  expect(
    (await readWorkspaceLeanMaturity(f.c, "Show maturity")).message,
  ).toContain("read-only");
});
it("keeps a duplicate start separate and opens the selected existing assessment", async () => {
  const f = fixture(start);
  f.tables.maturity_assessments!.push(f.a);
  expect(await f.prepare()).toMatchObject({
    ok: false,
    href: "/platform/maturity/assessments/" + f.a.id,
  });
  expect(
    await f.prepare(
      intents[start],
      "My answers: 1) Which option? → Start a separate assessment",
    ),
  ).toMatchObject({ ok: true });
  Object.assign(f.a, { status: "completed" });
  expect((await f.prepare()).ok).toBe(true);
});
it("uses the caller as formal lead and refuses a different lead", async () => {
  const f = fixture(start, { assessment_type: "formal" });
  const text = intents[start].replace("self", "formal");
  expect(await f.prepare(text)).toMatchObject({
    ok: true,
    leanMaturityPlan: {
      values: { target_lead_assessor_membership_id: f.c.membershipId },
    },
  });
  expect((await f.prepare(text + " with Jo as lead assessor")).ok).toBe(false);
});
it("requires an explicit type and filters draft duplicates after matching", async () => {
  const f = fixture(start);
  f.tables.maturity_models!.push({
    ...f.tables.maturity_models![0],
    id: "draft",
  });
  f.tables.maturity_model_versions!.push({
    ...f.v,
    model_id: "draft",
    id: "draft-version",
    status: "draft",
  });
  expect((await f.prepare()).ok).toBe(true);
  expect(await f.prepare(intents[start].replace("self ", ""))).toMatchObject({
    ok: false,
    questionCard: { questions: [{ field_key: "maturity_assessment_type" }] },
  });
  Object.assign(f.v, { archived_at: new Date().toISOString() });
  expect((await f.prepare()).ok).toBe(false);
});
it.each(["line", "team", "station"])("rejects %s scope", async (unit_type) => {
  const f = fixture(start);
  Object.assign(f.tables.organisation_units![0]!, { unit_type });
  expect((await f.prepare()).ok).toBe(false);
});
it.each(["area", "department"])("starts enabled %s", async (unit_type) => {
  const f = fixture(start);
  Object.assign(f.tables.organisation_units![0]!, { unit_type });
  Object.assign(f.tables.maturity_model_version_assessment_scopes![0]!, {
    scope_type: unit_type,
  });
  expect(await f.prepare()).toMatchObject({
    ok: true,
    leanMaturityPlan: { values: { target_assessment_scope_type: unit_type } },
  });
});
it.each(["site_unit_id", "unit_id", "organisation_id"])(
  "refuses mismatched %s",
  async (k) => {
    const f = fixture(complete);
    Object.assign(f.a, { [k]: null });
    expect((await f.prepare()).ok).toBe(false);
  },
);
it("preserves the pinned archived version, including when another version has a longer criterion", async () => {
  const f = fixture(note);
  Object.assign(f.v, { status: "archived", archived_at: "2026-01-01" });
  f.tables.maturity_model_versions!.push({
    ...f.v,
    id: "v2",
    version_number: 2,
  });
  f.tables.maturity_pillars!.push({
    ...f.tables.maturity_pillars![0],
    model_version_id: "v2",
    id: "other",
  });
  f.tables.maturity_criteria!.push({
    ...f.tables.maturity_criteria![0],
    pillar_id: "other",
    id: "c2",
    name: "Standard Work Extended",
  });
  expect((await f.prepare()).ok).toBe(true);
  expect(
    (await f.prepare(intents[note].replace(criterion, criterion + " Extended")))
      .ok,
  ).toBe(false);
});
it("accepts level names and N/A, rejecting disabled N/A", async () => {
  const f = fixture(answer, { answer: "Defined" });
  expect(
    await f.prepare(intents[answer].replace("to 3", "to Defined")),
  ).toMatchObject({
    ok: true,
    leanMaturityPlan: { values: { target_number_value: 3 } },
  });
  const g = fixture(answer, { answer: null, not_applicable: true });
  const text = intents[answer].replace("to 3", "to N/A");
  expect(await g.prepare(text)).toMatchObject({
    ok: true,
    leanMaturityPlan: {
      values: { target_is_not_applicable: true, target_number_value: null },
    },
  });
  Object.assign(g.q, { allows_not_applicable: false });
  expect((await g.prepare(text)).ok).toBe(false);
});
it("requires every linked limit and refuses unsupported questions", async () => {
  const f = fixture(answer);
  Object.assign(f.q, { question_type: "number" });
  Object.assign(f.tables.maturity_criterion_questions![0]!, {
    scoring_metadata: { min: 1, max: 4 },
  });
  expect((await f.prepare()).ok).toBe(true);
  Object.assign(f.tables.maturity_criterion_questions![0]!, {
    scoring_metadata: { min: 4 },
  });
  expect((await f.prepare()).ok).toBe(false);
  Object.assign(f.q, { question_type: "date" });
  expect((await f.prepare()).ok).toBe(false);
});
it("requires confirmation to drop an assignee and signs London noon", async () => {
  const f = fixture(action, { due_date: "2030-07-15" });
  const text = intents[action] + " due 2030-07-15";
  expect(await f.prepare(text)).toMatchObject({
    ok: true,
    leanMaturityPlan: { values: { target_due_at: "2030-07-15T11:00:00.000Z" } },
  });
  expect((await f.prepare(text + " assigned to me")).ok).toBe(false);
});
it("saves a question note with a replacement preview", async () => {
  const f = fixture(note, { note_kind: "question", item: prompt });
  f.tables.maturity_assessment_question_notes!.push({
    organisation_id: f.c.organisationId,
    assessment_id: f.a.id,
    id: "n",
    question_id: f.q.id,
    comment_text: "Previous",
  });
  const text = intents[note]
    .replace("criterion", "question")
    .replace(criterion, '"' + prompt + '"');
  expect(await f.prepare(text)).toMatchObject({
    ok: true,
    preview: { note: expect.stringContaining("replaces") },
  });
  Object.assign(f.tables.maturity_assessment_question_notes![0]!, {
    comment_text: "Check tomorrow",
  });
  expect((await f.prepare(text)).ok).toBe(false);
});
it("fails closed on denied write permission despite readable assessments", async () => {
  const f = fixture(submit);
  scoped.mockImplementation(
    async (k) => k === "maturity.review" || k === "submissions.read",
  );
  expect((await f.prepare()).ok).toBe(false);
  scoped.mockImplementation(
    async (k, u, m) =>
      k === "submissions.read" ||
      (k === "maturity.assess.formal" && u === null && m === f.c.membershipId),
  );
  expect((await f.prepare()).ok).toBe(true);
});
it("protects the receipt on permission loss and rejects a changed site", async () => {
  const f = fixture(complete),
    apply = await f.approve();
  expect((await apply()).ok).toBe(true);
  entitlement.mockResolvedValue({ ok: false, error: "Denied" });
  expect((await apply()).ok).toBe(false);
  Object.assign(f.c.site, { activeSiteId: randomUUID() });
  expect((await apply()).ok).toBe(false);
  expect(f.writes).toHaveBeenCalledTimes(1);
});
it("serialises concurrent approvals and rejects a token for a different purpose", async () => {
  const f = fixture(complete),
    apply = await f.approve();
  expect((await apply({ proposal: proposal(submit) })).ok).toBe(false);
  const results = await Promise.all([apply(), apply()]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(f.writes).toHaveBeenCalledTimes(1);
});
it("compacts a large assessment and rejects expired approval", async () => {
  const f = fixture(complete);
  for (let i = 0; i < 600; i++) {
    const id = randomUUID();
    f.tables.template_questions!.push({
      ...f.q,
      id,
      is_required: false,
      prompt: "Additional question " + i + " " + "x".repeat(400),
    });
    f.tables.maturity_criterion_questions!.push({
      ...f.tables.maturity_criterion_questions![0],
      id: randomUUID(),
      question_id: id,
    });
  }
  const result = await f.prepare();
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(
      Buffer.byteLength(JSON.stringify(result.leanMaturityPlan)),
    ).toBeLessThan(36000);
  const apply = await f.approve();
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + 31 * 60 * 1000);
  try {
    expect((await apply()).ok).toBe(false);
  } finally {
    now.mockRestore();
  }
});
it.each([randomUUID(), "<script>", "x".repeat(4001)])(
  "rejects unsafe or oversized answer %#",
  (v) =>
    expect(
      parseWorkspaceRecordProposal(rawProposal(answer, { answer: v })),
    ).toBeUndefined(),
);
it("compares saved results from different pinned versions without calculating a score", async () => {
  const f = fixture(complete);
  f.tables.maturity_model_versions!.push({
    ...f.v,
    id: "version2",
    version_number: 2,
  });
  f.tables.maturity_pillars!.push({
    ...f.tables.maturity_pillars![0],
    id: "p2",
    model_version_id: "version2",
  });
  f.tables.maturity_criteria!.push({
    ...f.tables.maturity_criteria![0],
    id: "c2",
    pillar_id: "p2",
  });
  f.tables.maturity_criterion_questions!.push({
    ...f.tables.maturity_criterion_questions![0],
    criterion_id: "c2",
    id: "link2",
  });
  f.tables.maturity_assessments!.push({
    ...f.a,
    id: "formal",
    assessment_type: "formal",
    model_version_id: "version2",
  });
  const read = await readWorkspaceLeanMaturity(
    f.c,
    "Compare self and formal maturity assessments",
  );
  expect(read.message).toContain("Different framework or version");
  expect(f.writes).not.toHaveBeenCalled();
});
it("keeps indistinguishable assessments ambiguous and refuses a stale approved selection", async () => {
  const f = fixture(complete);
  const apply = await f.approve();
  f.tables.maturity_assessments!.push({ ...f.a, id: randomUUID() });
  expect((await f.prepare()).ok).toBe(false);
  expect((await apply()).ok).toBe(false);
  expect(f.writes).not.toHaveBeenCalled();
});

describe("punctuation after Maturity catalogue names", () => {
  const questionRequest = "Set the self maturity assessment question to 3";
  const card = (value: string) =>
    "My answers: 1) Which Maturity question? → " + value;
  it.each([
    "Are checks visible? Extended",
    "Are checks visible?! Extended",
    "Are checks visible. Extended",
    "Are checks visible? (night shift)",
    "Are checks visible? -Extended",
    "Are checks visible? [2]",
    "Are checks visible? #2",
  ])("rejects a shortened question for %s", async (name) => {
    const f = fixture(answer);
    expect(
      await f.prepare(
        "Score the self maturity assessment question " + name + " to 3",
      ),
    ).toMatchObject({ ok: false });
  });
  it("rejects an extended question in a card reply", async () => {
    expect(
      await fixture(answer).prepare(
        questionRequest,
        card(prompt + " Extended"),
      ),
    ).toMatchObject({ ok: false });
  });
  it("does not accept a suffix outside quotes even when the longer question exists", async () => {
    const f = fixture(answer);
    const id = randomUUID();
    f.tables.template_questions!.push({
      ...f.q,
      id,
      prompt: prompt + " Extended",
    });
    f.tables.maturity_criterion_questions!.push({
      ...f.tables.maturity_criterion_questions![0],
      id: randomUUID(),
      question_id: id,
    });
    expect(
      await f.prepare(intents[answer].replace('" to 3', '" Extended to 3')),
    ).toMatchObject({ ok: false });
  });
  it.each([
    ["Are checks visible? Extended", false],
    [prompt, true],
  ] as const)("checks the full note target %s", async (name, ok) => {
    const f = fixture(note, { note_kind: "question", item: prompt });
    expect(
      await f.prepare(
        "Add a question note for " +
          name +
          " in the self maturity assessment: Check tomorrow",
      ),
    ).toMatchObject({ ok });
  });
  it.each(["Packing. Line 1", "Packing? Line 1"])(
    "rejects %s in a start request and a unit card",
    async (name) => {
      const f = fixture(start);
      expect(await f.prepare(intents[start].replace(unit, name))).toMatchObject(
        { ok: false },
      );
      expect(
        await f.prepare(
          "Start a self maturity assessment using Lean Standard",
          "My answers: 1) Which active unit should I use? → " + name,
        ),
      ).toMatchObject({ ok: false });
    },
  );
  it("accepts an exact question before a clause and on a card", async () => {
    const f = fixture(answer);
    for (const result of [
      await f.prepare(intents[answer].replaceAll('"', "")),
      await f.prepare(questionRequest, card(prompt)),
      await f.prepare(
        questionRequest,
        card(prompt + " · Operations · Standard Work"),
      ),
    ])
      expect(result).toMatchObject({
        ok: true,
        leanMaturityPlan: {
          values: { target_question_id: f.q.id, target_number_value: 3 },
        },
      });
  });
  it.each([
    "Packing + North",
    "Packing → North",
    "Packing = North",
    "Packing | North",
    "Packing ~ North",
    "North/Packing",
    "North—Packing",
    'North "Packing"',
  ])("refuses extended name %s", async (name) => {
    const f = fixture(start);
    expect(await f.prepare(intents[start].replace(unit, name))).toMatchObject({
      ok: false,
    });
  });
  it.each([
    "At Packing, start a self maturity assessment using Lean Standard",
    "Start a self maturity assessment using Lean Standard, Packing",
    "Start a self maturity assessment at Packing using Lean Standard. Thanks",
  ])("accepts natural punctuation in %s", async (request) => {
    expect(await fixture(start).prepare(request)).toMatchObject({ ok: true });
  });
  it("accepts a quoted exact question followed by with No", async () => {
    const f = fixture(answer, { answer: "No" });
    Object.assign(f.q, { question_type: "yes_no" });
    expect(
      await f.prepare(
        'Answer the self maturity assessment question "Are checks visible?" with No',
      ),
    ).toMatchObject({
      ok: true,
      leanMaturityPlan: {
        values: { target_question_id: f.q.id, target_text_value: "no" },
      },
    });
  });
});

describe("canonical framework name and module resolution", () => {
  function canonical(op: Op, patch: DataRow = {}) {
    const f = fixture(op, patch);
    const make = (data: DataRow) => ({
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      ...data,
    });
    const questions: {
      q: DataRow;
      label: string;
      short: string;
      criterion: string;
    }[] = [];
    for (const k of [
      "maturity_pillars",
      "maturity_criteria",
      "template_questions",
      "maturity_criterion_questions",
    ])
      f.tables[k] = [];
    for (const p of LEH_OPERATIONAL_EXCELLENCE_STANDARD.pillars) {
      const pillar = make({ model_version_id: f.v.id, name: p.name });
      f.tables.maturity_pillars!.push(pillar);
      for (const r of p.criteria) {
        const criterion = make({ pillar_id: pillar.id, name: r.name });
        f.tables.maturity_criteria!.push(criterion);
        for (const item of r.questions) {
          const q = make({
            template_version_id: f.v.template_version_id,
            prompt: item.prompt,
            question_type: "score",
            allows_not_applicable: true,
            is_required: true,
          });
          f.tables.template_questions!.push(q);
          f.tables.maturity_criterion_questions!.push(
            make({
              criterion_id: criterion.id,
              question_id: q.id,
              contributes_to_score: true,
            }),
          );
          const label = item.prompt + " · " + p.name + " · " + r.name;
          questions.push({
            q,
            label,
            short:
              label.length > 160 ? label.slice(0, 159).trimEnd() + "…" : label,
            criterion: r.name,
          });
        }
      }
    }
    f.tables.template_answers = [];
    expect(f.tables.maturity_pillars).toHaveLength(5);
    expect(f.tables.maturity_criteria).toHaveLength(30);
    expect(questions).toHaveLength(60);
    return { ...f, questions };
  }
  const pick = (value: string) =>
    "My answers: 1) Which Maturity question? → " + value;
  it.each(["score", "yes_no", "note"] as const)(
    "resolves every full and shortened offered label for %s",
    async (kind) => {
      const f = canonical(kind === "note" ? note : answer);
      for (const { q, label, short } of f.questions) {
        for (const choice of new Set([label, short])) {
          q.question_type = kind === "yes_no" ? "yes_no" : "score";
          f.c.proposal =
            kind === "note"
              ? proposal(note, { note_kind: "question", item: choice })
              : proposal(answer, {
                  question: choice,
                  answer: kind === "yes_no" ? "Yes" : "3",
                });
          const request =
            kind === "note"
              ? "Add a question note in the self maturity assessment: Check tomorrow"
              : "Answer the self maturity assessment question with " +
                (kind === "yes_no" ? "Yes" : "3");
          const result = await f.prepare(request, pick(choice));
          expect(result, choice + " " + kind).toMatchObject({
            ok: true,
            leanMaturityPlan: { values: { target_question_id: q.id } },
          });
        }
      }
    },
    30000,
  );
  it("handles all canonical labels when quoted and rejects all canonical names with extended suffixes", async () => {
    const f = canonical(answer);
    for (const { q, label, short } of f.questions) {
      for (const choice of new Set([label, short])) {
        f.c.proposal = proposal(answer, { question: choice });
        expect(
          await f.prepare(
            'Score the self maturity assessment question "' + choice + '" to 3',
          ),
          choice,
        ).toMatchObject({
          ok: true,
          leanMaturityPlan: { values: { target_question_id: q.id } },
        });
      }
      f.c.proposal = proposal(answer, { question: q.prompt });
      expect(
        await f.prepare(
          'Score the self maturity assessment question "' +
            q.prompt +
            '" Extended to 3',
        ),
      ).toMatchObject({ ok: false });
    }
  }, 30000);
  it("resolves all six first card options and criterion question picks", async () => {
    const f = canonical(answer, { question: null });
    const request = "Score a question in the self maturity assessment to 3";
    const result = await f.prepare(request);
    expect(result).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "maturity_question" }] },
    });
    const opts =
      "questionCard" in result
        ? result.questionCard!.questions[0]!.options
        : [];
    expect(opts).toHaveLength(6);
    for (const opt of opts) {
      if (!opt.value) throw Error("Missing offered question value");
      f.c.proposal = proposal(answer, { question: opt.value });
      expect(await f.prepare(request, pick(opt.value))).toMatchObject({
        ok: true,
      });
    }
    for (const q of f.questions) {
      f.c.proposal = proposal(answer, { question: q.short });
      expect(
        await f.prepare(
          "Score " + q.criterion + " in the self maturity assessment to 3",
          pick(q.short),
        ),
        q.short,
      ).toMatchObject({ ok: true });
    }
  }, 30000);
  it("ignores status words in all canonical question prompts, quoted or unquoted", async () => {
    const f = canonical(answer);
    const status = f.questions.filter(({ q }) =>
      /\b(?:completed|submitted|published|cancelled|approved|draft|in progress|assessor review)\b/i.test(
        String(q.prompt),
      ),
    );
    expect(status.length).toBeGreaterThanOrEqual(7);
    for (const { q } of status) {
      f.c.proposal = proposal(answer, { question: q.prompt });
      for (const quoted of [true, false]) {
        const name = quoted ? '"' + q.prompt + '"' : q.prompt;
        const request =
          "Score the self maturity assessment question " + name + " to 3";
        expect(await f.prepare(request), request).toMatchObject({
          ok: true,
          leanMaturityPlan: {
            values: { target_question_id: q.id, target_assessment_id: f.a.id },
          },
        });
      }
    }
  });
  it("keeps unquoted canonical questions mentioning 5S, Gemba or skills in Maturity", async () => {
    const f = canonical(answer);
    const questions = f.questions.filter(({ q }) =>
      /\b(?:5s|gemba|skills?)\b/i.test(String(q.prompt)),
    );
    expect(questions.length).toBeGreaterThanOrEqual(4);
    for (const { q } of questions) {
      f.c.proposal = proposal(answer, { question: q.prompt });
      const request =
        "Score the self maturity assessment question " + q.prompt + " to 3";
      expect(maturityModuleText(request)).toBe(true);
      expect(otherMaturityModule(request)).toBe(false);
      expect(await f.prepare(request), request).toMatchObject({
        ok: true,
        leanMaturityPlan: { values: { target_question_id: q.id } },
      });
    }
  });
  it("resolves the picked assessment after a status-word question in an ambiguous request", async () => {
    const f = canonical(answer, { target: null });
    f.tables.maturity_assessments!.push({
      ...f.a,
      id: randomUUID(),
      started_at: "2026-01-02T00:00:00Z",
    });
    const q = f.questions.find(({ q }) =>
      /planned maintenance completed/i.test(String(q.prompt)),
    )!;
    f.c.proposal = proposal(answer, { target: null, question: q.q.prompt });
    const request =
      "Score the self maturity assessment question " + q.q.prompt + " to 3";
    const first = await f.prepare(request);
    expect(first).toMatchObject({
      ok: false,
      questionCard: { questions: [{ field_key: "maturity_target" }] },
    });
    const labels =
      "questionCard" in first ? first.questionCard!.questions[0]!.options : [];
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      // A stale/corrupted model target must not override the user's exact choice.
      f.c.proposal = proposal(answer, {
        target: "completed",
        question: q.q.prompt,
      });
      const result = await f.prepare(
        request,
        "My answers: 1) Which Maturity assessment? → " + label.value,
      );
      expect(result).toMatchObject({ ok: true });
    }
  });
  it("resolves a shortened label repeated in the requesting sentence", async () => {
    const f = canonical(answer);
    const q = f.questions.find((q) => q.short !== q.label)!;
    f.c.proposal = proposal(answer, { question: q.short });
    expect(
      await f.prepare(
        "Score the self maturity assessment question " + q.short + " to 3",
      ),
    ).toMatchObject({
      ok: true,
      leanMaturityPlan: { values: { target_question_id: q.q.id } },
    });
  });
  it("asks again if shortened labels collide", async () => {
    const f = canonical(answer);
    const q = f.questions.find(
      (q) => q.q.prompt && String(q.q.prompt).length > 160,
    )!;
    const duplicate = {
      ...q.q,
      id: randomUUID(),
      prompt: q.q.prompt + " Another question",
    };
    f.tables.template_questions!.push(duplicate);
    f.tables.maturity_criterion_questions!.push({
      ...f.tables.maturity_criterion_questions!.find(
        (r) => r.question_id === q.q.id,
      )!,
      id: randomUUID(),
      question_id: duplicate.id,
    });
    f.c.proposal = proposal(answer, { question: q.short });
    expect(
      await f.prepare(
        "Score a question in the self maturity assessment to 3",
        pick(q.short),
      ),
    ).toMatchObject({ ok: false });
  });
  it.each(["5S / Workplace Organisation", "Gemba Management"])(
    "allows a Maturity criterion note for %s",
    async (name) => {
      const f = canonical(note, { target: "formal", item: name });
      Object.assign(f.a, {
        assessment_type: "formal",
        lead_assessor_membership_id: f.c.membershipId,
      });
      const request =
        "Add a criterion note for " +
        name +
        " in the formal maturity assessment: Check tomorrow";
      expect(maturityModuleText(request)).toBe(true);
      expect(otherMaturityModule(request)).toBe(false);
      expect(await f.prepare(request)).toMatchObject({ ok: true });
    },
  );
  it("does not interpret literal note content as a module choice", async () => {
    const f = canonical(note, { note: "Gemba walk" });
    expect(
      await f.prepare(
        "Add a criterion note for Standard Work in the self maturity assessment",
        "My answers: 1) What should the Maturity note say? → Gemba walk",
      ),
    ).toMatchObject({ ok: true });
  });
  it("offers the four modules and continues after choosing Maturity", async () => {
    const f = canonical(note, { item: "Standard Work" });
    const request =
      "Add a criterion note for Standard Work in the self assessment about 5S: Check tomorrow";
    const result = await f.prepare(request);
    expect(result).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            options: [
              "Maturity assessment",
              "5S audit",
              "Gemba walk",
              "Skills assessment",
            ].map((value) => ({ label: value, value })),
          },
        ],
      },
    });
    expect(
      await f.prepare(
        request,
        "My answers: 1) Which module? → Maturity assessment",
      ),
    ).toMatchObject({ ok: true });
  });
  it.each([
    "Start a 5S audit at Packing",
    "Complete the Packing Gemba walk",
    "Start a skills assessment",
  ])("leaves genuine other-module requests alone: %s", (request) => {
    expect(otherMaturityModule(request)).toBe(true);
  });
});

describe("Step 34 Maturity routing and punctuation regressions", () => {
  it.each([
    "Start a Gemba walk before the maturity assessment",
    "Start a 5S audit for the maturity assessment area",
    "Start a skills assessment for the maturity assessment",
    "Show 5S audit results for the maturity assessment site",
    "Show me the skills matrix",
  ])("keeps the main object in its own module: %s", (request) => {
    expect(otherMaturityModule(request)).toBe(true);
  });
  it.each(["3", "3 Defined"])(
    "accepts an equals-delimited answer %s",
    async (value) => {
      const f = fixture(answer, { answer: value });
      expect(
        await f.prepare(
          "Set the self maturity assessment question Are checks visible? = " +
            value,
        ),
      ).toMatchObject({
        ok: true,
        leanMaturityPlan: { values: { target_number_value: 3 } },
      });
    },
  );
  it("accepts a model score number despite the user's level name", async () => {
    const result = await fixture(answer).prepare(
      "Set the self maturity assessment question Are checks visible? = 3 Defined",
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  });
  it.each(['"formal"', "“formal”"] as const)(
    "accepts quoted type %s",
    async (type) => {
      expect(
        await fixture(submit).prepare(
          "Submit the " + type + " maturity assessment",
        ),
      ).toMatchObject({ ok: true });
    },
  );
  it.each(['"self"', "“self”"] as const)(
    "accepts quoted self type %s",
    async (type) => {
      expect(
        await fixture(complete).prepare(
          "Complete the " + type + " maturity assessment",
        ),
      ).toMatchObject({ ok: true });
      expect(
        await fixture(answer).prepare(
          "Set the " +
            type +
            " maturity assessment question Are checks visible? to 3",
        ),
      ).toMatchObject({ ok: true });
    },
  );
  it("accepts comma-separated known unit followed by framework", async () => {
    const f = fixture(start);
    expect(
      await f.prepare(
        "Start a self maturity assessment: Packing, Lean Standard",
      ),
    ).toMatchObject({ ok: true });
    expect(
      await f.prepare(
        "Start a self maturity assessment",
        "My answers: 1) Choose a unit and framework → Packing, Lean Standard",
      ),
    ).toMatchObject({ ok: true });
  });
  it.each([
    "North, Packing",
    "North/Packing",
    "North—Packing",
    "North. Packing",
    'North "Packing"',
    "Packing + North",
  ])("still refuses an unknown unit extension %s", async (name) => {
    expect(
      await fixture(start).prepare(
        "Start a self maturity assessment at " + name + " using Lean Standard",
      ),
    ).toMatchObject({ ok: false });
  });
  it.each([
    'Start a self maturity assessment at Packing using "Lean Standard". Thanks',
    'Start a self maturity assessment using "Lean Standard" now at Packing',
    "Start a self maturity assessment: Lean Standard, Packing",
  ])("retains restored start phrasing: %s", async (request) => {
    expect(await fixture(start).prepare(request)).toMatchObject({ ok: true });
  });
  it("retains quoted immediate formal submit", async () => {
    const result = await fixture(submit).prepare(
      'Submit the formal maturity assessment "Lean Standard" immediately',
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  });
  it("rejects unknown area in a card reply", async () => {
    expect(
      await fixture(start).prepare(
        "Start a self maturity assessment using Lean Standard",
        "My answers: 1) Which area? → North, Packing",
      ),
    ).toMatchObject({ ok: false });
  });
  it("rejects a night-shift prefix to the question", async () => {
    expect(
      await fixture(answer).prepare(
        "Set the self maturity assessment question Night shift: Are checks visible? to 3",
      ),
    ).toMatchObject({ ok: false });
  });
  it.each(["+", "→", "|", "~"])(
    "still refuses a symbol extension on a question %s",
    async (symbol) => {
      expect(
        await fixture(answer).prepare(
          "Score the self maturity assessment question Are checks visible? " +
            symbol +
            " North to 3",
        ),
      ).toMatchObject({ ok: false });
    },
  );
  it.each(["5S Audits", "Gemba Walks", "Skill Development"])(
    "retains a custom Maturity criterion named %s",
    async (name) => {
      const f = fixture(note, { item: name });
      f.tables.maturity_criteria![0]!.name = name;
      const request =
        "Add a criterion note for " +
        name +
        " in the self maturity assessment: Check tomorrow";
      expect(await f.prepare(request)).toMatchObject({ ok: true });
    },
  );
  it("asks about ambiguous evidence and honors the exact module selection", async () => {
    const f = fixture(answer);
    const r =
      "Score the self assessment question Are checks visible? to 3 based on the 5S audit";
    expect(await f.prepare(r)).toMatchObject({
      ok: false,
      questionCard: {
        questions: [
          {
            options: expect.arrayContaining([
              { label: "Maturity assessment", value: "Maturity assessment" },
            ]),
          },
        ],
      },
    });
    expect(
      await f.prepare(r, "My answers: 1) Which module? → Maturity assessment"),
    ).toMatchObject({ ok: true });
  });
});

describe("Step 34 restored criterion and framework phrasing", () => {
  it.each([
    "Raise an action for Standard Work, high priority in the self maturity assessment: Train staff",
    'Raise an action for "Standard Work", high priority in the self maturity assessment: Train staff',
    'Raise an action for "Standard Work" in the self maturity assessment titled Train staff',
  ])("preserves legitimate action phrasing: %s", async (request) => {
    const f = fixture(action, {
      priority: request.includes("high priority") ? "high" : null,
    });
    expect(await f.prepare(request)).toMatchObject({ ok: true });
  });
  it("preserves a quoted criterion note followed by saying", async () => {
    expect(
      await fixture(note).prepare(
        'Add a criterion note in the self maturity assessment for "Standard Work" saying Check tomorrow',
      ),
    ).toMatchObject({ ok: true });
  });
  it("rejects unknown extended framework and criterion names", async () => {
    expect(
      await fixture(start).prepare(
        "Start a self maturity assessment at Packing using Lean Standard + Advanced",
      ),
    ).toMatchObject({ ok: false });
    expect(
      await fixture(note).prepare(
        "Add a criterion note for Standard Work Extended in the self maturity assessment: Check tomorrow",
      ),
    ).toMatchObject({ ok: false });
  });
});

describe("Step 33 required generated name and withdrawal matrix", () => {
  const targets = [
    [start, framework, "Which framework?"],
    [start, unit, "Which active unit should I use?"],
    [answer, prompt, "Which Maturity question?"],
    [note, criterion, "Which criterion?"],
    [action, criterion, "Which criterion?"],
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
      const messages = nameMessages(
        intents[op].replace(/"/g, ""),
        name,
        value,
        mode,
        prompt,
      );

      const result = await f.prepare(...messages);
      expect(f.writes).not.toHaveBeenCalled();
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

      const result = await f.prepare(...messages);
      expect(f.writes).not.toHaveBeenCalled();
      expectUniqueReportCard(result);
      expect(result.ok).toBe(false);
      expect("questionCard" in result && result.questionCard).toBeFalsy();
    },
  );

  it.each(cancelPhrases)(
    "report quoted supplied content %s",
    async (phrase) => {
      const f = fixture(note, { note: phrase });
      const messages = [
        "Add a criterion note for Standard Work in the self maturity assessment: " +
          '"' +
          phrase +
          '"',
      ];

      const result = await f.prepare(...messages);
      expect(f.writes).not.toHaveBeenCalled();
      expect(result.ok).toBe(true);
    },
  );
});

describe("Maturity reference grammar across remaining operation and slot combinations", () => {
  const lifecycleTargets = [complete, submit].flatMap((op) =>
    [framework, unit].map((name) => ({
      op,
      name,
      request: intents[op] + (name === framework ? " using " : " at ") + name,
      patch: {},
    })),
  );
  const otherTargets = [
    {
      op: answer,
      name: "Defined",
      request: intents[answer].replace("to 3", "to Defined"),
      patch: { answer: "Defined" },
    },
    {
      op: note,
      name: prompt,
      request: intents[note]
        .replace("criterion", "question")
        .replace(criterion, prompt),
      patch: { note_kind: "question", item: prompt },
    },
    {
      op: action,
      name: prompt,
      request: intents[action].replace(criterion, prompt),
      patch: { criterion: null, question: prompt },
    },
    {
      op: action,
      name: "Operations",
      request: intents[action].replace(
        criterion,
        criterion + " in pillar Operations",
      ),
      patch: { pillar: "Operations" },
    },
    {
      op: answer,
      name: framework,
      request:
        'Set the self maturity assessment using Lean Standard question "Are checks visible?" to 3',
      patch: {},
    },
    {
      op: answer,
      name: unit,
      request:
        'Set the self maturity assessment at Packing question "Are checks visible?" to 3',
      patch: {},
    },
    {
      op: note,
      name: framework,
      request: intents[note].replace(
        "assessment:",
        "assessment using Lean Standard:",
      ),
      patch: {},
    },
    {
      op: note,
      name: unit,
      request: intents[note].replace("assessment:", "assessment at Packing:"),
      patch: {},
    },
    {
      op: action,
      name: framework,
      request: intents[action].replace(
        "assessment:",
        "assessment using Lean Standard:",
      ),
      patch: {},
    },
    {
      op: action,
      name: unit,
      request: intents[action].replace("assessment:", "assessment at Packing:"),
      patch: {},
    },
  ];
  it.each([...lifecycleTargets, ...otherTargets])(
    "strict variants for $op $name",
    async ({ op, name, request, patch }) => {
      const failures: string[] = [];
      const f = fixture(op, patch);
      for (const variant of nameVariants(name)) {
        for (const mode of nameModes) {
          const messages = nameMessages(
            request,
            name,
            variant.value,
            mode,
            "Choose exact record",
          );
          const result = await f.prepare(...messages);
          expect(f.writes).not.toHaveBeenCalled();
          expectUniqueReportCard(result);
          if (result.ok !== variant.ok)
            failures.push(
              mode + " " + variant.value + ": " + JSON.stringify(result),
            );
        }
      }
      expect(failures).toEqual([]);
    },
  );
});

describe("Maturity offered assessment selectors", () => {
  it.each([answer, note, action, complete, submit])(
    "resolves the actual offered label for %s or rejects extensions",
    async (op) => {
      const f = fixture(op, { target: null });
      // Force the initial assessment card, so labels come from the planner,
      // not from independently constructed test strings.
      f.tables.maturity_assessments!.push({
        ...f.a,
        id: randomUUID(),
        started_at: "2026-01-02T00:00:00Z",
      });
      const initial = await f.prepare();
      expect(initial.ok).toBe(false);
      const opts =
        "questionCard" in initial
          ? initial.questionCard?.questions[0]?.options
          : [];
      expect(opts).toHaveLength(2);
      const failures: string[] = [];
      for (const { value } of opts ?? []) {
        if (!value) throw new Error("Expected an offered assessment label");
        const request = intents[op].replace(
          "maturity assessment",
          "maturity assessment " + value,
        );
        for (const variant of nameVariants(value)) {
          for (const mode of nameModes) {
            const result = await f.prepare(
              ...nameMessages(
                request,
                value,
                variant.value,
                mode,
                "Which assessment?",
              ),
            );
            expect(f.writes).not.toHaveBeenCalled();
            expectUniqueReportCard(result);
            if (result.ok !== variant.ok)
              failures.push(
                mode + " " + variant.value + ": " + JSON.stringify(result),
              );
          }
        }
      }
      expect(failures).toEqual([]);
    },
  );
});

it("requires an exact typed card reply and rejects unknown lifecycle selectors", async () => {
  const startFixture = fixture(start);
  const request = "Start a self maturity assessment using Lean Standard";
  expect(
    await startFixture.prepare(
      request,
      "My answers: 1) Which active unit should I use? → at Packing",
    ),
  ).toMatchObject({ ok: false });
  expect(
    await startFixture.prepare(
      request,
      "My answers: 1) Which active unit should I use? → Packing",
    ),
  ).toMatchObject({ ok: true });
  const completion = fixture(complete);
  expect(
    await completion.prepare(
      "Complete the self maturity assessment using Unknown Framework",
    ),
  ).toMatchObject({ ok: false });
  expect(
    await completion.prepare(
      'Complete the self maturity assessment "Unknown Framework"',
    ),
  ).toMatchObject({ ok: false });
  expect(startFixture.writes).not.toHaveBeenCalled();
  expect(completion.writes).not.toHaveBeenCalled();
});

it("treats a time inside an offered assessment label as a reference instead of a content separator", () => {
  expect(
    maturityIntent(
      "Set the self maturity assessment Lean Standard v1 · Self · Packing · started 1 Jan 2026, 00:00:00 · in progress question Are checks visible? to 3",
    ),
  ).toBe(answer);
});

describe("Step 33 review natural request grammar", () => {
  it("distinguishes an actual punctuated area from its shorter sibling", async () => {
    const setup = (requested: string) => {
      const f = fixture(start, { unit: requested });
      const id = randomUUID();
      const siteId = f.c.site.activeSiteId!;
      f.tables.organisation_units!.push({
        ...f.tables.organisation_units![0],
        id,
        name: "Packing.",
        code: "PK2",
        parent_unit_id: siteId,
        unit_type: "area",
      });
      f.tables.maturity_model_version_assessment_scopes!.push({
        ...f.tables.maturity_model_version_assessment_scopes![0],
        id: randomUUID(),
        scope_type: "area",
      });
      scope.mockResolvedValue({ unitIds: [siteId, id] });
      return { f, id };
    };
    const request = intents[start].replace(unit, "Packing.");
    expect([...maturityNames(["Packing."], ["Packing", "Packing."])]).toEqual([
      "packing.",
    ]);
    const { f, id } = setup("Packing.");
    expect(await f.prepare(request)).toMatchObject({
      ok: true,
      leanMaturityPlan: { values: { target_unit_id: id } },
    });
    const wrong = setup("Packing").f;
    expect(await wrong.prepare(request)).toMatchObject({ ok: false });
    expect(wrong.writes).not.toHaveBeenCalled();
  });
  it("retains authored punctuation and courtesy omitted by a shortened note proposal", async () => {
    const f = fixture(note, { note: "Check tomorrow." });
    const result = await f.prepare(intents[note] + ". Thanks");
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      leanMaturityPlan: {
        values: { target_comment_text: "Check tomorrow. Thanks" },
      },
    });
    expect(f.writes).not.toHaveBeenCalled();
  });
  it("preserves a text answer's trailing courtesy as authored", async () => {
    const f = fixture(answer, { answer: "Check tomorrow" });
    f.tables.template_questions![0]!.question_type = "long_text";
    const result = await f.prepare(
      intents[answer].replace(" to 3", " to Check tomorrow please"),
    );
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      leanMaturityPlan: {
        values: { target_text_value: "Check tomorrow please" },
      },
    });
    expect(f.writes).not.toHaveBeenCalled();
  });
  it("preserves question punctuation before exterior courtesy in a card reply", async () => {
    const f = fixture(answer);
    const r = intents[answer].replace('"' + prompt + '"', "");
    expect(
      await f.prepare(
        r,
        "My answers: 1) Which question? → " + prompt + " please",
      ),
    ).toMatchObject({
      ok: true,
      leanMaturityPlan: { values: { target_number_value: 3 } },
    });
  });
  const requests = ops.flatMap((op) =>
    [
      { prefix: "", suffix: " please" },
      { prefix: "", suffix: ", thanks" },
      { prefix: "", suffix: ". Thanks" },
      { prefix: "", suffix: " thank you" },
      { prefix: "Could you ", suffix: "?" },
      { prefix: "Can you please ", suffix: "?" },
      { prefix: "Would you ", suffix: "?" },
      { prefix: "Please ", suffix: "" },
    ].map(({ prefix, suffix }) => {
      const request = prefix
        ? prefix + intents[op][0]!.toLowerCase() + intents[op].slice(1) + suffix
        : intents[op] + suffix;
      return { op, request };
    }),
  );
  it.each(requests)("prepares $op for $request", async ({ op, request }) => {
    const f = fixture(op);
    const result = await f.prepare(request);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    // Terminal courtesy after the explicit free-text delimiter is data, not
    // part of the criterion slot. Retain the full value from the user.
    if (op === note || op === action) {
      const literal = request.split(": ")[1]!;
      expect(result).toMatchObject({
        leanMaturityPlan: {
          values: {
            [op === note ? "target_comment_text" : "target_title"]: literal,
          },
        },
      });
    }
    expect(f.writes).not.toHaveBeenCalled();
  });
  it.each([note, action])(
    "retains full and quoted courtesy content for %s",
    async (op) => {
      const field = op === note ? "note" : "title";
      const content =
        op === note ? "Check tomorrow please" : "Train staff please";
      const f = fixture(op, { [field]: content });
      const command = intents[op].split(": ")[0] + ': "' + content + '"';
      expect(await f.prepare(command)).toMatchObject({
        ok: true,
        leanMaturityPlan: {
          values: {
            [op === note ? "target_comment_text" : "target_title"]: content,
          },
        },
      });
      expect(f.writes).not.toHaveBeenCalled();
    },
  );
  it.each(["Defined please", "Defined?"])(
    "prefers the actual score level %s over a shorter level",
    async (name) => {
      const request = intents[answer].replace(" to 3", " to " + name);
      const f = fixture(answer, { answer: name });
      f.tables.maturity_levels![1]!.name = name;
      expect(await f.prepare(request)).toMatchObject({
        ok: true,
        leanMaturityPlan: { values: { target_number_value: 5 } },
      });
      const wrong = fixture(answer, { answer: "Defined" });
      wrong.tables.maturity_levels![1]!.name = name;
      expect(await wrong.prepare(request)).toMatchObject({ ok: false });
    },
  );
  it.each(["Lean Standard please", "Lean Standard?", "Lean Standard, thanks"])(
    "prefers actual framework name %s, including quotes",
    async (name) => {
      const f = fixture(start, { framework: name });
      f.tables.maturity_models![0]!.display_name = name;
      f.tables.maturity_model_versions![0]!.display_name = name;
      for (const raw of [name, '"' + name + '"']) {
        expect(
          await f.prepare(intents[start].replace(framework, raw)),
        ).toMatchObject({ ok: true });
      }
      const shortened = fixture(start);
      shortened.tables.maturity_models![0]!.display_name = name;
      shortened.tables.maturity_model_versions![0]!.display_name = name;
      expect(
        await shortened.prepare(intents[start].replace(framework, name)),
      ).toMatchObject({ ok: false });
    },
  );
  it.each(
    ops.flatMap((op) =>
      ["Cancel that please.", "Actually cancel that, please."].flatMap(
        (phrase) =>
          (["same message", "card", "next turn"] as const).map((mode) => ({
            op,
            phrase,
            mode,
          })),
      ),
    ),
  )(
    "recognises polite withdrawal $op / $mode / $phrase",
    async ({ op, phrase, mode }) => {
      const f = fixture(op);
      const result = await f.prepare(
        ...cancelMessages(intents[op], phrase, mode),
      );
      expect(result).toMatchObject({
        ok: false,
        message: "Maturity request cancelled.",
      });
      expect(result).not.toHaveProperty("questionCard");
      expect(f.writes).not.toHaveBeenCalled();
    },
  );
  it.each([note, action])(
    "retains a quoted polite cancellation as literal content: %s",
    async (op) => {
      const content = "Cancel that please.";
      const f = fixture(op, { [op === note ? "note" : "title"]: content });
      expect(
        await f.prepare(intents[op].split(": ")[0] + ': "' + content + '"'),
      ).toMatchObject({
        ok: true,
        leanMaturityPlan: {
          values: {
            [op === note ? "target_comment_text" : "target_title"]: content,
          },
        },
      });
      expect(f.writes).not.toHaveBeenCalled();
    },
  );
});

describe("Step 33 second review shared courtesy grammar", () => {
  const separators = [" ", ", ", ". ", "! ", "\n"] as const;
  it("prefers literal framework names ending in any shared courtesy", async () => {
    for (const courtesy of REQUEST_COURTESY_PHRASES) {
      const name = framework + " " + courtesy;
      for (const literal of [name, '"' + name + '"']) {
        const f = fixture(start, { framework: name });
        f.tables.maturity_models![0]!.display_name = name;
        f.tables.maturity_model_versions![0]!.display_name = name;
        expect(
          await f.prepare(intents[start].replace(framework, literal)),
        ).toMatchObject({ ok: true });
        expect(f.writes).not.toHaveBeenCalled();
        const wrong = fixture(start);
        wrong.tables.maturity_models![0]!.display_name = name;
        wrong.tables.maturity_model_versions![0]!.display_name = name;
        expect(
          await wrong.prepare(intents[start].replace(framework, literal)),
        ).toMatchObject({ ok: false });
        expect(wrong.writes).not.toHaveBeenCalled();
      }
    }
  });
  it("recognises the main object independent of an exterior courtesy", () => {
    for (const courtesy of REQUEST_COURTESY_PHRASES)
      for (const separator of separators) {
        expect(
          otherMaturityModule(
            courtesy +
              separator +
              "Start a Gemba walk before the maturity assessment",
          ),
        ).toBe(true);
        expect(
          otherMaturityModule(
            courtesy +
              separator +
              "Start a 5S audit for the maturity assessment area",
          ),
        ).toBe(true);
        expect(
          otherMaturityModule(
            courtesy +
              separator +
              "Start a skills assessment for the maturity assessment",
          ),
        ).toBe(true);
      }
  });

  it.each(ops)(
    "accepts shared courtesy at either request edge for %s",
    async (op) => {
      const failures: string[] = [];
      for (const courtesy of REQUEST_COURTESY_PHRASES)
        for (const separator of separators)
          for (const edge of ["leading", "trailing"] as const) {
            const request =
              edge === "leading"
                ? courtesy + separator + intents[op]
                : intents[op] + separator + courtesy;
            const f = fixture(op);
            const result = await f.prepare(request);
            if (!result.ok) {
              failures.push(request + ": " + JSON.stringify(result));
            } else if ((op === note || op === action) && edge === "trailing") {
              expect(result).toMatchObject({
                leanMaturityPlan: {
                  values: {
                    [op === note ? "target_comment_text" : "target_title"]:
                      request.split(": ")[1],
                  },
                },
              });
            }
            expect(f.writes).not.toHaveBeenCalled();
          }
      expect(failures).toEqual([]);
    },
    60000,
  );
  it.each(ops)(
    "cancels courtesy-qualified withdrawals for %s",
    async (op) => {
      const failures: string[] = [];
      for (const phrase of cancelPhrases)
        for (const courtesy of REQUEST_COURTESY_PHRASES)
          for (const mode of cancelModes)
            for (const cancel of [
              courtesy + ", " + phrase,
              phrase + ", " + courtesy,
            ]) {
              const f = fixture(op);
              const result = await f.prepare(
                ...cancelMessages(intents[op], cancel, mode),
              );
              if (
                result.ok ||
                "questionCard" in result ||
                result.message !== "Maturity request cancelled."
              )
                failures.push(
                  cancel + " / " + mode + ": " + JSON.stringify(result),
                );
              expect(f.writes).not.toHaveBeenCalled();
            }
      expect(failures).toEqual([]);
    },
    60000,
  );
  it.each([note, action])(
    "preserves quoted courtesy/cancellation text in %s",
    async (op) => {
      for (const courtesy of REQUEST_COURTESY_PHRASES) {
        const content = "Cancel that, " + courtesy;
        const f = fixture(op, { [op === note ? "note" : "title"]: content });
        expect(
          await f.prepare(intents[op].split(": ")[0] + ': "' + content + '"'),
        ).toMatchObject({
          ok: true,
          leanMaturityPlan: {
            values: {
              [op === note ? "target_comment_text" : "target_title"]: content,
            },
          },
        });
        expect(f.writes).not.toHaveBeenCalled();
      }
    },
  );
});
