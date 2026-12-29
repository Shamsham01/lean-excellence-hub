import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { isPlanCode } from "@/modules/billing/billing-state";
import { billingStateAllowsPlatformAccess } from "@/modules/billing/entitlements";
import type { BillingState } from "@/modules/billing/types";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import {
  hypothesisTestConclusionLabel,
  hypothesisStatusLabel,
} from "@/lib/problem-solving/hypothesis";
import type {
  WorkspaceHypothesisTestProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import { normalizeStrictName } from "./strict-name-match";
import {
  groundCaseReference,
  resolveCaseProposal,
  groundCatalogueReference,
  nameSlot,
} from "./problem-solving-name-slots";
import { isWithdrawn } from "./withdrawal";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceHypothesisTestProposal;
};
type Base = {
  siteId: string;
  caseId: string;
  caseLabel: string;
  status: string;
  updatedAt: string;
  unitId: string;
  siteUnitId: string;
  hypothesisId: string;
  hypothesisStatus: string;
  hypothesisUpdatedAt: string;
  hypothesisStatement: string;
  preparedAt: number;
};
type ExistingTest = {
  testId: string;
  testQuestion: string;
  testUpdatedAt: string;
  completedDate: string | null;
  cancelledAt: string | null;
  voidedAt: string | null;
};
export type HypothesisTestPlan = Base &
  (
    | {
        operation: "create";
        testQuestion: string;
        expectedResult: string;
        method: string;
        ownerId: string;
        ownerLabel: string;
        plannedDate: string | null;
        existingTestIds: string[];
        mutationKey: string;
      }
    | (ExistingTest & {
        operation: "complete";
        actualResult: string;
        conclusion: "supports" | "refutes" | "inconclusive";
      })
    | (ExistingTest & { operation: "cancel"; reason: string })
  );

const unverifiable =
  "The hypothesis test could not be verified safely. Check the case before trying again.";
const stale =
  "This hypothesis test plan changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to manage hypothesis tests for this Problem Solving case.";
const pendingExists =
  "A pending test already exists for this hypothesis. Complete or cancel it first.";
const duplicate =
  "A test with this question already exists for this hypothesis.";
const closed =
  "Only draft or active Problem Solving cases can accept hypothesis test changes.";
const terminal = "Tests cannot be changed for a terminal hypothesis.";
const notPending =
  "Only pending hypothesis tests can be completed or cancelled.";
const notFound =
  "I couldn't find that Problem Solving case, hypothesis or test at this site.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const open = (r: { status: string }) => ["draft", "active"].includes(r.status);
const testable = (r: { status: string }) =>
  ["proposed", "testing", "supported"].includes(r.status);
const uuid = z.string().uuid();
const idPattern = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const visible = (v: string) =>
  v
    .replace(idPattern, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
const shortLabel = (v: string) => {
  const safe = visible(v);
  return safe.length > 160 ? safe.slice(0, 159).trimEnd() + "…" : safe;
};
function userAnswerTexts(texts: readonly string[]) {
  return texts.flatMap((text) =>
    text.startsWith("My answers: ")
      ? text
          .slice("My answers: ".length)
          .split(/; (?=\d+\) )/u)
          .flatMap((part) => {
            const arrow = part.indexOf(" → ");
            return arrow >= 0 ? [part.slice(arrow + 3)] : [];
          })
      : [text],
  );
}
function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  options: WorkspaceQuestion["options"] = [],
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "hypothesis_test_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
type Row<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Row"];
const caseFields =
  "id,organisation_id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,updated_at" as const;
type Case = Pick<
  Row<"problem_solving_cases">,
  | "id"
  | "organisation_id"
  | "case_number"
  | "title"
  | "status"
  | "organisation_unit_id"
  | "site_unit_id"
  | "owner_membership_id"
  | "updated_at"
>;
type Hypothesis = Pick<
  Row<"problem_solving_hypotheses">,
  | "id"
  | "organisation_id"
  | "problem_solving_case_id"
  | "statement"
  | "status"
  | "updated_at"
>;
type Test = Row<"problem_solving_hypothesis_tests">;
const hypothesisFields =
  "id,organisation_id,problem_solving_case_id,statement,status,updated_at" as const;
const testFields =
  "id,organisation_id,problem_solving_case_id,hypothesis_id,test_question,expected_result,method,owner_membership_id,planned_date,completed_date,actual_result,conclusion,created_by_membership_id,created_at,updated_at,cancelled_at,cancelled_by_membership_id,cancelled_reason,voided_at,voided_by_membership_id,voided_reason,completed_by_membership_id" as const;
const caseLabel = (r: Case) =>
  [r.case_number, r.title].filter(Boolean).join(" · ");
const isPending = (r: Test) =>
  r.completed_date === null && r.cancelled_at === null && r.voided_at === null;

async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before changing a hypothesis test in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. Hypothesis tests cannot be changed.",
    );
  } else {
    const billing = await c.supabase.rpc("get_current_organisation_billing");
    const row = billing.data?.[0];
    requireValid(
      !billing.error &&
        row &&
        row.organisation_id === c.organisationId &&
        row.organisation_status === "active" &&
        isPlanCode(row.plan_code) &&
        billingStateAllowsPlatformAccess(row.billing_state as BillingState) &&
        (row.billing_state !== "past_due" ||
          row.grace_expires_at == null ||
          Date.parse(row.grace_expires_at) > Date.now()),
      "LeanAI requires an active trial or subscription.",
    );
  }
  const entitlement = await assertPlanModuleWrite("problem_solving");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(
    resolved.unitIds?.includes(site.id),
    "The active site could not be verified.",
  );
  return { site, unitIds: resolved.unitIds! };
}
const inScope = (c: Context, row: Case, units: string[]) =>
  row.organisation_id === c.organisationId &&
  row.site_unit_id !== null &&
  units.includes(row.site_unit_id) &&
  units.includes(row.organisation_unit_id);
async function cases(c: Context, units: string[]) {
  const all: Case[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_cases")
      .select(caseFields)
      .eq("organisation_id", c.organisationId)
      .in("site_unit_id", units)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, unverifiable);
    all.push(...r.data.filter((row) => inScope(c, row, units)));
    if (r.data.length < 500) return all;
  }
}
async function readCase(c: Context, id: string, units: string[]) {
  const r = await c.supabase
    .from("problem_solving_cases")
    .select(caseFields)
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", units)
    .maybeSingle();
  requireValid(!r.error, unverifiable);
  return r.data && inScope(c, r.data, units) && r.data.id === id
    ? r.data
    : null;
}
async function permitted(c: Context, row: Case) {
  requireValid(
    row.owner_membership_id === c.membershipId ||
      (await currentMemberHasScopedPermission("problem_solving.manage")) ||
      (await currentMemberHasScopedPermission(
        "problem_solving.manage",
        row.organisation_unit_id,
      )),
    denied,
  );
}
async function hypotheses(c: Context, id: string) {
  const all: Hypothesis[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_hypotheses")
      .select(hypothesisFields)
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, unverifiable);
    requireValid(
      r.data.every(
        (row) =>
          row.organisation_id === c.organisationId &&
          row.problem_solving_case_id === id,
      ),
      unverifiable,
    );
    all.push(...r.data);
    if (r.data.length < 500) return all;
  }
}
async function tests(c: Context, id: string, hs: Hypothesis[]) {
  const all: Test[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_hypothesis_tests")
      .select(testFields)
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, unverifiable);
    requireValid(
      r.data.every(
        (row) =>
          row.organisation_id === c.organisationId &&
          row.problem_solving_case_id === id &&
          hs.some((h) => h.id === row.hypothesis_id),
      ),
      unverifiable,
    );
    all.push(...r.data);
    if (r.data.length < 500) return all;
  }
}
// Full text or a unique redacted short label, never an ID. Colliding labels
// cannot be offered: a Question Card answer must resolve exactly one record.
function match<T>(all: T[], value: string, label: (r: T) => string) {
  return all.filter(
    (r) =>
      normalizeStrictName(label(r)) === normalizeStrictName(value) ||
      normalizeStrictName(shortLabel(label(r))) === normalizeStrictName(value),
  );
}
function choices<T>(rows: T[], all: T[], label: (r: T) => string) {
  return rows
    .flatMap((r) => {
      const value = shortLabel(label(r));
      return value && match(all, value, label).length === 1
        ? [{ label: value, value }]
        : [];
    })
    .slice(0, 6);
}
function caseChoices(rows: Case[], all: Case[]) {
  return rows
    .flatMap((r) => {
      const value = shortLabel(r.case_number || r.title);
      return value && caseMatches(all, value).length === 1
        ? [{ label: shortLabel(caseLabel(r)), value }]
        : [];
    })
    .slice(0, 6);
}
function caseMatches(all: Case[], s: string) {
  const numbers = all.filter(
    (r) =>
      r.case_number &&
      normalizeStrictName(r.case_number) === normalizeStrictName(s),
  );
  return numbers.length
    ? numbers
    : all.filter(
        (r) =>
          normalizeStrictName(r.title) === normalizeStrictName(s) ||
          normalizeStrictName(caseLabel(r)) === normalizeStrictName(s) ||
          normalizeStrictName(shortLabel(r.title)) === normalizeStrictName(s),
      );
}
function choose<T>(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  rows: T[],
  all: T[],
  label: (r: T) => string,
) {
  const opts = choices(rows, all, label);
  return opts.length
    ? question(field, prompt, opts)
    : fail(
        "A unique safe choice could not be offered. Open the Problem Solving case page.",
      );
}
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
async function resolveOwner(
  c: Context,
  name: string | null,
  texts?: readonly string[],
) {
  const ownerSlots = (text: string) => [
    nameSlot(
      text,
      /\b(?:owner\s*[:=]?|owned\s+by|assign\s+(?:it|the test)\s+to)\s+/i,
      /,\s*planned date\b|;\s*(?:planned date|date)\b/i,
    ),
  ];
  if (
    name === null ||
    (texts ? normalizeStrictName(name) : key(name)) === "me"
  ) {
    if (name && texts)
      requireValid(
        groundCatalogueReference(
          texts,
          name,
          [{ id: c.membershipId, name: "Me" }],
          ownerSlots,
          /(?:who|which|what).*owner/i,
        ),
        "The owner was not uniquely found.",
      );
    return { id: c.membershipId, label: "Me" };
  }
  const found = new Map<string, Person>();
  for (let page = 1; ; page++) {
    const r = await c.supabase.rpc(
      "get_people_directory",
      withActiveSiteRpcArgs(
        { target_page: page, target_page_size: 100, target_status: "active" },
        c.site,
      ),
    );
    const data = r.data as {
      people?: Person[];
      total_count?: number;
      page_size?: number;
    } | null;
    requireValid(
      !r.error &&
        data &&
        Array.isArray(data.people) &&
        typeof data.total_count === "number",
      "The site people directory is unavailable.",
    );
    for (const p of data.people)
      if (
        p.status === "active" &&
        uuid.safeParse(p.membership_id).success &&
        p.display_name
      )
        found.set(p.membership_id, p);
    if (
      page * (data.page_size ?? 100) >= data.total_count ||
      !data.people.length
    )
      break;
  }
  const entries = [...found.values()].map((person) => ({
    ...person,
    id: person.membership_id,
    name: person.display_name!,
  }));
  const exactSavedOwner = entries.filter(
    (entry) => key(entry.name) === key(name),
  );
  const person = texts
    ? groundCatalogueReference(
        texts,
        name,
        entries,
        ownerSlots,
        /(?:who|which|what).*owner/i,
      )
    : exactSavedOwner.length === 1
      ? exactSavedOwner[0]
      : null;
  requireValid(
    person,
    "The owner was not uniquely found in the active site directory. Try the exact name or Me.",
  );
  return { id: person.membership_id, label: person.display_name! };
}
const realDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
function createGate(ts: Test[], question: string) {
  requireValid(
    !ts.some((t) => t.completed_date === null && t.cancelled_at === null),
    pendingExists,
  );
  requireValid(
    !ts.some(
      (t) =>
        t.cancelled_at === null &&
        t.voided_at === null &&
        t.test_question.trim().toLowerCase() === question.trim().toLowerCase(),
    ),
    duplicate,
  );
}

export async function prepareWorkspaceHypothesisTest(
  c: Context & { userTexts: readonly string[] },
) {
  for (const message of [...c.userTexts].reverse()) {
    if (isWithdrawn(message, { allowBareNo: /^my answers:/i.test(message) }))
      return fail("OK, I won't make that change.");
    if (
      /^(?:(?:please|actually)[, ]+)*(?:(?:can|could|would)\s+you\s+)?(?:create|plan|add|complete|record|finish|cancel)\s+(?:an?\s+|the\s+)?(?:hypothesis\s+)?test\b/i.test(
        message,
      )
    )
      break;
  }
  try {
    const { site, unitIds } = await scope(c);
    const texts = userAnswerTexts(c.userTexts);
    const explicitAnswers = userAnswerTexts(
      c.userTexts.filter((t) => t.startsWith("My answers: ")),
    );
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    const isCreate =
      c.proposal.type === "problem_solving.create_hypothesis_test";
    const isComplete =
      c.proposal.type === "problem_solving.complete_hypothesis_test";
    const d = isCreate
      ? c.proposal.hypothesis_test_create
      : isComplete
        ? c.proposal.hypothesis_test_complete
        : c.proposal.hypothesis_test_cancel;
    requireValid(d, unverifiable);
    if (
      !isCreate &&
      !isComplete &&
      (!texts.some(
        (t) =>
          /\bcancel\b/i.test(t) &&
          /\btest\b/i.test(t) &&
          !/\b(?:proposal|draft card|approval)\b/i.test(t) &&
          !/\b(?:do not|don't|never|not)\s+cancel\b/i.test(t),
      ) ||
        /\b(?:do not|don't|never|not)\s+cancel\b/i.test(latest) ||
        /\bcancel\b.*\b(?:proposal|approval|draft card)\b/i.test(latest))
    )
      return fail("Ask explicitly to cancel an existing hypothesis test.");
    if (
      new Set(latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [])
        .size > 1
    )
      return fail(
        "Change a hypothesis test in one Problem Solving case per proposal.",
      );
    const all = await cases(c, unitIds);
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case is this test for?",
        caseChoices(all.filter(open), all),
      );
    if (!d.target) return askCase();
    const exactCase = resolveCaseProposal(all, d.target);
    const matches = exactCase ? [exactCase] : caseMatches(all, d.target);
    if (!matches.length) return fail(notFound);
    if (matches.length !== 1) {
      const opts = caseChoices(matches, all);
      return opts.length >= 2
        ? question(
            "case_reference",
            "Which Problem Solving case did you mean?",
            opts,
          )
        : fail("The case reference is ambiguous. Open the case page.");
    }
    const row = matches[0]!;
    requireValid(open(row), closed);
    await permitted(c, row);
    const groundedCase = groundCaseReference(
      c.userTexts,
      d.target,
      all,
      (text) => {
        const explicitCase = nameSlot(
          text,
          /\b(?:on|in|for)\s+(?:the\s+)?case\s+/i,
          /\s+for\s+|;\s*(?:test|hypothesis|result|reason)\s*:/i,
        );
        if (explicitCase) return [explicitCase];
        return [
          nameSlot(
            text,
            /\b(?:create|plan|add|complete|cancel|record|finish)\s+(?:an?\s+|the\s+)?(?:hypothesis\s+)?test\s+(?:on|in|for)\s+(?:the\s+)?(?:case\s+)?/i,
            /\s+for\s+|;\s*test\s*:|\s+hypothesis\s*:/i,
          ),
          nameSlot(text, /\bcase\s*:\s*/i, /;\s*(?:hypothesis|test)\s*:/i),
        ];
      },
      Object.entries(d)
        .filter(([field]) =>
          [
            "test_question",
            "expected_result",
            "method",
            "actual_result",
            "reason",
          ].includes(field),
        )
        .map(([, value]) => (typeof value === "string" ? value : null)),
    );
    if (groundedCase?.id !== row.id) return askCase();
    const hs = await hypotheses(c, row.id);
    const ts = await tests(c, row.id, hs);
    const askH = () =>
      choose(
        "hypothesis_test_hypothesis",
        "Which hypothesis is this test for?",
        hs.filter(testable),
        hs,
        (h) => h.statement,
      );
    let h: Hypothesis | undefined;
    if (d.hypothesis) {
      const selectedHypothesis = groundCatalogueReference(
        c.userTexts,
        d.hypothesis,
        hs.map((row) => ({
          ...row,
          name: row.statement,
          label: shortLabel(row.statement),
        })),
        (text) => [
          nameSlot(
            text,
            /\bhypothesis\s*:\s*/i,
            /;\s*(?:test|expected|method|result|reason)\s*:/i,
          ),
          nameSlot(
            text,
            /\b(?:create|plan|add|complete|cancel|record|finish)\s+(?:an?\s+|the\s+)?(?:hypothesis\s+)?test\s+(?:on|in|for)\s+.*?\bfor\s+(?:the\s+)?(?:hypothesis\s+)?/i,
            /;\s*test\s*:/i,
          ),
          nameSlot(
            text,
            /\bfor\s+(?:the\s+)?hypothesis\s+/i,
            /\s+(?:on|in)\s+(?:the\s+)?case\s+|;\s*test\s*:/i,
          ),
        ],
        /(?:which|what).*hypothesis(?!\s+test)/i,
      );
      if (!selectedHypothesis) return askH();
      h = selectedHypothesis;
      requireValid(h && testable(h), terminal);
    }
    let selected: Test | undefined;
    if (!isCreate) {
      const eligible = ts.filter(
        (t) =>
          isPending(t) &&
          hs.some((x) => x.id === t.hypothesis_id && testable(x)) &&
          (!h || t.hypothesis_id === h.id),
      );
      const askTest = () =>
        choose(
          "hypothesis_test_target",
          "Which pending hypothesis test?",
          eligible,
          ts,
          (t) => t.test_question,
        );
      if ("test" in d && d.test) {
        const groundedTest = groundCatalogueReference(
          c.userTexts,
          d.test,
          ts.map((row) => ({
            ...row,
            name: row.test_question,
            label: shortLabel(row.test_question),
          })),
          (text) => [
            nameSlot(
              text,
              /(?:^|;\s*)test\s*:\s*/i,
              /;\s*(?:expected|method|result|reason)\s*:/i,
            ),
            nameSlot(
              text,
              /\b(?:complete|cancel|finish)\s+(?:the\s+)?(?:hypothesis\s+)?test\s+(?!on\s|for\s|in\s)/i,
              /\s+(?:on|in|for)\s+(?:the\s+)?(?:case\s+)?|;\s*(?:result|reason)\s*:/i,
            ),
          ],
          /(?:which|what).*(?:pending.*test|hypothesis test)/i,
        );
        if (!groundedTest) return askTest();
        selected = groundedTest;
        requireValid(selected && isPending(selected), notPending);
        if (h && selected.hypothesis_id !== h.id) return askTest();
      } else if (h && eligible.length === 1) selected = eligible[0];
      else return askTest();
      h = hs.find((x) => x.id === selected?.hypothesis_id);
      requireValid(h && testable(h), terminal);
    }
    if (!h) return askH();
    // Field grounding excludes the selected case/hypothesis/test from the
    // user's remaining text; explicit Question Card answers still count.
    const ground = (
      v: string | null | undefined,
      exclude: (string | null | undefined)[] = [],
    ): v is string =>
      !!v &&
      texts.some((t) => {
        if (key(t) === key(v) && explicitAnswers.some((a) => key(a) === key(v)))
          return true;
        let rest = key(t);
        for (const s of [
          d.target,
          row.case_number,
          row.title,
          d.hypothesis,
          h!.statement,
          ...exclude,
        ])
          if (s) rest = rest.replaceAll(key(s), " ");
        return rest.includes(key(v));
      });
    requireValid(row.site_unit_id, unverifiable);
    const base: Base = {
      siteId: site.id,
      caseId: row.id,
      caseLabel: visible(caseLabel(row)),
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.organisation_unit_id,
      siteUnitId: row.site_unit_id,
      hypothesisId: h.id,
      hypothesisStatus: h.status,
      hypothesisUpdatedAt: h.updated_at,
      hypothesisStatement: h.statement,
      preparedAt: Date.now(),
    };
    let plan: HypothesisTestPlan;
    const changes = [
      { label: "Problem Solving case", value: base.caseLabel },
      { label: "Hypothesis", value: visible(h.statement) },
    ];
    let title: string, note: string;
    if (isCreate && "test_question" in d) {
      const existing = ts.filter((t) => t.hypothesis_id === h!.id);
      requireValid(
        !existing.some(
          (t) => t.completed_date === null && t.cancelled_at === null,
        ),
        pendingExists,
      );
      if (!ground(d.test_question))
        return question(
          "hypothesis_test_question",
          "What question should the test answer?",
        );
      if (!ground(d.expected_result, [d.test_question]))
        return question(
          "hypothesis_test_expected_result",
          "What is the expected result?",
        );
      if (!ground(d.method, [d.test_question, d.expected_result]))
        return question(
          "hypothesis_test_method",
          "How will the test be performed?",
        );
      if (
        !d.owner &&
        /\b(?:owner\s*[:=]|assign\s+(?:it|the test)\s+to|owned\s+by)\s*\S/i.test(
          latest,
        )
      )
        return question(
          "hypothesis_test_owner",
          "Who should own the test? Use an exact name or Me.",
        );
      let owner;
      try {
        owner = await resolveOwner(c, d.owner, c.userTexts);
      } catch {
        return question(
          "hypothesis_test_owner",
          "Which active site member should own the test? Use an exact name or Me.",
        );
      }
      if (
        d.planned_date &&
        (!realDate(d.planned_date) ||
          !ground(d.planned_date, [
            d.test_question,
            d.expected_result,
            d.method,
            d.owner,
          ]))
      )
        return question(
          "hypothesis_test_planned_date",
          "What planned date? Use YYYY-MM-DD.",
        );
      if (
        !d.planned_date &&
        texts.some((t) =>
          /\b(?:today|tomorrow|next\s+(?:week|month)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december))\b/i.test(
            [
              d.test_question,
              d.expected_result,
              d.method,
              d.owner,
              d.target,
              d.hypothesis,
            ].reduce<string>(
              (acc, v) => (v ? acc.replaceAll(key(v), " ") : acc),
              key(t),
            ),
          ),
        )
      )
        return question(
          "hypothesis_test_planned_date",
          "What planned date? Use YYYY-MM-DD.",
        );
      createGate(existing, d.test_question);
      plan = {
        ...base,
        operation: "create",
        testQuestion: d.test_question.trim(),
        expectedResult: d.expected_result.trim(),
        method: d.method.trim(),
        ownerId: owner.id,
        ownerLabel: owner.label,
        plannedDate: d.planned_date,
        existingTestIds: existing.map((t) => t.id).sort(),
        mutationKey: "leanai-hypothesis-test:" + randomUUID(),
      };
      changes.push(
        { label: "Test question", value: visible(plan.testQuestion) },
        { label: "Expected result", value: visible(plan.expectedResult) },
        { label: "Method", value: visible(plan.method) },
        { label: "Owner", value: visible(plan.ownerLabel) },
        { label: "Planned date", value: plan.plannedDate ?? "Not specified" },
        {
          label: "Hypothesis status",
          value:
            h.status === "proposed"
              ? "Proposed → Testing"
              : hypothesisStatusLabel(h.status) + " (unchanged)",
        },
      );
      title = "Create hypothesis test";
      note = "The test will be planned on the existing hypothesis.";
    } else {
      requireValid(selected, notFound);
      const saved = {
        testId: selected.id,
        testQuestion: selected.test_question,
        testUpdatedAt: selected.updated_at,
        completedDate: selected.completed_date,
        cancelledAt: selected.cancelled_at,
        voidedAt: selected.voided_at,
      };
      changes.push({
        label: "Test question",
        value: visible(selected.test_question),
      });
      if (isComplete && "actual_result" in d) {
        if (
          !ground(d.actual_result, [
            selected.test_question,
            selected.expected_result,
          ])
        )
          return question(
            "hypothesis_test_actual_result",
            "What was the actual result?",
          );
        if (
          !ground(d.conclusion, [
            selected.test_question,
            selected.expected_result,
            d.actual_result,
          ])
        )
          return question(
            "hypothesis_test_conclusion",
            "What was the conclusion?",
            ["supports", "refutes", "inconclusive"].map((value) => ({
              label: hypothesisTestConclusionLabel(value),
              value,
            })),
          );
        plan = {
          ...base,
          ...saved,
          operation: "complete",
          actualResult: d.actual_result.trim(),
          conclusion: d.conclusion,
        };
        changes.push(
          {
            label: "Expected result",
            value: visible(selected.expected_result ?? "Not specified"),
          },
          { label: "Actual result", value: visible(plan.actualResult) },
          {
            label: "Conclusion",
            value: hypothesisTestConclusionLabel(plan.conclusion),
          },
        );
        title = "Complete hypothesis test";
        note = "Completing the test does not verify or reject the hypothesis.";
      } else {
        requireValid("reason" in d, unverifiable);
        if (!ground(d.reason, [selected.test_question]))
          return question(
            "hypothesis_test_cancel_reason",
            "Why should the test be cancelled?",
          );
        plan = {
          ...base,
          ...saved,
          operation: "cancel",
          reason: d.reason.trim(),
        };
        changes.push({
          label: "Cancellation reason",
          value: visible(plan.reason),
        });
        title = "Cancel hypothesis test";
        note =
          "The test will remain on the case as cancelled and cannot be completed afterwards.";
      }
    }
    return {
      ok: true as const,
      hypothesisTestPlan: plan,
      preview: {
        title: title + " for " + visible(site.name),
        target: "Problem Solving",
        changes,
        note,
      },
    };
  } catch (e) {
    return exception(e);
  }
}

const pending = new Set<string>();
const attempts = new Map<string, number>();
function mapError(error: unknown) {
  const e = error as { code?: string; message?: string };
  const message = e?.message ?? "";
  if (e?.code === "42501")
    return /trial|read.only/i.test(message)
      ? "This trial is read-only. Hypothesis tests cannot be changed."
      : denied;
  if (e?.code === "P0002" || e?.code === "23503") return notFound;
  if (e?.code === "55000" || e?.code === "23505") {
    if (/pending|ps_hypothesis_tests_one_pending_idx/i.test(message))
      return pendingExists;
    if (/question/i.test(message)) return duplicate;
    return "The hypothesis test is no longer eligible for this change. Open the case to check its current state.";
  }
  if (e?.code === "22023" || e?.code === "23514")
    return "The hypothesis test information is invalid. Request a new proposal.";
  return unverifiable;
}
const fresh = (t: string | null, p: HypothesisTestPlan) =>
  !!t && Date.parse(t) >= p.preparedAt;
export async function validateHypothesisTestReceipt(
  c: Context,
  p: HypothesisTestPlan,
  receiptId?: string,
) {
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    requireValid(
      c.proposal.type === "problem_solving." + p.operation + "_hypothesis_test",
      stale,
    );
    const row = await readCase(c, p.caseId, unitIds);
    requireValid(
      row &&
        row.organisation_unit_id === p.unitId &&
        row.site_unit_id === p.siteUnitId,
      stale,
    );
    await permitted(c, row);
    const hs = await hypotheses(c, p.caseId);
    requireValid(
      hs.some((h) => h.id === p.hypothesisId),
      stale,
    );
    if (p.operation === "create") {
      const owner = await resolveOwner(c, p.ownerLabel);
      requireValid(owner.id === p.ownerId, stale);
      if (receiptId) {
        const ts = await tests(c, p.caseId, hs);
        requireValid(
          ts.some(
            (t) => t.id === receiptId && t.hypothesis_id === p.hypothesisId,
          ),
          stale,
        );
      }
    } else {
      const ts = await tests(c, p.caseId, hs);
      requireValid(
        ts.some((t) => t.id === p.testId && t.hypothesis_id === p.hypothesisId),
        stale,
      );
    }
    return { ok: true as const };
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceHypothesisTest(
  c: Context,
  p: HypothesisTestPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("A hypothesis test is already being saved for this case.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v <= Date.now()) attempts.delete(k);
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    requireValid(
      c.proposal.type === "problem_solving." + p.operation + "_hypothesis_test",
      stale,
    );
    const row = await readCase(c, p.caseId, unitIds);
    requireValid(
      row &&
        open(row) &&
        row.status === p.status &&
        row.updated_at === p.updatedAt &&
        row.organisation_unit_id === p.unitId &&
        row.site_unit_id === p.siteUnitId,
      stale,
    );
    await permitted(c, row);
    const hs = await hypotheses(c, p.caseId);
    const h = hs.find((h) => h.id === p.hypothesisId);
    requireValid(
      h && testable(h) && h.statement === p.hypothesisStatement,
      stale,
    );
    const ts = await tests(c, p.caseId, hs);
    if (p.operation === "create") {
      const owner = await resolveOwner(c, p.ownerLabel);
      requireValid(owner.id === p.ownerId, stale);
    }
    const success = async (
      id: string,
      alreadyCreated = false,
      verified = true,
    ) => {
      let readable = false;
      try {
        readable = !!(await readCase(c, p.caseId, unitIds));
      } catch {
        /* successful RPC; portfolio fallback */
      }
      return {
        ok: true as const,
        id,
        label:
          visible(p.testQuestion) +
          (p.operation === "complete"
            ? " · " + hypothesisTestConclusionLabel(p.conclusion)
            : ""),
        href: readable
          ? "/platform/problem-solving/" + p.caseId
          : "/platform/problem-solving",
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
        ...(!verified
          ? {
              warning:
                "The hypothesis test was saved, but it could not be verified on the case. Check the case page.",
            }
          : {}),
      };
    };
    const recover = async (list: Test[]) => {
      if (p.operation === "create") {
        const own = list.filter(
          (t) =>
            t.hypothesis_id === p.hypothesisId &&
            !p.existingTestIds.includes(t.id) &&
            t.created_by_membership_id === c.membershipId,
        );
        const matches = own.filter(
          (t) =>
            fresh(t.created_at, p) &&
            t.test_question.trim() === p.testQuestion.trim() &&
            t.expected_result?.trim() === p.expectedResult.trim() &&
            t.method?.trim() === p.method.trim() &&
            t.owner_membership_id === p.ownerId &&
            t.planned_date === p.plannedDate &&
            isPending(t),
        );
        if (!own.length) return null;
        if (matches.length !== 1 || own.length !== 1) return fail(unverifiable);
        return success(matches[0]!.id, true);
      }
      const t = list.find(
        (t) =>
          t.id === p.testId &&
          t.hypothesis_id === p.hypothesisId &&
          t.test_question === p.testQuestion,
      );
      if (!t) return null;
      const matched =
        p.operation === "complete"
          ? t.completed_date !== null &&
            t.completed_by_membership_id === c.membershipId &&
            t.actual_result?.trim() === p.actualResult.trim() &&
            t.conclusion === p.conclusion &&
            t.cancelled_at === null &&
            t.voided_at === null &&
            fresh(t.updated_at, p)
          : t.cancelled_at !== null &&
            fresh(t.cancelled_at, p) &&
            t.cancelled_by_membership_id === c.membershipId &&
            t.cancelled_reason?.trim() === p.reason.trim() &&
            t.completed_date === null &&
            t.voided_at === null;
      return matched ? success(t.id, true) : null;
    };
    // Creating a test legitimately changes a proposed hypothesis to testing.
    // A recovered replay may recognize only that precise transition.
    const unchanged =
      h.status === p.hypothesisStatus && h.updated_at === p.hypothesisUpdatedAt;
    const advanced =
      p.operation === "create" &&
      p.hypothesisStatus === "proposed" &&
      h.status === "testing" &&
      fresh(h.updated_at, p);
    requireValid(unchanged || advanced, stale);
    if (p.operation === "create")
      requireValid(
        p.existingTestIds.every((id) =>
          ts.some((t) => t.id === id && t.hypothesis_id === p.hypothesisId),
        ),
        stale,
      );
    const previous = await recover(ts);
    if (previous) return previous;
    if (attempts.has(attemptKey)) return fail(unverifiable);
    requireValid(unchanged, stale);
    if (p.operation === "create") {
      const current = ts.filter((t) => t.hypothesis_id === p.hypothesisId);
      requireValid(
        p.existingTestIds.every((id) => current.some((t) => t.id === id)),
        stale,
      );
      createGate(current, p.testQuestion);
      requireValid(
        current.every((t) => p.existingTestIds.includes(t.id)),
        stale,
      );
    } else {
      const t = ts.find(
        (t) => t.id === p.testId && t.hypothesis_id === p.hypothesisId,
      );
      requireValid(
        t &&
          t.test_question === p.testQuestion &&
          t.updated_at === p.testUpdatedAt &&
          t.completed_date === p.completedDate &&
          t.cancelled_at === p.cancelledAt &&
          t.voided_at === p.voidedAt,
        stale,
      );
      requireValid(isPending(t), notPending);
    }
    attempts.set(attemptKey, p.preparedAt + 31 * 60 * 1000);
    let error: unknown;
    try {
      if (p.operation === "create") {
        const r = await c.supabase.rpc("create_hypothesis_test", {
          target_hypothesis_id: p.hypothesisId,
          target_test_question: p.testQuestion,
          target_expected_result: p.expectedResult,
          target_method: p.method,
          target_owner_membership_id: p.ownerId,
          target_planned_date: p.plannedDate as unknown as string,
          target_mutation_key: p.mutationKey,
        });
        if (!r.error && uuid.safeParse(r.data).success) {
          const id = r.data!;
          // Known return UUID, but confirm the row's relationship before returning.
          try {
            const verified = await c.supabase
              .from("problem_solving_hypothesis_tests")
              .select(testFields)
              .eq("organisation_id", c.organisationId)
              .eq("id", id)
              .eq("problem_solving_case_id", p.caseId)
              .eq("hypothesis_id", p.hypothesisId)
              .maybeSingle();
            if (
              !verified.error &&
              verified.data?.id === id &&
              verified.data.organisation_id === c.organisationId &&
              verified.data.problem_solving_case_id === p.caseId &&
              verified.data.hypothesis_id === p.hypothesisId
            )
              return success(id);
          } catch {
            /* recover from a fresh read below */
          }
        }
        error = r.error;
      } else {
        const r =
          p.operation === "complete"
            ? await c.supabase.rpc("complete_hypothesis_test", {
                target_hypothesis_test_id: p.testId,
                target_actual_result: p.actualResult,
                target_conclusion: p.conclusion,
              })
            : await c.supabase.rpc("cancel_hypothesis_test", {
                target_test_id: p.testId,
                target_reason: p.reason,
              });
        if (!r.error && r.data === true) return success(p.testId);
        error = r.error;
      }
    } catch (e) {
      error = e;
    }
    try {
      const reread = await hypotheses(c, p.caseId);
      const recovered = await recover(await tests(c, p.caseId, reread));
      if (recovered) return recovered;
    } catch {
      return fail(unverifiable);
    }
    return fail(mapError(error));
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
