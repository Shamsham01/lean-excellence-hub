import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { loadActionCreateContext } from "@/app/(platform)/platform/actions/actions";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { isPlanCode } from "@/modules/billing/billing-state";
import { billingStateAllowsPlatformAccess } from "@/modules/billing/entitlements";
import type { BillingState } from "@/modules/billing/types";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  CLOSURE_OUTCOMES,
  closureOutcomeLabel,
  isResolvedClosureOutcome,
  resolvedClosureBlockedByEffectiveness,
  hasCorrectiveCountermeasuresForClosure,
} from "@/lib/problem-solving/closure";
import type {
  WorkspaceCaseSustainClosureProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  normalizeStrictName,
  stripRequestLeadingCourtesy,
} from "./strict-name-match";
import {
  groundCaseReference,
  resolveCaseProposal,
  isCaseCorrection,
  caseCorrectionTurn,
  groundCatalogueReference,
  nameSlot,
} from "./problem-solving-name-slots";
import { isWithdrawn } from "./withdrawal";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceCaseSustainClosureProposal;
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
          id: "case_sustain_closure_q",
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
  "id,organisation_id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,method_version_id,current_method_stage_id,updated_at,problem_statement,target_condition,sustain_plan_standardised,sustain_plan_owner_membership_id,sustain_plan_monitoring,sustain_plan_review_date,closed_at,closed_by_membership_id,closure_outcome,closure_rationale,transferred_to_reference" as const;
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
  | "method_version_id"
  | "current_method_stage_id"
  | "updated_at"
  | "problem_statement"
  | "target_condition"
  | "sustain_plan_standardised"
  | "sustain_plan_owner_membership_id"
  | "sustain_plan_monitoring"
  | "sustain_plan_review_date"
  | "closed_at"
  | "closed_by_membership_id"
  | "closure_outcome"
  | "closure_rationale"
  | "transferred_to_reference"
>;
const caseLabel = (r: Case) =>
  [r.case_number, r.title].filter(Boolean).join(" · ");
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
      const label = shortLabel(caseLabel(r));
      return value &&
        caseMatches(all, value).length === 1 &&
        caseMatches(all, label).length === 1
        ? [{ label, value }]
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
          normalizeStrictName(shortLabel(caseLabel(r))) ===
            normalizeStrictName(s) ||
          normalizeStrictName(shortLabel(r.title)) === normalizeStrictName(s),
      );
}

type Operation =
  | "update_problem_solving_problem_statement"
  | "update_problem_solving_target_condition"
  | "upsert_problem_solving_sustain_plan"
  | "create_problem_solving_lessons_learned"
  | "close_problem_solving_case";
type Values = Record<string, string | null>;
type Lesson = Row<"problem_solving_lessons_learned">;
type History = Row<"problem_solving_status_history">;
type Hypothesis = Row<"problem_solving_hypotheses">;
type Countermeasure = Row<"problem_solving_countermeasures">;
type Check = Row<"problem_solving_effectiveness_checks">;
type Containment = Row<"problem_solving_containments">;
type Audit = {
  id: string;
  event_action: string;
  event_outcome: string;
  actor_membership_id: string | null;
  metadata: { excerpt?: string };
  created_at: string;
};
export type CaseSustainClosurePlan = {
  operation: Operation;
  siteId: string;
  caseId: string;
  case: Case;
  values: Values;
  originals: Values;
  auditIds: string[];
  lessonIds: string[];
  historyIds: string[];
  relatedHash: string | null;
  preparedAt: number;
};
const operation = (c: Context) =>
  c.proposal.type.slice("problem_solving.".length) as Operation;
const isDefinition = (op: Operation) =>
  op === "update_problem_solving_problem_statement" ||
  op === "update_problem_solving_target_condition";
const isSustain = (op: Operation) =>
  op === "upsert_problem_solving_sustain_plan";
const isLesson = (op: Operation) =>
  op === "create_problem_solving_lessons_learned";
const isClose = (op: Operation) => op === "close_problem_solving_case";
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const hash = (a: unknown) =>
  createHash("sha256").update(JSON.stringify(a)).digest("hex");
const fresh = (value: string | null, p: CaseSustainClosurePlan) =>
  !!value && Date.parse(value) >= p.preparedAt;
const trimmed = (v: string | null | undefined) => v?.trim() || null;
const payload = (c: Context) => {
  const p = c.proposal;
  switch (p.type) {
    case "problem_solving.update_problem_solving_problem_statement":
      return p.problem_statement_update;
    case "problem_solving.update_problem_solving_target_condition":
      return p.target_condition_update;
    case "problem_solving.upsert_problem_solving_sustain_plan":
      return p.sustain_plan_upsert;
    case "problem_solving.create_problem_solving_lessons_learned":
      return p.lessons_learned_create;
    case "problem_solving.close_problem_solving_case":
      return p.case_close;
  }
};
const actionOptions: WorkspaceQuestion["options"] = [
  ["Update problem statement", "update_problem_solving_problem_statement"],
  ["Update target condition", "update_problem_solving_target_condition"],
  ["Save sustain plan", "upsert_problem_solving_sustain_plan"],
  ["Record lessons learned", "create_problem_solving_lessons_learned"],
  ["Close case", "close_problem_solving_case"],
].map(([label, value]) => ({ label: label!, value: value! }));
const normalRequest = (text: string) => key(text.replace(/[’‘]/g, "'"));
const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const referencePattern = (value: string) =>
  new RegExp(
    "(?<![\\p{L}\\p{N}])" +
      escapeRegex(normalRequest(value)) +
      "(?![\\p{L}\\p{N}])",
    "u",
  );
const containsReference = (text: string, value: string | null | undefined) =>
  !!value && referencePattern(value).test(normalRequest(text));
const contentValues = (c: Context, keepFind = false) =>
  Object.entries(payload(c))
    .filter(
      ([k]) =>
        !["target", "edit_mode", "closure_outcome"].includes(k) &&
        !(keepFind && k === "find_text"),
    )
    .map(([, v]) => v)
    .filter((v): v is string => typeof v === "string" && !!v);
const requestStart =
  /^(?:(?:actually|instead|rather|please|now)[, ]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:i|we)(?:'d like to| would like to| want to| need to)\s+|let's\s+)?(?:update|change|edit|rewrite|revise|set|add|append|replace|swap|save|record|capture|document|log|create|close|mark)\b/i;
const notARequest =
  /^(?:(?:actually|please)[, ]+)*(?:no\b|what if\b|what happens\b|how\b|should\b|if\b|when\b|unless\b|suppose\b|imagine\b|did\b|is\b|was\b|were\b|has\b|have\b|can (?:we|i)\b|could (?:we|i)\b|would (?:we|i)\b)|\b(?:don't|doesn't|didn't|do not|does not|did not|shouldn't|should not|wouldn't|would not|cannot|can't|never|no need)\b|\b(?:if|when|unless|provided that|only after|once)\b/i;

// Preserve the request, not the text that the user is asking us to save.
// Split on explanations, but retain separately phrased later instructions.
function requestingParts(text: string, c: Context, keepFind = false) {
  let value = text.split(/\r?\n/u).map(normalRequest).join("\n");
  for (const content of contentValues(c, keepFind).sort(
    (a, b) => b.length - a.length,
  )) {
    const norm = normalRequest(content);
    if (!norm) continue;
    // Do not mask a leading instruction or a separate withdrawal. Only mask
    // values introduced within a request as its content.
    const pattern = new RegExp(
      "(\\b(?:to|with|as|saying|because|since|replace|replacing|swap|swapping)\\s+|:\\s*|\\s+-\\s+|[\\u0022“‘])" +
        escapeRegex(norm) +
        "(?=$|[\\s.,;!?\\u0022”’])",
      "gu",
    );
    value = value.replace(pattern, "$1[content]");
  }
  // Keep quoted case selectors visible but not quoted content.
  value = value.replace(
    /["“]([^"”]*)["”]|(?<![\p{L}\p{N}])'([^'\n]*)'(?![\p{L}\p{N}])/gu,
    (_all, double: string | undefined, single: string | undefined) => {
      const inner = double ?? single ?? "";
      return containsReference(inner, payload(c).target) ? inner : "[content]";
    },
  );
  return value
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((part) =>
      part
        .split(/\s+(?:because|since|so that)\b|:|\s+-\s+/i)[0]!
        .replace(
          /\s+(?:and|but)\s+(?:please\s+)?(?:don't|do not)\s+(?:change|touch|update|edit)\s+(?:anything|other things|everything)\s+else\b.*$/i,
          "",
        )
        .trim(),
    )
    .filter(Boolean);
}

function classifyRequest(
  text: string,
  c: Context,
  rows: Case[],
): Operation[] | null {
  const found = new Set<Operation>();
  for (const part of requestingParts(text, c)) {
    const request = stripRequestLeadingCourtesy(part);
    if (isWithdrawn(request) || notARequest.test(request)) return null;
    if (!requestStart.test(request)) continue;
    const edit =
      /\b(?:update|change|edit|rewrite|revise|set|add|append|replace|swap)\b/i;
    if (edit.test(request) && /\bproblem statements?\b/i.test(request))
      found.add("update_problem_solving_problem_statement");
    if (edit.test(request) && /\btarget conditions?\b/i.test(request))
      found.add("update_problem_solving_target_condition");
    if (
      /\b(?:update|change|edit|rewrite|revise|set|add|save|record|capture|document|log|create)\b/i.test(
        request,
      ) &&
      /\bsustain(?:ment)? plans?\b/i.test(request)
    )
      found.add("upsert_problem_solving_sustain_plan");
    if (
      /\b(?:record|capture|document|log|add|save|create)\b/i.test(request) &&
      /\blessons? learned\b/i.test(request)
    )
      found.add("create_problem_solving_lessons_learned");
    // Closure needs a direct object referring to a case, not e.g. "close
    // the gap on PS-12". Resolve titles/numbers without assuming a prefix.
    const closure =
      /\b(?:close\s+|mark\s+)(.+?)(?=\s+as\s+|\s+closed\b|\s+and\s+|[.!?;,]|$)/i.exec(
        request,
      );
    if (closure) {
      const tail = request
        .slice(closure.index)
        .replace(/^(?:close|mark)\s+/i, "")
        .replace(/^the\s+/i, "");
      const directCase = rows.some((r) =>
        [
          r.title,
          r.case_number,
          caseLabel(r),
          shortLabel(r.title),
          shortLabel(caseLabel(r)),
        ]
          .filter((v): v is string => !!v)
          .some((v) =>
            new RegExp(
              "^" +
                escapeRegex(normalRequest(v)) +
                "(?=$|[.!?;,]|\\s+(?:as|closed|and|please)\\b)",
              "u",
            ).test(tail),
          ),
      );
      const object = closure[1]!.trim();
      const reference = object.replace(/^the\s+/i, "");
      if (
        /^(?:(?:selected|this|that)\s+case|case(?:\s+.*)?|it|(?:ps|pps)[- ]?\d+(?:-\d+)*)$/i.test(
          reference,
        ) ||
        directCase ||
        !!resolveCaseProposal(rows, reference) ||
        caseMatches(rows, reference).length > 0 ||
        (payload(c).target && key(payload(c).target!) === key(reference))
      ) {
        // "mark" only means closure when explicitly marked closed.
        if (/^close\b/i.test(closure[0]) || /\bclosed\b/i.test(request))
          found.add("close_problem_solving_case");
      }
    }
  }
  return [...found];
}
const withoutPunctuation = (v: string) =>
  normalRequest(v).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
function followUpContent(c: Context, msg: string, index: number, rows: Case[]) {
  if (index === 0 || isWithdrawn(msg)) return false;
  const normalized = withoutPunctuation(msg);
  if (
    /^(?:instead|actually|rather|can you|could you|would you|please)\b/i.test(
      normalized,
    )
  )
    return false;
  const classified = classifyRequest(msg, c, rows);
  if (
    classified === null &&
    (/^(?:(?:actually|please)[, ]+)*(?:don't|do not|never|no need|stop|cancel|dismiss|never mind|what if|how|should|if|when|unless|suppose|imagine|did|is|was|were|has|have)\b/i.test(
      normalized,
    ) ||
      /^(?:i|we)\s+(?:don't|do not|shouldn't|should not|never)\b.*\b(?:close|update|change|edit|save|record|mark)\b/i.test(
        normalized,
      ) ||
      requestStart.test(normalized))
  )
    return false;
  if (
    classified?.length &&
    rows.some((r) =>
      [r.title, r.case_number].some((v) => containsReference(msg, v)),
    )
  )
    return false;
  return contentValues(c).some((v) => {
    const supplied = withoutPunctuation(v);
    return (
      !!supplied &&
      (supplied === normalized ||
        (!requestStart.test(normalized) &&
          normalized.includes(supplied) &&
          supplied.length / normalized.length >= 0.6))
    );
  });
}
function intent(
  c: Context & { userTexts: readonly string[] },
  op: Operation,
  rows: Case[],
) {
  for (let index = c.userTexts.length - 1; index >= 0; index--) {
    const msg = c.userTexts[index]!;
    if (isWithdrawn(msg, { allowBareNo: /^my answers:/i.test(msg) }))
      return { accepted: false, requestIndex: index, withdrawn: true };
    if (
      msg.startsWith("My answers: ") ||
      (index > 0 && isCaseCorrection(msg)) ||
      followUpContent(c, msg, index, rows)
    )
      continue;
    // Unrelated follow-up text is not a replacement request.
    if (
      index > 0 &&
      /^(?:use|change|select)\s+/i.test(normalRequest(msg)) &&
      !/\b(?:problem statements?|target conditions?|sustain(?:ment)? plans?|lessons? learned|case)\b/i.test(
        msg,
      )
    )
      continue;
    const classified = classifyRequest(msg, c, rows);
    if (classified === null) return { accepted: false, requestIndex: index };
    if (
      index > 0 &&
      classified.length === 0 &&
      caseCorrectionTurn(msg, rows, contentValues(c))
    )
      continue;
    if (classified.length > 1) {
      const selected = c.userTexts
        .slice(index + 1)
        .filter((t) => t.startsWith("My answers: "))
        .flatMap((t) => userAnswerTexts([t]));
      if (
        selected.some((t) =>
          actionOptions.some(
            (a) =>
              a.value === op &&
              (key(t) === key(a.value) || key(t) === key(a.label)),
          ),
        )
      )
        return { accepted: true, requestIndex: index };
      return { accepted: "ambiguous" as const, requestIndex: index };
    }
    if (classified.length === 1)
      return { accepted: classified[0] === op, requestIndex: index };
    if (index > 0 && /^(?:use|change|select)\s+/i.test(normalRequest(msg)))
      continue;
    if (requestStart.test(normalRequest(msg)))
      return { accepted: false, requestIndex: index };
  }
  return { accepted: false, requestIndex: 0 };
}
function requestedEdit(text: string, c: Context, find: string | null) {
  const request = requestingParts(text, c, true).join(" ");
  const changeObject = /\bchang(?:e|ing|ed)\s+(.+?)\s+to\b/i.exec(request)?.[1];
  const replace =
    /\b(?:replace|replacing|replaced|swap|swapping|swapped)\b/i.test(request) ||
    /\bchange\b.*\bfrom\b.*\bto\b/i.test(request) ||
    (!!changeObject &&
      !/\b(?:problem statement|target condition)\b/i.test(changeObject)) ||
    (!!find &&
      new RegExp(
        "\\bchang(?:e|ing|ed)\\b.*" +
          escapeRegex(normalRequest(find)) +
          "\\s+to\\b",
        "i",
      ).test(request));
  const append = /\b(?:append|appending|appended|add|adding|added)\b/i.test(
    request,
  );
  return replace ? "replace" : append ? "append" : "set";
}
async function permitted(c: Context, row: Case, op: Operation) {
  const owner = row.owner_membership_id === c.membershipId;
  const scoped =
    owner ||
    (await currentMemberHasScopedPermission("problem_solving.manage")) ||
    (await currentMemberHasScopedPermission(
      "problem_solving.manage",
      row.organisation_unit_id,
    ));
  requireValid(scoped, denied);
  if (isClose(op))
    requireValid(
      await currentMemberHasPermission("problem_solving.close"),
      denied,
    );
  else if (!isDefinition(op) || !owner)
    requireValid(
      await currentMemberHasPermission("problem_solving.manage"),
      denied,
    );
}
const canCase = (op: Operation, r: Case) =>
  isClose(op)
    ? r.status === "active" &&
      !!r.method_version_id &&
      !!r.current_method_stage_id
    : open(r);
function gate(op: Operation, row: Case) {
  requireValid(
    canCase(op, row),
    isClose(op)
      ? "Only active cases with a method and current stage can be closed."
      : "Only draft or active Problem Solving cases can be changed.",
  );
}
async function lessons(c: Context, id: string) {
  const result: Lesson[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_lessons_learned")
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
async function histories(c: Context, id: string) {
  const result: History[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_status_history")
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
async function checks(c: Context, id: string) {
  const result: Check[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_effectiveness_checks")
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
async function containments(c: Context, id: string) {
  const result: Containment[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_containments")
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
async function audit(c: Context, id: string) {
  const r = await c.supabase.rpc("get_problem_solving_case_audit_activity", {
    target_case_id: id,
    target_limit: 50,
  });
  requireValid(!r.error && Array.isArray(r.data), unverifiable);
  const a = r.data as unknown as Audit[];
  requireValid(
    a.every(
      (v) => typeof v.id === "string" && typeof v.created_at === "string",
    ),
    unverifiable,
  );
  return a;
}
const auditAction = (op: Operation) =>
  op === "update_problem_solving_problem_statement"
    ? "problem_solving.problem_statement_updated"
    : "problem_solving.target_condition_updated";
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
async function people(c: Context) {
  const result: Person[] = [];
  for (let page = 1; ; page++) {
    const r = await c.supabase.rpc("get_people_directory", {
      target_page: page,
      target_page_size: 100,
      target_status: "active",
    });
    const p = r.data as {
      people?: Person[];
      total_count?: number;
      page_size?: number;
    } | null;
    requireValid(
      !r.error &&
        p &&
        Array.isArray(p.people) &&
        typeof p.total_count === "number",
      unverifiable,
    );
    result.push(
      ...p.people.filter(
        (x) =>
          x.status === "active" &&
          z.string().uuid().safeParse(x.membership_id).success,
      ),
    );
    if (page * (p.page_size ?? 100) >= p.total_count || !p.people.length) break;
  }
  return [...new Map(result.map((p) => [p.membership_id, p])).values()];
}
async function assignable(c: Context, row: Case, all: Person[]) {
  const ctx = await loadActionCreateContext();
  requireValid(ctx.currentMembershipId === c.membershipId, unverifiable);
  return all.filter(
    (p) =>
      p.membership_id === row.owner_membership_id ||
      ctx.assignablePeople.some((q) => q.membership_id === p.membership_id),
  );
}
const personLabel = (p: Person) => p.display_name?.trim() || "Team member";
function validDate(v: string | null) {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  if (!Number.isFinite(d.valueOf()) || d.toISOString().slice(0, 10) !== v)
    return false;
  const now = new Date();
  const londonParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    londonParts.find((p) => p.type === type)?.value;
  const london = part("year") + "-" + part("month") + "-" + part("day");
  return v >= now.toISOString().slice(0, 10) && v >= london;
}
function currentValues(op: Operation, row: Case): Values {
  if (op === "update_problem_solving_problem_statement")
    return { problem_statement: row.problem_statement };
  if (op === "update_problem_solving_target_condition")
    return { target_condition: row.target_condition };
  if (isSustain(op))
    return {
      standardised: row.sustain_plan_standardised,
      owner: row.sustain_plan_owner_membership_id,
      monitoring: row.sustain_plan_monitoring,
      review_date: row.sustain_plan_review_date,
    };
  return {};
}
const equalTrimmed = (a: Values, b: Values) =>
  Object.keys(a).every((k) => trimmed(a[k]) === trimmed(b[k]));
const lessonMatches = (l: Lesson, v: Values) =>
  l.what_happened === v.what_happened &&
  l.what_learned === v.what_learned &&
  l.standardise === v.standardise &&
  l.apply_elsewhere === v.apply_elsewhere &&
  l.notes === v.notes;
async function related(c: Context, row: Case) {
  const [hs, cms, eff, cts, ls, history] = await Promise.all([
    hypotheses(c, row.id),
    countermeasures(c, row.id),
    checks(c, row.id),
    containments(c, row.id),
    lessons(c, row.id),
    histories(c, row.id),
  ]);
  return {
    hs,
    cms,
    eff,
    cts,
    ls,
    history,
    hash: hash([
      hs.map((x) => [x.id, x.status, x.updated_at]),
      cms.map((x) => [x.id, x.status, x.updated_at]),
      eff.map((x) => [x.id, x.result, x.updated_at]),
      cts.map((x) => [x.id, x.status, x.updated_at]),
      ls.length > 0,
    ]),
  };
}
function closureGate(
  row: Case,
  v: Values,
  r: Awaited<ReturnType<typeof related>>,
) {
  gate("close_problem_solving_case", row);
  const o = v.closure_outcome!;
  requireValid(
    CLOSURE_OUTCOMES.some((x) => x === o),
    "Choose a closure outcome.",
  );
  if (o === "resolved_verified_cause")
    requireValid(
      r.hs.some((x) => x.status === "verified"),
      "At least one verified cause is required.",
    );
  if (o === "resolved_without_verified_cause") {
    requireValid(v.rationale, "A closure rationale is required.");
    requireValid(
      !hasCorrectiveCountermeasuresForClosure(r.cms) || r.eff.length > 0,
      "Corrective countermeasures require effectiveness checks before closure.",
    );
  }
  if (isResolvedClosureOutcome(o))
    requireValid(
      !resolvedClosureBlockedByEffectiveness(r.eff),
      "All effectiveness checks must pass before closing as resolved.",
    );
}
const blankChoice = [{ label: "Leave blank", value: "Leave blank" }];
const display = (v: string | null | undefined) => visible(v ?? "Not set");
export async function prepareWorkspaceCaseSustainClosure(
  c: Context & { userTexts: readonly string[] },
) {
  for (const message of [...c.userTexts].reverse()) {
    if (isWithdrawn(message, { allowBareNo: /^my answers:/i.test(message) }))
      return fail("OK, I won't make that change.");
    if (requestStart.test(stripRequestLeadingCourtesy(message))) break;
  }
  try {
    const { site, unitIds } = await scope(c);
    const op = operation(c),
      d = payload(c);
    const rows = await cases(c, unitIds);
    const i = intent(c, op, rows);
    if ("withdrawn" in i && i.withdrawn)
      return fail("OK, I won't make that change.");
    if (i.accepted === "ambiguous")
      return question(
        "case_sustain_closure_action",
        "Which single action should be prepared first?",
        actionOptions,
      );
    requireValid(
      i.accepted,
      "Ask explicitly which case update, sustain plan, lesson or closure you want.",
    );
    const currentTexts = c.userTexts.slice(i.requestIndex);
    const texts = userAnswerTexts(currentTexts);
    const latest = texts.at(-1) ?? "";
    // Resolve actual references as well as number syntax. Count distinct
    // cases, ignoring a shorter title embedded in a longer matched title.
    let correctedAt = -1;
    for (let index = currentTexts.length - 1; index > 0; index--) {
      if (caseCorrectionTurn(currentTexts[index]!, rows, contentValues(c))) {
        correctedAt = index;
        break;
      }
    }
    const referenceTurns =
      correctedAt >= 0 ? currentTexts.slice(correctedAt) : currentTexts;
    const references = referenceTurns
      .flatMap((t, index) =>
        t.startsWith("My answers: ")
          ? userAnswerTexts([t]).filter(
              (answer) =>
                key(answer) === key(d.target ?? "") ||
                !contentValues(c).some(
                  (value) =>
                    withoutPunctuation(value) === withoutPunctuation(answer),
                ),
            )
          : index === 0 || !followUpContent(c, t, index, rows)
            ? requestingParts(t, c)
            : [],
      )
      .join(" ");
    requireValid(
      new Set(references.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/gi)?.map(key) ?? [])
        .size <= 1,
      "Choose one Problem Solving case.",
    );
    const normalizedReferences = normalRequest(references);
    const named = rows.flatMap((r) =>
      [r.title, r.case_number, caseLabel(r)]
        .filter((v): v is string => !!v)
        .flatMap((v) =>
          [
            ...normalizedReferences.matchAll(
              new RegExp(referencePattern(v).source, "gu"),
            ),
          ].map((m) => ({
            id: r.id,
            value: normalRequest(v),
            start: m.index,
            end: m.index + m[0].length,
          })),
        ),
    );
    const distinctNames = named.filter(
      (n) =>
        !named.some(
          (other) =>
            other.start <= n.start &&
            other.end >= n.end &&
            (other.start < n.start || other.end > n.end),
        ),
    );
    const namedIds = new Set(distinctNames.map((n) => n.id));
    requireValid(
      namedIds.size <= 1 ||
        new Set(distinctNames.map((n) => n.value)).size === 1,
      "Choose one Problem Solving case.",
    );
    const options = caseChoices(
      rows.filter((r) => canCase(op, r)),
      rows,
    );
    const askCase = () =>
      options.length
        ? question("case_reference", "Which Problem Solving case?", options)
        : fail(
            "No unique safe case choice is available. Open the Problem Solving case page.",
          );
    if (!d.target) return askCase();
    const exactCase = resolveCaseProposal(rows, d.target);
    const found = exactCase ? [exactCase] : caseMatches(rows, d.target);
    if (!found.length) return fail(notFound);
    if (found.length !== 1) return askCase();
    const row = found[0]!;
    const groundedCase = groundCaseReference(
      c.userTexts,
      d.target,
      rows,
      (text) => {
        if (isClose(op))
          return [
            nameSlot(
              text,
              /\b(?:close|mark)\s+/i,
              /\s+as\s+|\s+closed\b|\s+(?:because|since|so that)\b/i,
            ),
          ];
        const field = isSustain(op)
          ? "sustain(?:ment)? plans?"
          : isLesson(op)
            ? "lessons? learned"
            : op === "update_problem_solving_problem_statement"
              ? "problem statements?"
              : "target conditions?";
        const explicit = nameSlot(
          text,
          new RegExp("\\b" + field + "\\s+(?:on|for|in)\\s+", "i"),
          /:(?![^:]*:)|\s+-\s+|,\s*(?:replace|append)\b|\s+to\s+/i,
        );
        // Partial edits may put the case at the end of the requesting clause.
        if (explicit) return [explicit];
        return [
          /\s+on\s+/i.test(text.split(":")[0]!)
            ? nameSlot(text, /\s+on\s+/i, /:(?![^:\n]*:)|\s+-\s+|\n/i)
            : null,
          // "Update the problem statement and don't change anything else PS-12: ..."
          nameSlot(
            text,
            /^.*?\b(?:statement|condition|plan|lessons? learned|anything else)\??\s+(?=(?:PS|PPS)-)/i,
            /:(?![^:\n]*:)|\s+-\s+|\n/i,
          ),
        ];
      },
      contentValues(c),
    );
    if (groundedCase?.id !== row.id) return askCase();
    gate(op, row);
    await permitted(c, row, op);
    const originals = currentValues(op, row);
    const plan: CaseSustainClosurePlan = {
      operation: op,
      siteId: site.id,
      caseId: row.id,
      case: row,
      originals,
      values: {},
      auditIds: [],
      lessonIds: [],
      historyIds: [],
      relatedHash: null,
      preparedAt: Date.now(),
    };
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [{ label: "Problem Solving case", value: visible(caseLabel(row)) }];
    const put = (label: string, before: string | null, after: string | null) =>
      changes.push({
        label,
        value: trimmed(before) === trimmed(after) ? "Unchanged" : "Changed",
        before: display(before),
        after: display(after),
      });
    let title = "",
      note: string | undefined;
    const grounded = (v: string | null | undefined) =>
      !!v &&
      texts.some((t) => {
        const norm = key(v);
        if (
          ![d.target, row.title, row.case_number, caseLabel(row)].some(
            (x) => x && key(x) === norm,
          )
        )
          return key(t).includes(norm);
        // A value identical to the selector must have been supplied separately.
        return (
          key(t) === norm ||
          key(
            t
              .split(/:|\s+(?:because|since|so that)\b/i)
              .slice(1)
              .join(" "),
          ).includes(norm)
        );
      });
    const optional = (v: string | null | undefined, field: string) => {
      const last = currentTexts.at(-1) ?? "";
      if (
        key(latest) === "leave blank" &&
        (key(v ?? "") === "leave blank" ||
          (last.startsWith("My answers: ") &&
            key(last).includes("your own " + field)))
      )
        return null;
      return trimmed(v);
    };
    const clearRequested =
      /\b(?:clear|delete|erase|remove|unset|blank out)\b[^.!?:]*\b(?:problem statement|target condition|sustain plan|standardised|monitoring|owner|review date)\b/i.test(
        currentTexts[0]?.split(
          /:|\s+(?:because|since|so that)\b|[.!?]\s/i,
        )[0] ?? "",
      );
    if (isDefinition(op)) {
      const field =
        op === "update_problem_solving_problem_statement"
          ? "problem_statement"
          : "target_condition";
      const value =
        field === "problem_statement" && "problem_statement" in d
          ? d.problem_statement
          : field === "target_condition" && "target_condition" in d
            ? d.target_condition
            : null;
      const q =
        field === "problem_statement"
          ? "problem_statement_update_value"
          : "target_condition_update_value";
      const label =
        field === "problem_statement"
          ? "Problem statement"
          : "Target condition";
      requireValid(!clearRequested, "The required field cannot be cleared.");
      if (!grounded(value))
        return question(q, "What should the " + label.toLowerCase() + " say?");
      const edit = "edit_mode" in d ? d.edit_mode : null;
      const find = "find_text" in d ? d.find_text : null;
      const old = originals[field] ?? "";
      let next = trimmed(value)!;
      const requested = requestedEdit(currentTexts[0] ?? "", c, find);
      if ((edit ?? "set") !== requested)
        return question(
          q,
          "Should the field be appended to or should exact text be replaced, or should it be set?",
        );
      if (edit === "append") {
        next = [old.trim(), next].filter(Boolean).join("\n");
      } else if (edit === "replace") {
        if (!find || !grounded(find))
          return question(
            q,
            "Which exact text should be replaced, and with what?",
          );
        const first = old.indexOf(find);
        if (first < 0 || first !== old.lastIndexOf(find))
          return question(
            q,
            "The text to replace must occur exactly once. Specify the exact text.",
          );
        next = (
          old.slice(0, first) +
          next +
          old.slice(first + find.length)
        ).trim();
      }
      requireValid(
        next.length >= 1 && next.length <= 4000,
        "The resulting field must contain 1–4000 characters.",
      );
      plan.values = { [field]: next };
      requireValid(
        !equalTrimmed(originals, plan.values),
        "This update would not change the field.",
      );
      plan.auditIds = (await audit(c, row.id))
        .filter((a) => a.event_action === auditAction(op))
        .map((a) => a.id);
      put(label, old, next);
      title = "Update " + label.toLowerCase();
    } else if (isSustain(op) && "standardised" in d && "owner" in d) {
      requireValid(
        !clearRequested,
        "Required sustain plan fields cannot be cleared.",
      );
      const v = {
        standardised:
          trimmed(d.standardised) ?? trimmed(originals.standardised),
        owner: originals.owner ?? null,
        monitoring: trimmed(d.monitoring) ?? trimmed(originals.monitoring),
        review_date: trimmed(d.review_date) ?? originals.review_date ?? null,
      };
      if (
        !v.standardised ||
        (d.standardised !== null && !grounded(d.standardised))
      )
        return question(
          "sustain_plan_standardised",
          "What will be standardised?",
        );
      if (!v.monitoring || (d.monitoring !== null && !grounded(d.monitoring)))
        return question("sustain_plan_monitoring", "How will it be monitored?");
      requireValid(
        v.standardised.length <= 4000 && v.monitoring.length <= 4000,
        "Sustain plan text must not exceed 4000 characters.",
      );
      const all = await people(c);
      const eligible = await assignable(c, row, all);
      const askOwner = () =>
        question(
          "sustain_plan_owner",
          "Who should own the sustain plan?",
          choices(eligible, eligible, personLabel),
        );
      if (d.owner) {
        const candidates = eligible.map((p) => ({
          ...p,
          id: p.membership_id,
          name: personLabel(p),
          aliases: [
            ...(p.membership_id === row.owner_membership_id
              ? ["case owner"]
              : []),
            ...(p.membership_id === c.membershipId ? ["me"] : []),
          ],
        }));
        const matched = groundCatalogueReference(
          currentTexts,
          d.owner,
          candidates,
          (text) => {
            const owner = nameSlot(
              text,
              /\bowner\s*[:=]?\s+|\bowned\s+by\s+/i,
              /;\s*|,\s*(?:monitoring|review date)\b/i,
            );
            if (owner) return [owner];
            // Positional full sustain plan (standardised; owner; monitoring;
            // review date) is one explicit grammar used by Question Cards.
            const parts = text.split(/;\s*/);
            return parts.length === 4 ? [parts[1]!.trim()] : [];
          },
          /(?:who|which|what).*owner/i,
        );
        if (!matched) return askOwner();
        v.owner = matched.membership_id;
      }
      const owner = all.find((p) => p.membership_id === v.owner);
      if (!owner) return askOwner();
      if (
        !validDate(v.review_date) ||
        (d.review_date !== null && !grounded(d.review_date))
      )
        return question(
          "sustain_plan_review_date",
          "What review date (YYYY-MM-DD, today or later)?",
        );
      plan.values = v;
      requireValid(
        !equalTrimmed(originals, v),
        "This update would not change the sustain plan.",
      );
      put(
        "What will be standardised",
        originals.standardised ?? null,
        v.standardised,
      );
      put(
        "Owner",
        all.find((p) => p.membership_id === originals.owner)?.display_name ??
          (originals.owner ? "Previous owner" : null),
        personLabel(owner),
      );
      put(
        "How it will be monitored",
        originals.monitoring ?? null,
        v.monitoring,
      );
      put("Review date", originals.review_date ?? null, v.review_date);
      title = Object.values(originals).some(Boolean)
        ? "Update sustain plan"
        : "Create sustain plan";
    } else if (isLesson(op) && "what_happened" in d) {
      if (!grounded(d.what_happened))
        return question("lessons_learned_what_happened", "What happened?");
      if (!grounded(d.what_learned))
        return question("lessons_learned_what_learned", "What did you learn?");
      const v = {
        what_happened: trimmed(d.what_happened),
        what_learned: trimmed(d.what_learned),
        standardise: optional(d.standardise, "standardise"),
        apply_elsewhere: optional(d.apply_elsewhere, "apply elsewhere"),
        notes: optional(d.notes, "notes"),
      };
      for (const [k, value] of Object.entries(v)) {
        if (value && !grounded(value))
          return question(
            "case_sustain_closure_rationale",
            "Give your own " + k.replaceAll("_", " ") + " text or leave blank.",
            blankChoice,
          );
        requireValid(
          !value || value.length <= 4000,
          "Lesson text must not exceed 4000 characters.",
        );
      }
      const ls = await lessons(c, row.id);
      requireValid(
        !ls.some(
          (l) =>
            trimmed(l.what_happened) === v.what_happened &&
            trimmed(l.what_learned) === v.what_learned,
        ),
        "An identical lesson already exists. Open the case to review it.",
      );
      plan.lessonIds = ls.map((l) => l.id);
      plan.values = v;
      for (const [k, value] of Object.entries(v))
        changes.push({
          label: k.replaceAll("_", " "),
          value: visible(value ?? "None"),
        });
      title = "Record lessons learned";
    } else if (isClose(op) && "closure_outcome" in d) {
      const o = d.closure_outcome;
      const opts = CLOSURE_OUTCOMES.map((x) => ({
        label: closureOutcomeLabel(x),
        value: x,
      }));
      const outcomeGrounded = (v: string) =>
        grounded(v) ||
        grounded(closureOutcomeLabel(v)) ||
        texts.some((t) => {
          const norm = key(t);
          return v === "transferred"
            ? /\btransfer(?:red)?\b/.test(norm)
            : v === "resolved_without_verified_cause"
              ? /resolved (?:without (?:a )?verified cause|unverified cause)/.test(
                  norm,
                )
              : /resolved (?:with (?:a )?verified cause|verified cause)/.test(
                  norm,
                );
        });
      if (!o || !outcomeGrounded(o))
        return question(
          "case_close_outcome",
          "Choose the closure outcome.",
          opts,
        );
      const rationale = optional(d.rationale, "closure rationale");
      if (
        (o === "resolved_without_verified_cause" && !rationale) ||
        (rationale && !grounded(rationale))
      )
        return question(
          "case_sustain_closure_rationale",
          "What is your own closure rationale?",
          o === "resolved_without_verified_cause" ? [] : blankChoice,
        );
      requireValid(
        !rationale || rationale.length <= 4000,
        "The rationale must not exceed 4000 characters.",
      );
      const r = await related(c, row);
      const v = { closure_outcome: o, rationale };
      closureGate(row, v, r);
      plan.values = v;
      plan.relatedHash = r.hash;
      plan.historyIds = r.history.map((h) => h.id);
      changes.push(
        { label: "Status", value: "Active → Closed" },
        { label: "Closure outcome", value: closureOutcomeLabel(o) },
        { label: "Rationale", value: visible(rationale ?? "None") },
        {
          label: "Verified causes",
          value: String(r.hs.filter((h) => h.status === "verified").length),
        },
        {
          label: "Effectiveness checks",
          value:
            r.eff.length +
            " total; " +
            r.eff.filter((x) => x.result === "pass").length +
            " passed",
        },
      );
      note =
        "This will close the case. Its problem statement, target condition and sustain plan can no longer be changed, and the case workspace will disable further editing.";
      if (o === "transferred")
        note +=
          " This records the case as closed and transferred. It does not send the case to another person or system.";
      const outstanding = r.cts.filter(
        (x) => x.status === "proposed" || x.status === "active",
      );
      if (outstanding.length) {
        changes.push({
          label: "Outstanding containments",
          value: outstanding.map((x) => visible(x.description)).join("; "),
        });
        note += " Closing the case will not release these containments.";
      }
      if (
        !row.sustain_plan_standardised ||
        !row.sustain_plan_owner_membership_id ||
        !row.sustain_plan_monitoring ||
        !row.sustain_plan_review_date
      )
        note += " No complete sustain plan is recorded.";
      if (!r.ls.length) note += " No lessons learned are recorded.";
      title = "Close case";
    } else return fail(unverifiable);
    requireValid(
      Buffer.byteLength(JSON.stringify(plan), "utf8") <= 36000,
      "This case is too large to approve safely in chat. Open the case page.",
    );
    return {
      ok: true as const,
      caseSustainClosurePlan: structuredClone(plan),
      preview: {
        title: title + " for " + visible(site.name),
        target: "Problem Solving",
        changes,
        ...(note ? { note } : {}),
      },
    };
  } catch (e) {
    return exception(e);
  }
}

const pending = new Set<string>();
const attempts = new Map<string, number>();
async function reread(c: Context, p: CaseSustainClosurePlan) {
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
  return { row, unitIds };
}
async function recover(
  c: Context,
  p: CaseSustainClosurePlan,
  row: Case,
): Promise<string | null> {
  const op = p.operation;
  if (isDefinition(op) || isSustain(op)) {
    if (
      equalTrimmed(p.originals, p.values) ||
      !same(currentValues(op, row), p.values) ||
      row.updated_at === p.case.updated_at ||
      !fresh(row.updated_at, p)
    )
      return null;
    if (isDefinition(op)) {
      const field =
        op === "update_problem_solving_problem_statement"
          ? "problem_statement"
          : "target_condition";
      const value = p.values[field]!;
      if (
        !(await audit(c, row.id)).some(
          (a) =>
            !p.auditIds.includes(a.id) &&
            a.event_action === auditAction(op) &&
            a.event_outcome === "succeeded" &&
            a.actor_membership_id === c.membershipId &&
            fresh(a.created_at, p) &&
            a.metadata?.excerpt === Array.from(value).slice(0, 240).join(""),
        )
      )
        return null;
    }
    return row.id;
  }
  if (isLesson(op)) {
    const matches = (await lessons(c, row.id)).filter(
      (l) =>
        !p.lessonIds.includes(l.id) &&
        l.created_by_membership_id === c.membershipId &&
        fresh(l.created_at, p) &&
        lessonMatches(l, p.values),
    );
    return matches.length === 1 ? matches[0]!.id : null;
  }
  if (isClose(op)) {
    if (
      p.case.status !== "active" ||
      row.status !== "closed" ||
      row.closed_by_membership_id !== c.membershipId ||
      !fresh(row.closed_at, p) ||
      row.closure_outcome !== p.values.closure_outcome ||
      row.closure_rationale !== p.values.rationale
    )
      return null;
    const rationale =
      p.values.closure_outcome +
      (p.values.rationale ? ": " + p.values.rationale : "");
    return (await histories(c, row.id)).some(
      (h) =>
        !p.historyIds.includes(h.id) &&
        h.from_status === "active" &&
        h.to_status === "closed" &&
        h.changed_by_membership_id === c.membershipId &&
        fresh(h.changed_at, p) &&
        h.rationale === rationale,
    )
      ? row.id
      : null;
  }
  return null;
}
async function validateWrite(c: Context, p: CaseSustainClosurePlan, row: Case) {
  const op = p.operation;
  requireValid(same(row, p.case), stale);
  gate(op, row);
  if (isDefinition(op) || isSustain(op))
    requireValid(
      !equalTrimmed(currentValues(op, row), p.values),
      "This update would not change the current values.",
    );
  if (isDefinition(op))
    requireValid(
      same(
        (await audit(c, row.id))
          .filter((a) => a.event_action === auditAction(op))
          .map((a) => a.id),
        p.auditIds,
      ),
      stale,
    );
  if (isSustain(op)) {
    requireValid(
      validDate(p.values.review_date ?? null),
      "The review date has passed. Request a new proposal.",
    );
    const all = await people(c);
    const active = all.find((x) => x.membership_id === p.values.owner);
    requireValid(active, "The sustain plan owner is no longer active.");
    if (p.values.owner !== p.originals.owner)
      requireValid(
        (await assignable(c, row, all)).some(
          (x) => x.membership_id === active.membership_id,
        ),
        denied,
      );
  }
  if (isLesson(op)) {
    const ls = await lessons(c, row.id);
    requireValid(
      same(
        ls.map((l) => l.id),
        p.lessonIds,
      ),
      stale,
    );
    requireValid(
      !ls.some(
        (l) =>
          trimmed(l.what_happened) === p.values.what_happened &&
          trimmed(l.what_learned) === p.values.what_learned,
      ),
      "An identical lesson already exists.",
    );
  }
  if (isClose(op)) {
    const r = await related(c, row);
    requireValid(
      r.hash === p.relatedHash &&
        same(
          r.history.map((h) => h.id),
          p.historyIds,
        ),
      stale,
    );
    closureGate(row, p.values, r);
  }
}
function mapError(error: unknown) {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "42501")
    return /trial|read.only/i.test(e.message ?? "")
      ? "This trial is read-only."
      : denied;
  if (e?.code === "P0002" || e?.code === "23503") return notFound;
  if (["22023", "23505", "23514", "55000"].includes(e?.code ?? ""))
    return "The case or requested values are no longer eligible. Check the case and request a new proposal.";
  return unverifiable;
}
async function write(c: Context, p: CaseSustainClosurePlan) {
  const v = p.values,
    target_case_id = p.caseId;
  switch (p.operation) {
    case "update_problem_solving_problem_statement":
      return c.supabase.rpc(p.operation, {
        target_case_id,
        target_problem_statement: v.problem_statement!,
      });
    case "update_problem_solving_target_condition":
      return c.supabase.rpc(p.operation, {
        target_case_id,
        target_target_condition: v.target_condition!,
      });
    case "upsert_problem_solving_sustain_plan":
      return c.supabase.rpc(p.operation, {
        target_case_id,
        target_sustain_plan_standardised: v.standardised!,
        target_sustain_plan_owner_membership_id: v.owner!,
        target_sustain_plan_monitoring: v.monitoring!,
        target_sustain_plan_review_date: v.review_date!,
      });
    case "create_problem_solving_lessons_learned":
      return c.supabase.rpc(p.operation, {
        target_case_id,
        target_what_happened: v.what_happened!,
        target_what_learned: v.what_learned!,
        target_standardise: v.standardise as string,
        target_apply_elsewhere: v.apply_elsewhere as string,
        target_notes: v.notes as string,
      });
    case "close_problem_solving_case":
      return c.supabase.rpc(p.operation, {
        target_case_id,
        target_closure_outcome: v.closure_outcome!,
        target_closure_rationale: v.rationale as string,
      });
  }
}
export async function validateCaseSustainClosureReceipt(
  c: Context,
  p: CaseSustainClosurePlan,
  receiptId?: string,
) {
  try {
    await reread(c, p);
    if (isLesson(p.operation)) {
      const ls = await lessons(c, p.caseId);
      requireValid(!receiptId || ls.some((x) => x.id === receiptId), stale);
    } else requireValid(!receiptId || receiptId === p.caseId, stale);
    return { ok: true as const };
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceCaseSustainClosure(
  c: Context,
  p: CaseSustainClosurePlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = hash([lock, c.membershipId, p]);
  if (pending.has(lock)) return fail("A case change is already being saved.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v <= Date.now()) attempts.delete(k);
  try {
    const { row, unitIds } = await reread(c, p);
    const success = async (id: string, replay = false) => {
      let readable = false;
      try {
        readable = !!(await readCase(c, p.caseId, unitIds));
      } catch {
        /* fallback */
      }
      return {
        ok: true as const,
        id,
        label: visible(caseLabel(p.case)),
        href: readable
          ? "/platform/problem-solving/" + p.caseId
          : "/platform/problem-solving",
        ...(replay ? { alreadyCreated: true as const } : {}),
      };
    };
    if (attempts.has(attemptKey)) {
      const recovered = await recover(c, p, row);
      return recovered ? success(recovered, true) : fail(unverifiable);
    }
    await validateWrite(c, p, row);
    attempts.set(attemptKey, p.preparedAt + 31 * 60 * 1000);
    let error: unknown;
    try {
      const r = await write(c, p);
      if (!r.error) {
        if (
          isLesson(p.operation) &&
          z.string().uuid().safeParse(r.data).success
        ) {
          const id = r.data as string;
          const ls = await lessons(c, p.caseId);
          const l = ls.find((x) => x.id === id);
          if (
            l &&
            !p.lessonIds.includes(l.id) &&
            l.created_by_membership_id === c.membershipId &&
            fresh(l.created_at, p) &&
            lessonMatches(l, p.values)
          )
            return success(id);
        } else if (!isLesson(p.operation) && r.data === true)
          return success(p.caseId);
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    try {
      const current = await reread(c, p);
      const recovered = await recover(c, p, current.row);
      if (recovered) return success(recovered, true);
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
