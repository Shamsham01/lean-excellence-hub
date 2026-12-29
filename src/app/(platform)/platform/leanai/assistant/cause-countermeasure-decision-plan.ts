import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { isPlanCode } from "@/modules/billing/billing-state";
import { billingStateAllowsPlatformAccess } from "@/modules/billing/entitlements";
import type { BillingState } from "@/modules/billing/types";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import {
  evaluateVerifyEligibility,
  requiresDifferentCauseReviewer,
  DIFFERENT_CAUSE_REVIEWER_MESSAGE,
  hasSupportingCompletedTest,
} from "@/lib/problem-solving/hypothesis-verification-rules";
import { currentConditionCategoryLabel } from "@/lib/problem-solving/types";
import type {
  WorkspaceCauseCountermeasureDecisionProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  normalizeStrictName,
  cardAnswerValues,
  resolveStrictName,
  resolveRequestName,
  type StrictNameEntry,
} from "./strict-name-match";
import {
  groundCaseReference,
  resolveCaseProposal,
  isCaseCorrection,
  groundCatalogueReference,
  nameSlot,
} from "./problem-solving-name-slots";
import { isWithdrawn } from "./withdrawal";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceCauseCountermeasureDecisionProposal;
};
const unverifiable =
  "The decision could not be verified safely. Check the case before trying again.";
const stale =
  "This case or decision changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to make this decision for this Problem Solving case.";
const notFound =
  "I couldn't find that Problem Solving case or record at this site.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const open = (r: { status: string }) => ["draft", "active"].includes(r.status);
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
          id: "cause_decision_q",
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
  "id,organisation_id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,facilitator_membership_id,severity,updated_at" as const;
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
  | "facilitator_membership_id"
  | "severity"
  | "updated_at"
>;
type Test = Row<"problem_solving_hypothesis_tests">;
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
    "Choose a specific site before making a Problem Solving decision in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. Problem Solving decisions cannot be changed.",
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
type Hypothesis = Row<"problem_solving_hypotheses">;
async function hypotheses(c: Context, id: string) {
  const result: Hypothesis[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_hypotheses")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (row) =>
            row.organisation_id === c.organisationId &&
            row.problem_solving_case_id === id,
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}
type Item = Row<"problem_solving_current_condition_items">;
async function items(c: Context, id: string) {
  const result: Item[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_current_condition_items")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (row) =>
            row.organisation_id === c.organisationId && row.case_id === id,
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}
type Countermeasure = Row<"problem_solving_countermeasures">;
async function countermeasures(c: Context, id: string) {
  const result: Countermeasure[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_countermeasures")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (row) =>
            row.organisation_id === c.organisationId &&
            row.problem_solving_case_id === id,
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}
async function tests(c: Context, id: string) {
  const result: Test[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_hypothesis_tests")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (row) =>
            row.organisation_id === c.organisationId &&
            row.problem_solving_case_id === id,
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}
type Evidence = Row<"problem_solving_evidence_links">;
async function evidence(c: Context, id: string) {
  const result: Evidence[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_evidence_links")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (row) =>
            row.organisation_id === c.organisationId &&
            row.problem_solving_case_id === id,
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}

type Link = Row<"problem_solving_countermeasure_cause_links">;
async function causeLinks(
  c: Context,
  column: "countermeasure_id" | "hypothesis_id",
  id: string,
  hs: Hypothesis[],
  cms: Countermeasure[],
) {
  const result: Link[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_countermeasure_cause_links")
      .select("*")
      .eq("organisation_id", c.organisationId)
      .eq(column, id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(
      !r.error &&
        r.data &&
        r.data.every(
          (l) =>
            l.organisation_id === c.organisationId &&
            l[column] === id &&
            hs.some((h) => h.id === l.hypothesis_id) &&
            cms.some((cm) => cm.id === l.countermeasure_id),
        ),
      unverifiable,
    );
    result.push(...r.data);
    if (r.data.length < 500) return result;
  }
}
type Operation =
  | "verify_cause_hypothesis"
  | "reject_cause_hypothesis"
  | "verify_current_condition_item"
  | "select_countermeasure"
  | "reject_countermeasure"
  | "link_countermeasure_causes";
type RecordRow = Hypothesis | Item | Countermeasure;
const testSnapshot = (t: Test) => ({
  id: t.id,
  updated_at: t.updated_at,
  conclusion: t.conclusion,
  method: t.method,
  completed_date: t.completed_date,
  completed_by_membership_id: t.completed_by_membership_id,
  cancelled_at: t.cancelled_at,
  voided_at: t.voided_at,
  voided_by_membership_id: t.voided_by_membership_id,
  created_at: t.created_at,
});
type DecisionSnapshot = {
  record: RecordRow;
  tests: Test[];
  evidenceIds: string[];
  links: Link[];
  causes: Hypothesis[];
};
export type CauseCountermeasureDecisionPlan = Omit<
  DecisionSnapshot,
  "tests"
> & {
  tests: ReturnType<typeof testSnapshot>[];
  operation: Operation;
  siteId: string;
  caseId: string;
  caseLabel: string;
  case: Case;
  rationale: string | null;
  preparedAt: number;
};
const isCause = (op: Operation) =>
  op === "verify_cause_hypothesis" || op === "reject_cause_hypothesis";
const isItem = (op: Operation) => op === "verify_current_condition_item";
const isLink = (op: Operation) => op === "link_countermeasure_causes";
const label = (r: RecordRow) => ("statement" in r ? r.statement : r.title);
const canCase = (op: Operation, row: Case) =>
  isCause(op) || isItem(op) ? open(row) : row.status === "active";
const operation = (c: Context) =>
  c.proposal.type.slice("problem_solving.".length) as Operation;
const recordStateAllowed = (op: Operation, r: RecordRow) => {
  if (op === "verify_cause_hypothesis")
    return ["testing", "supported"].includes(r.status);
  if (op === "reject_cause_hypothesis")
    return ["proposed", "testing", "supported"].includes(r.status);
  if (isItem(op))
    return (
      r.status === "active" && "verified_at" in r && r.verified_at === null
    );
  return r.status === "proposed";
};
async function permitted(c: Context, row: Case, op: Operation) {
  const scoped = async (
    permission:
      | "problem_solving.manage"
      | "problem_solving.contribute"
      | "problem_solving.verify_cause",
  ) =>
    (await currentMemberHasScopedPermission(permission)) ||
    (await currentMemberHasScopedPermission(
      permission,
      row.organisation_unit_id,
    ));
  if (op === "verify_cause_hypothesis" || isItem(op)) {
    requireValid(
      (await scoped("problem_solving.verify_cause")) ||
        (isItem(op) &&
          (await currentMemberHasScopedPermission("problem_solving.manage"))),
      denied,
    );
  } else if (isLink(op)) {
    if (
      row.owner_membership_id === c.membershipId ||
      row.facilitator_membership_id === c.membershipId ||
      (await scoped("problem_solving.contribute"))
    )
      return;
    const r = await c.supabase
      .from("problem_solving_participants")
      .select("id")
      .eq("organisation_id", c.organisationId)
      .eq("case_id", row.id)
      .eq("membership_id", c.membershipId)
      .is("removed_at", null)
      .limit(1)
      .maybeSingle();
    requireValid(!r.error && r.data, denied);
  } else
    requireValid(
      row.owner_membership_id === c.membershipId ||
        (await scoped("problem_solving.manage")),
      denied,
    );
}
async function readRecords(c: Context, row: Case, op: Operation) {
  return isCause(op)
    ? await hypotheses(c, row.id)
    : isItem(op)
      ? await items(c, row.id)
      : await countermeasures(c, row.id);
}
async function snapshot(
  c: Context,
  row: Case,
  op: Operation,
  record: RecordRow,
  causeIds: string[] = [],
): Promise<DecisionSnapshot> {
  const hs = isItem(op) ? [] : await hypotheses(c, row.id);
  const cms =
    isItem(op) || op === "verify_cause_hypothesis"
      ? []
      : await countermeasures(c, row.id);
  let ts: Test[] = [];
  let evidenceIds: string[] = [];
  let links: Link[] = [];
  if (isCause(op)) {
    const all = await tests(c, row.id);
    requireValid(
      all.every((t) => hs.some((h) => h.id === t.hypothesis_id)),
      unverifiable,
    );
    ts = all.filter(
      (t) =>
        t.hypothesis_id === record.id &&
        (op === "verify_cause_hypothesis" || isPending(t)),
    );
    if (op === "verify_cause_hypothesis") {
      const ev = await evidence(c, row.id);
      requireValid(
        ev.every(
          (e) => !e.hypothesis_id || hs.some((h) => h.id === e.hypothesis_id),
        ),
        unverifiable,
      );
      evidenceIds = ev
        .filter((e) => e.hypothesis_id === record.id)
        .map((e) => e.id);
    } else links = await causeLinks(c, "hypothesis_id", record.id, hs, cms);
  } else if (!isItem(op))
    links = await causeLinks(c, "countermeasure_id", record.id, hs, cms);
  const causes = causeIds.map((id) => hs.find((h) => h.id === id));
  requireValid(
    causes.every((h) => !!h),
    unverifiable,
  );
  return {
    record,
    tests: ts,
    evidenceIds,
    links,
    causes: causes as Hypothesis[],
  };
}
function gate(c: Context, row: Case, op: Operation, s: DecisionSnapshot) {
  requireValid(
    canCase(op, row),
    isCause(op) || isItem(op)
      ? "Only draft or active Problem Solving cases accept this decision."
      : "Only active Problem Solving cases accept countermeasure decisions.",
  );
  requireValid(
    recordStateAllowed(op, s.record),
    op === "verify_cause_hypothesis" && s.record.status === "proposed"
      ? "Plan and complete a hypothesis test before verifying this cause."
      : "This record is already decided or is not eligible for this decision.",
  );
  if (op === "verify_cause_hypothesis") {
    requireValid(
      !s.tests.some(isPending),
      "Complete or cancel the pending hypothesis test first.",
    );
    const eligible = evaluateVerifyEligibility({
      tests: s.tests,
      evidenceLinkCount: s.evidenceIds.length,
      status: s.record.status,
    });
    requireValid(eligible.allowed, eligible.allowed ? "" : eligible.reason);
    requireValid(
      !requiresDifferentCauseReviewer({
        tests: s.tests,
        severity: row.severity,
        currentMembershipId: c.membershipId,
      }),
      DIFFERENT_CAUSE_REVIEWER_MESSAGE,
    );
  }
  if (isLink(op))
    requireValid(
      s.causes.length > 0 && s.causes.every((h) => h.status === "verified"),
      "Only verified causes on the same case can be linked.",
    );
}
function explicitIntent(
  op: Operation,
  texts: readonly string[],
  identifyingText: (string | null)[],
) {
  const natural = texts.filter(
    (t, index) =>
      !t.startsWith("My answers: ") &&
      !(
        index > 0 &&
        (isCaseCorrection(t) ||
          (/^(?:use|change|select)\s+/i.test(t) &&
            !/\b(?:countermeasure|cause|hypothesis|current condition)\b/i.test(
              t,
            )))
      ),
  );

  // Record titles may themselves contain imperative verbs ("Replace seal").
  // Strip selected labels before classifying the user request.
  const requests = natural.map((t) =>
    identifyingText.reduce<string>(
      (rest, v) => (v ? rest.replaceAll(key(v), " ") : rest),
      key(t),
    ),
  );

  const decisionVerb =
    /\b(?:verify|reject|select|link|add|remove|unlink|replace|dismiss|cancel)\b/i;
  // A subsequent plain response may answer a Question Card. Use the latest
  // explicit request, not prompts or older superseded decision requests.
  const latest =
    [...requests].reverse().find((t) => decisionVerb.test(t)) ?? "";
  if (
    /\b(?:do not|don't|don’t|never|not|no need to)\s+(?:\w+\s+){0,2}(?:verify|reject|select|link|add)\b/i.test(
      latest,
    ) ||
    /\b(?:dismiss|cancel|reject)\b[^.]*\b(?:proposal|approval|draft card)\b/i.test(
      latest,
    ) ||
    /\b(?:what (?:if|would happen)|how (?:do|can)|should (?:i|we))\b/i.test(
      latest,
    )
  )
    return false;
  const verbs = op.startsWith("verify")
    ? /\bverify\b/i
    : op.startsWith("reject")
      ? /\breject\b/i
      : op.startsWith("select")
        ? /\bselect\b/i
        : /\b(?:link|add)\b/i;
  const recordType = isCause(op)
    ? /\b(?:cause|hypothesis)\b/i
    : isItem(op)
      ? /\b(?:item|current condition)\b/i
      : /\bcountermeasure\b/i;
  if (isLink(op) && /\b(?:replace|remove|unlink|delete)\b/i.test(latest))
    return false;
  if (!verbs.test(latest) || !recordType.test(latest)) return false;
  const commands = latest.match(/\b(?:verify|reject|select|link)\b/gi) ?? [];
  if (new Set(commands.map((v) => v.toLowerCase())).size > 1) return false;
  if (isCause(op) && /\bcountermeasure\b/i.test(latest)) return false;
  if (isItem(op) && /\b(?:cause|hypothesis|countermeasure)\b/i.test(latest))
    return false;
  if (
    !isCause(op) &&
    !isItem(op) &&
    !isLink(op) &&
    /\b(?:cause|hypothesis|current condition item)\b/i.test(latest)
  )
    return false;
  return true;
}
function payload(c: Context) {
  const p = c.proposal;
  switch (p.type) {
    case "problem_solving.verify_cause_hypothesis":
      return {
        ...p.cause_verify,
        selector: p.cause_verify.hypothesis,
        causes: null,
      };
    case "problem_solving.reject_cause_hypothesis":
      return {
        ...p.cause_reject,
        selector: p.cause_reject.hypothesis,
        causes: null,
      };
    case "problem_solving.verify_current_condition_item":
      return {
        ...p.current_condition_verify,
        selector: p.current_condition_verify.item,
        causes: null,
      };
    case "problem_solving.select_countermeasure":
      return {
        ...p.countermeasure_select,
        selector: p.countermeasure_select.countermeasure,
        causes: null,
      };
    case "problem_solving.reject_countermeasure":
      return {
        ...p.countermeasure_reject,
        selector: p.countermeasure_reject.countermeasure,
        causes: null,
      };
    case "problem_solving.link_countermeasure_causes":
      return {
        ...p.countermeasure_cause_links,
        selector: p.countermeasure_cause_links.countermeasure,
        rationale: null,
      };
  }
}
function causeListSlots<T extends StrictNameEntry>(
  slot: string | null,
  name: string,
  catalogue: readonly T[],
  requested: readonly string[],
): string | null {
  if (!slot) return null;
  if (resolveRequestName(slot, null, catalogue)) return slot;
  if (requested.length < 2) return slot;
  const mask = slot.replace(/"[^"]*"|“[^”]*”|‘[^’]*’/gu, (part) =>
    "§".repeat(part.length),
  );
  const boundaries = [...mask.matchAll(/,\s*|\s+and\s+/gi)];
  if (boundaries.length > 20) return slot;
  // Explore all list delimiters; exact names may themselves contain "and"
  // or commas. Accept only one complete, uniquely resolved list matching
  // the complete requested set. An unknown suffix never yields a member.
  const results: T[][] = [];
  const completeSlot = slot;
  function visit(start: number, prefix: T[]) {
    if (prefix.length >= requested.length) return;
    const tail = resolveRequestName(completeSlot.slice(start), null, catalogue);
    if (tail) results.push([...prefix, tail]);
    for (const boundary of boundaries) {
      if (boundary.index <= start) continue;
      const member = resolveStrictName(
        completeSlot.slice(start, boundary.index),
        null,
        catalogue,
      );
      if (member)
        visit(boundary.index + boundary[0].length, [...prefix, member]);
    }
  }
  visit(0, []);
  const wanted = requested.map((value) =>
    resolveStrictName(value, value, catalogue),
  );
  const matches = results.filter(
    (members) =>
      members.length === requested.length &&
      wanted.every((entry) => entry && members.some((m) => m.id === entry.id)),
  );
  if (matches.length !== 1) return slot;
  const member = matches[0]!.find(
    (entry) => resolveStrictName(entry.name, name, catalogue)?.id === entry.id,
  );
  return member?.name ?? slot;
}

export async function prepareWorkspaceCauseCountermeasureDecision(
  c: Context & { userTexts: readonly string[] },
) {
  for (const message of [...c.userTexts].reverse()) {
    if (isWithdrawn(message, { allowBareNo: /^my answers:/i.test(message) }))
      return fail("OK, I won't make that change.");
    if (
      /^(?:(?:please|actually)[, ]+)*(?:(?:can|could|would)\s+you\s+)?(?:verify|reject|select|link|add)\s+(?:the\s+)?(?:cause|hypothesis|current condition item|countermeasure|verified causes?)\b/i.test(
        message,
      )
    )
      break;
  }
  try {
    const { site, unitIds } = await scope(c);
    const op = operation(c);
    const d = payload(c);
    requireValid(
      explicitIntent(op, c.userTexts, [
        d.target,
        d.selector,
        ...(d.causes ?? []),
      ]),
      isLink(op)
        ? "Chat can only add cause links. Ask explicitly to link causes to a countermeasure."
        : "Ask explicitly which cause, item or countermeasure decision you want.",
    );
    const texts = userAnswerTexts(c.userTexts);
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    requireValid(
      new Set(latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [])
        .size <= 1,
      "Make a decision on one Problem Solving case per proposal.",
    );
    const all = await cases(c, unitIds);
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case?",
        caseChoices(
          all.filter((r) => canCase(op, r)),
          all,
        ),
      );
    if (!d.target) return askCase();
    const exactCase = resolveCaseProposal(all, d.target);
    const matched = exactCase ? [exactCase] : caseMatches(all, d.target);
    if (!matched.length) return fail(notFound);
    if (matched.length !== 1) {
      const opts = caseChoices(matched, all);
      return opts.length >= 2
        ? question("case_reference", "Which case did you mean?", opts)
        : fail("The case reference is ambiguous. Open the case page.");
    }
    const row = matched[0]!;
    const groundedCase = groundCaseReference(
      c.userTexts,
      d.target,
      all,
      (text) => [
        nameSlot(
          text,
          /\b(?:verify|reject|select|link|add)\b[^;]*?\b(?:on|in|for)\s+/i,
          /:(?=[^:;]*(?:;\s*(?:reason|cause)\s*:|$))|\s+-\s+|;\s*(?:reason|cause)\s*:/i,
        ),
      ],
      [d.rationale],
    );
    if (groundedCase?.id !== row.id) return askCase();
    requireValid(
      canCase(op, row),
      isCause(op) || isItem(op)
        ? "Only draft or active Problem Solving cases accept this decision."
        : "Only active Problem Solving cases accept countermeasure decisions.",
    );
    await permitted(c, row, op);
    const records: RecordRow[] = await readRecords(c, row, op);
    const field = isCause(op)
      ? "cause_decision_hypothesis"
      : isItem(op)
        ? "current_condition_verify_item"
        : "countermeasure_decision_target";
    const askRecord = () =>
      choose(
        field,
        "Which " +
          (isCause(op)
            ? "hypothesis"
            : isItem(op)
              ? "current condition item"
              : "countermeasure") +
          "?",
        records.filter((r) => recordStateAllowed(op, r)),
        records,
        label,
      );
    const groundedRecord = groundCatalogueReference(
      c.userTexts,
      d.selector,
      records.map((row) => ({
        ...row,
        name: label(row),
        label: shortLabel(label(row)),
      })),
      (text) => {
        if (
          c.userTexts.indexOf(text) > 0 &&
          /^(?:use|change|select)\s+/i.test(text) &&
          !/\b(?:countermeasure|cause|hypothesis|current condition|case)\b/i.test(
            text,
          ) &&
          !records.some(
            (row) =>
              normalizeStrictName(
                text.replace(/^(?:use|change|select)\s+/i, ""),
              ) === normalizeStrictName(label(row)),
          )
        )
          return [];
        const field = nameSlot(
          text,
          /\b(?:verify|reject|select|link|add)\b[^;]*?\b(?:on|in|for)\s+[^;]*?(?::\s*|\s+-\s+)/i,
          /;\s*(?:reason|cause)\s*:/i,
        );
        return field
          ? [field]
          : [
              nameSlot(
                text,
                isCause(op)
                  ? /\b(?:verify|reject)\s+(?:the\s+)?(?:cause hypothesis|hypothesis|cause)\s+(?!on\s|in\s|for\s)/i
                  : isItem(op)
                    ? /\bverify\s+(?:the\s+)?current condition item\s+(?!on\s|in\s|for\s)/i
                    : /\b(?:select|reject|countermeasure)\s+(?:the\s+)?(?:countermeasure\s+)?(?!on\s|in\s|for\s)/i,
                /\s+(?:on|in|for)\s+(?:the\s+)?(?:case\s+)?|;\s*(?:reason|cause)\s*:/i,
              ),
            ];
      },
      isCause(op)
        ? /(?:which|what).*hypothesis/i
        : isItem(op)
          ? /(?:which|what).*item/i
          : /(?:which|what).*countermeasure/i,
    );
    const record = records.find((r) => r.id === groundedRecord?.id);
    if (!record) return askRecord();
    const initial = await snapshot(c, row, op, record);
    let chosen: Hypothesis[] = [];
    if (isLink(op)) {
      const hs = await hypotheses(c, row.id);
      const askCauses = () =>
        choose(
          "countermeasure_link_causes",
          "Which verified causes should be linked?",
          hs.filter((h) => h.status === "verified"),
          hs,
          (h) => h.statement,
        );
      if (!d.causes?.length) return askCauses();
      const causeCatalogue = hs.map((row) => ({
        ...row,
        name: row.statement,
        label: shortLabel(row.statement),
      }));
      for (const name of d.causes) {
        const matched = groundCatalogueReference(
          c.userTexts.filter((text) => {
            const values = cardAnswerValues(text);
            // Several independently selected causes can be appended. Only
            // skip answers that exactly name a different requested cause.
            return (
              !values.length ||
              !values.every((v) =>
                d.causes!.some(
                  (other) =>
                    normalizeStrictName(other) !== normalizeStrictName(name) &&
                    normalizeStrictName(other) === normalizeStrictName(v),
                ),
              )
            );
          }),
          name,
          causeCatalogue,
          (text) =>
            [
              nameSlot(text, /(?:^|;\s*)cause\s*:\s*/i, /\n/),
              nameSlot(
                text,
                /\blink\s+(?:the\s+)?(?:verified\s+)?causes?\s+(?!to\s)/i,
                /\s+to\s+(?:the\s+)?countermeasure\b/i,
              ),
            ].map((slot) =>
              causeListSlots(slot, name, causeCatalogue, d.causes!),
            ),
          /(?:which|what).*causes/i,
        );
        const hypothesis = hs.find((h) => h.id === matched?.id);
        if (!hypothesis) return askCauses();
        requireValid(
          hypothesis.status === "verified",
          "Only verified causes on the same case can be linked.",
        );
        if (!chosen.some((h) => h.id === hypothesis.id))
          chosen.push(hypothesis);
      }
    }
    const linked = chosen.filter((h) =>
      initial.links.some((l) => l.hypothesis_id === h.id),
    );
    chosen = chosen.filter(
      (h) => !initial.links.some((l) => l.hypothesis_id === h.id),
    );
    if (isLink(op))
      requireValid(
        chosen.length > 0,
        "All requested causes are already linked.",
      );
    const s = { ...initial, causes: chosen };
    gate(c, row, op, s);
    const required =
      op === "verify_cause_hypothesis" ||
      op === "reject_cause_hypothesis" ||
      op === "reject_countermeasure";
    const rationaleField =
      op === "verify_cause_hypothesis"
        ? "cause_verify_rationale"
        : op === "reject_cause_hypothesis"
          ? "cause_reject_rationale"
          : isItem(op)
            ? "current_condition_verify_rationale"
            : op === "select_countermeasure"
              ? "countermeasure_select_rationale"
              : "countermeasure_reject_rationale";
    const leaveBlank =
      !required &&
      userAnswerTexts(c.userTexts.slice(-1)).some(
        (t) => key(t) === "leave blank",
      );
    const rationale = leaveBlank ? null : d.rationale?.trim() || null;
    const grounded =
      !!rationale &&
      texts.some((t) => {
        let rest = key(t);
        for (const v of [
          d.target,
          row.case_number,
          row.title,
          d.selector,
          label(record),
        ])
          if (v) rest = rest.replaceAll(key(v), " ");
        return rest.includes(key(rationale));
      });
    if (!isLink(op) && ((required && !rationale) || (rationale && !grounded)))
      return question(
        rationaleField,
        required
          ? op === "reject_cause_hypothesis"
            ? "What disproved this hypothesis?"
            : "What is your rationale for this decision?"
          : "Give your own rationale, or leave it blank.",
        required ? [] : [{ label: "Leave blank", value: "Leave blank" }],
      );
    const plan: CauseCountermeasureDecisionPlan = structuredClone({
      ...s,
      tests: s.tests.map(testSnapshot),
      operation: op,
      siteId: site.id,
      caseId: row.id,
      caseLabel: visible(caseLabel(row)),
      case: row,
      rationale,
      preparedAt: Date.now(),
    });
    // The approval reader caps the encoded payload at 64k. Leave margin
    // for the signature binding and avoid issuing an unapprovable proposal.
    requireValid(
      Buffer.byteLength(JSON.stringify(plan), "utf8") <= 36_000,
      "Too much case history to prepare this decision safely in chat. Open the Problem Solving case page.",
    );
    const changes = [
      { label: "Problem Solving case", value: plan.caseLabel },
      {
        label: isCause(op)
          ? "Hypothesis"
          : isItem(op)
            ? "Current condition item"
            : "Countermeasure",
        value: visible(label(record)),
      },
    ];
    const linkedLabels = async () => {
      const hs = await hypotheses(c, row.id);
      return (
        s.links
          .map((l) =>
            visible(
              hs.find((h) => h.id === l.hypothesis_id)?.statement ??
                "Linked cause",
            ),
          )
          .join("; ") || "None linked"
      );
    };
    let title: string, note: string;
    switch (op) {
      case "verify_cause_hypothesis":
        title = "Verify cause";
        note =
          "This is a final decision. The hypothesis will become a verified cause, and its tests can no longer be changed.";
        changes.push(
          { label: "Status", value: record.status + " → Verified cause" },
          {
            label: "Supporting basis",
            value: [
              hasSupportingCompletedTest(s.tests)
                ? s.tests
                    .filter(
                      (t) =>
                        t.conclusion === "supports" &&
                        t.completed_date &&
                        !t.cancelled_at &&
                        !t.voided_at,
                    )
                    .map((t) => visible(t.test_question))
                    .join("; ")
                : "No supporting tests",
              s.evidenceIds.length + " linked evidence items",
            ].join(" · "),
          },
        );
        break;
      case "reject_cause_hypothesis":
        title = "Reject cause";
        note =
          "This is a final decision. The hypothesis will be rejected and cannot be verified or tested again.";
        if (s.tests.length)
          note +=
            " The pending test will remain recorded but can no longer be completed or cancelled.";
        if (s.links.length)
          note += " Existing countermeasure links will remain.";
        changes.push({ label: "Status", value: record.status + " → Rejected" });
        break;
      case "verify_current_condition_item":
        title = "Verify current condition item";
        note =
          "This records the item as verified. It cannot be verified again through this action.";
        if ("category" in record)
          changes.push({
            label: "Category",
            value: currentConditionCategoryLabel(record.category ?? ""),
          });
        changes.push({ label: "Status", value: "Unverified → Verified" });
        break;
      case "select_countermeasure":
        title = "Select countermeasure";
        note =
          "Selecting this countermeasure is a final selection decision; it cannot be rejected or selected again through chat. Link any causes before selecting. This does not start implementation, create an action or change other countermeasures.";
        changes.push(
          { label: "Status", value: "Proposed → Selected" },
          { label: "Existing linked causes", value: await linkedLabels() },
        );
        break;
      case "reject_countermeasure":
        title = "Reject countermeasure";
        note =
          "This is a final decision. The countermeasure will be rejected and cannot be selected afterwards.";
        changes.push(
          { label: "Status", value: "Proposed → Rejected" },
          { label: "Existing linked causes", value: await linkedLabels() },
        );
        break;
      case "link_countermeasure_causes":
        title = "Link countermeasure causes";
        note =
          "Existing links will remain and the countermeasure status will not change.";
        changes.push(
          { label: "Status", value: "Proposed (unchanged)" },
          { label: "Existing linked causes", value: await linkedLabels() },
          {
            label: "New verified causes",
            value: chosen.map((h) => visible(h.statement)).join("; "),
          },
        );
        if (linked.length)
          changes.push({
            label: "Already linked",
            value: linked.map((h) => visible(h.statement)).join("; "),
          });
        break;
    }
    if ("description" in record)
      changes.push({
        label: "Description",
        value: visible(record.description ?? "Not specified"),
      });
    if (!isLink(op))
      changes.push({
        label: "Rationale",
        value: visible(rationale ?? "Not specified"),
      });
    return {
      ok: true as const,
      causeCountermeasureDecisionPlan: plan,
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
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const fresh = (t: string | null, p: CauseCountermeasureDecisionPlan) =>
  !!t && Date.parse(t) >= p.preparedAt;
async function reread(c: Context, p: CauseCountermeasureDecisionPlan) {
  const { site, unitIds } = await scope(c);
  requireValid(site.id === p.siteId && operation(c) === p.operation, stale);
  const row = await readCase(c, p.caseId, unitIds);
  requireValid(
    row &&
      row.organisation_unit_id === p.case.organisation_unit_id &&
      row.site_unit_id === p.case.site_unit_id,
    stale,
  );
  await permitted(c, row, p.operation);
  const records: RecordRow[] = await readRecords(c, row, p.operation);
  const record = records.find((r) => r.id === p.record.id);
  requireValid(record && label(record) === label(p.record), stale);
  const snapshotNow = await snapshot(
    c,
    row,
    p.operation,
    record,
    p.causes.map((h) => h.id),
  );
  return { row, unitIds, snapshotNow };
}
function recovered(
  c: Context,
  p: CauseCountermeasureDecisionPlan,
  s: DecisionSnapshot,
) {
  const r = s.record;
  const actor = c.membershipId;
  switch (p.operation) {
    case "verify_cause_hypothesis":
      return (
        "verified_at" in r &&
        r.status === "verified" &&
        r.verified_by_membership_id === actor &&
        fresh(r.verified_at, p) &&
        r.verification_rationale === p.rationale
      );
    case "reject_cause_hypothesis":
      return (
        "rejection_rationale" in r &&
        r.status === "rejected" &&
        r.rejected_by_membership_id === actor &&
        fresh(r.rejected_at, p) &&
        r.rejection_rationale === p.rationale
      );
    case "verify_current_condition_item":
      return (
        "verified_at" in r &&
        r.status === "active" &&
        r.verified_by_membership_id === actor &&
        fresh(r.verified_at, p) &&
        r.verification_rationale === p.rationale
      );
    case "select_countermeasure":
      return (
        "selected_at" in r &&
        r.status === "selected" &&
        r.selected_by_membership_id === actor &&
        fresh(r.selected_at, p) &&
        r.selected_rationale === p.rationale
      );
    case "reject_countermeasure":
      return (
        "rejected_rationale" in r &&
        r.status === "rejected" &&
        r.rejected_by_membership_id === actor &&
        fresh(r.rejected_at, p) &&
        r.rejected_rationale === p.rationale
      );
    case "link_countermeasure_causes":
      return (
        p.links.every((l) => s.links.some((n) => same(n, l))) &&
        p.causes.length > 0 &&
        p.causes.every(
          (h) =>
            !p.links.some((l) => l.hypothesis_id === h.id) &&
            s.links.filter((l) => l.hypothesis_id === h.id).length === 1 &&
            s.links.some(
              (l) =>
                l.hypothesis_id === h.id &&
                l.created_by_membership_id === actor &&
                fresh(l.created_at, p),
            ),
        )
      );
  }
}
function mapError(error: unknown) {
  const e = error as { code?: string; message?: string };
  const msg = e?.message ?? "";
  if (e?.code === "42501") {
    if (/trial|read.only/i.test(msg))
      return "This trial is read-only. Problem Solving decisions cannot be changed.";
    if (/different reviewer|reviewer.*verify/i.test(msg))
      return DIFFERENT_CAUSE_REVIEWER_MESSAGE;
    return denied;
  }
  if (e?.code === "P0002" || e?.code === "23503") return notFound;
  if (
    e?.code === "55000" ||
    e?.code === "23505" ||
    e?.code === "22023" ||
    e?.code === "23514"
  ) {
    if (/interview/i.test(msg))
      return "Confirm with observation, data or a trial.";
    if (/refut/i.test(msg))
      return "The latest completed test refutes this hypothesis. Record a newer supporting test before verifying.";
    if (/evidence|supporting test/i.test(msg))
      return "Complete a supporting test or link evidence on the hypothesis before verifying.";
    return "This record is already decided or is not eligible for this decision. Request a new proposal.";
  }
  return unverifiable;
}
export async function validateCauseCountermeasureDecisionReceipt(
  c: Context,
  p: CauseCountermeasureDecisionPlan,
  receiptId?: string,
) {
  try {
    await reread(c, p);
    requireValid(!receiptId || receiptId === p.record.id, stale);
    return { ok: true as const };
  } catch (e) {
    return exception(e);
  }
}
async function write(c: Context, p: CauseCountermeasureDecisionPlan) {
  const id = p.record.id;
  const rationale = p.rationale;
  switch (p.operation) {
    case "verify_cause_hypothesis":
      requireValid(rationale, unverifiable);
      return c.supabase.rpc("verify_cause_hypothesis", {
        target_hypothesis_id: id,
        target_verification_rationale: rationale,
      });
    case "reject_cause_hypothesis":
      requireValid(rationale, unverifiable);
      return c.supabase.rpc("reject_cause_hypothesis", {
        target_hypothesis_id: id,
        target_rejection_rationale: rationale,
      });
    case "verify_current_condition_item":
      return c.supabase.rpc("verify_current_condition_item", {
        target_item_id: id,
        ...(rationale === null
          ? {}
          : { target_verification_rationale: rationale }),
      });
    case "select_countermeasure":
      return c.supabase.rpc("select_countermeasure", {
        target_countermeasure_id: id,
        ...(rationale === null ? {} : { target_rationale: rationale }),
      });
    case "reject_countermeasure":
      requireValid(rationale, unverifiable);
      return c.supabase.rpc("reject_countermeasure", {
        target_countermeasure_id: id,
        target_rationale: rationale,
      });
    case "link_countermeasure_causes":
      return c.supabase.rpc("link_countermeasure_causes", {
        target_countermeasure_id: id,
        target_hypothesis_ids: p.causes.map((h) => h.id),
      });
  }
}
export async function applyWorkspaceCauseCountermeasureDecision(
  c: Context,
  p: CauseCountermeasureDecisionPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("A decision is already being saved for this case.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v <= Date.now()) attempts.delete(k);
  try {
    const { row, unitIds, snapshotNow: s } = await reread(c, p);
    const success = async (alreadyCreated = false) => {
      let readable = false;
      try {
        readable = !!(await readCase(c, p.caseId, unitIds));
      } catch {
        /* portfolio fallback */
      }
      return {
        ok: true as const,
        id: p.record.id,
        label: visible(label(p.record)),
        href: readable
          ? "/platform/problem-solving/" + p.caseId
          : "/platform/problem-solving",
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    // Recover terminal writes before checking the proposal's original eligibility.
    // Link recovery also verifies the existing set has not been removed.
    if (recovered(c, p, s)) return success(true);
    if (attempts.has(attemptKey)) return fail(unverifiable);
    if (
      isLink(p.operation) &&
      p.causes.some((h) => s.links.some((l) => l.hypothesis_id === h.id))
    )
      return fail(unverifiable);
    requireValid(
      same(row, p.case) &&
        same(s.record, p.record) &&
        same(s.tests.map(testSnapshot), p.tests) &&
        same(s.evidenceIds, p.evidenceIds) &&
        same(s.links, p.links) &&
        same(s.causes, p.causes),
      stale,
    );
    gate(c, row, p.operation, s);
    attempts.set(attemptKey, p.preparedAt + 31 * 60 * 1000);
    let error: unknown;
    try {
      const r = await write(c, p);
      if (
        !r.error &&
        (isLink(p.operation)
          ? Number.isInteger(r.data) && r.data === p.causes.length
          : r.data === true)
      )
        return success();
      error = r.error;
    } catch (e) {
      error = e;
    }
    try {
      const current = await reread(c, p);
      if (recovered(c, p, current.snapshotNow)) return success(true);
      if (
        isLink(p.operation) &&
        current.snapshotNow.links.some((l) =>
          p.causes.some((h) => h.id === l.hypothesis_id),
        )
      )
        return fail(unverifiable);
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
