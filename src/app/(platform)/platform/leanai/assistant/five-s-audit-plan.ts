import "server-only";
import { randomUUID } from "node:crypto";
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
  currentMemberHasOrganisationScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  standardVisibleAtSite,
  standardExecutionIds,
} from "@/lib/operational/standard-visibility";
import {
  resolveFiveSScoringScale,
  scoreIsOnFiveSScale,
} from "@/modules/5s/scoring-scale";
import { hasUsableFiveSAuditAnswer } from "@/modules/5s/audit-answer-usability";
import type {
  WorkspaceFiveSAuditProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  matchStrictSlots,
  normalizeStrictName,
  resolveStrictName,
  resolveRequestName,
  trimRequestPoliteness,
  stripRequestLeadingCourtesy,
  strictNameOptions,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";

export type FiveSAuditContext = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceFiveSAuditProposal;
};
type Context = FiveSAuditContext;
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
type Audit = Row<"five_s_audits">;
type Standard = Row<"five_s_standards">;
type Version = Row<"five_s_standard_versions">;
type Unit = Row<"organisation_units">;
type Occurrence = Row<"schedule_occurrences">;
type Definition = Row<"schedule_definitions">;
type Submission = Row<"template_submissions">;
type Section = Row<"template_sections">;
type Question = Row<"template_questions">;
type Answer = Row<"template_answers">;
type Finding = Row<"five_s_audit_findings">;
type ActionContext = Row<"five_s_action_context">;
type Evidence = Row<"five_s_evidence_links">;
type Operation =
  | "start_five_s_audit"
  | "upsert_five_s_audit_answer"
  | "create_five_s_finding"
  | "create_five_s_action"
  | "complete_five_s_audit";
type Values = Record<string, string | number | boolean | null>;
type Snapshot = {
  audit: Audit | null;
  standard: Standard;
  version: Version;
  unit: Unit;
  applicable: string[];
  occurrence: Occurrence | null;
  definition: Definition | null;
  submission: Submission | null;
  sections: Section[];
  questions: Question[];
  answers: Answer[];
  findings: Finding[];
  contexts: ActionContext[];
  evidence: Evidence[];
  existingAudits: Audit[];
};
export type FiveSAuditPlan = {
  operation: Operation;
  siteId: string;
  auditId: string | null;
  standardId: string;
  unitId: string;
  preparedAt: number;
  values: Values;
  snapshot: Snapshot;
};
const operation = (c: Context) =>
  c.proposal.type.slice("five_s.".length) as Operation;
const unverifiable =
  "The 5S audit could not be verified safely. Open the audit page before trying again.";
const denied = "You do not have permission for this 5S audit operation.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const visible = (v: string) =>
  v
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
const shortLabel = (v: string) => {
  const x = visible(v);
  return x.length > 160 ? x.slice(0, 159).trimEnd() + "…" : x;
};
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const trim = (v: string | null | undefined) => v?.trim() || null;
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
          id: "five_s_audit_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
function catalogue<T>(
  all: readonly T[],
  label: (r: T) => string,
  aliases: (r: T) => readonly string[] = () => [],
) {
  return all.map((row, index) => ({
    id: String(index),
    name: label(row),
    aliases: aliases(row),
    label: shortLabel(label(row)),
    row,
  }));
}
const choose = <T>(all: T[], label: (r: T) => string) =>
  strictNameOptions(catalogue(all, label))
    .map(({ label }) => ({ label, value: label }))
    .slice(0, 6);

type NameSlot =
  | "standard"
  | "area"
  | "schedule"
  | "target"
  | "question"
  | "section"
  | "finding"
  | "assignee";
type Slots = Partial<Record<NameSlot, string[]>>;

// These are syntactic slots of the audit operations, not a list of words
// which can legally follow a known name. Keep the original punctuation and
// quotes in a captured slot so that an extension cannot turn into a match.
function requestNameSlots(
  op: Operation,
  message: string,
  content?: string | null,
  moduleNoun = false,
): Slots {
  const text = stripRequestLeadingCourtesy(message)
    .trim()
    .replace(
      /^(?:(?:actually|please|now)[, ]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:i|we)(?:['’]d like to| would like to| want to| need to)\s+|let['’]s\s+)?/i,
      "",
    );
  const m = (pattern: RegExp, value = text) => matchStrictSlots(pattern, value);
  const slots: Slots = {};
  const put = (slot: NameSlot, raw: string | undefined) => {
    if (raw?.trim()) (slots[slot] ??= []).push(raw.trim());
  };
  if (op === "start_five_s_audit") {
    // "Start a 5S audit using <standard> in <area>" and the scheduled
    // "<standard> audit in <area>: <occurrence>" variant.
    const areaFirst = m(
      /^(?:start|begin|open|do)\b.*?\baudit\s+(?:in|at)\s+(.*?)\s+(?:using|with)\s+(.*)$/is,
    );
    if (areaFirst) {
      put("area", areaFirst[1]);
      put("standard", areaFirst[2]);
      return slots;
    }
    const using =
      m(
        /^(?:start|begin|open|do)\b.*?\b(?:using|with)\s(.*?)\s+(?:in|at)(?:\s+(.*))?$/is,
      ) ?? m(/^(?:start|begin|open|do)\b.*?\b(?:using|with)\s+(.*)$/is);
    const prefixed = m(
      /^(?:start|begin|open|do)\s+(?:(?:a|the|scheduled)\s+)*(.*?)\s+audit\b(?:\s+(?:in|at)\s+(.*))?$/is,
    );
    const selected = using ?? prefixed;
    if (selected) {
      put("standard", selected[1]);
      if (/\bscheduled\b/i.test(text)) {
        const place =
          (selected[2] && m(/^(.*?)(?:\s*:\s*(.*))?$/s, selected[2])) ||
          undefined;
        put("area", place?.[1]);
        put("schedule", place?.[2]);
      } else put("area", selected[2]);
    } else {
      // A partial request can be completed with exact Question Card replies.
      const area = m(
        /^(?:start|begin|open|do)\b.*?\baudit\s+(?:in|at)\s+(.*)$/is,
      );
      put("area", area?.[1]);
    }
    return slots;
  }
  // A target is delimited by the audit noun (or the anaphoric "one").
  // The whole preceding phrase belongs to the target, not just a name
  // appearing within it. Completion also permits a bare audit label.
  const complete = m(
    moduleNoun
      ? /^(?:complete|finish|submit|finalise|finalize)\s+(?:(?:the|this)\s+)?(.*?)(?:\s+(?:(?:5\s*s|five\s+s)\s+)?(?:audit|one)[?!]?[.]?)?$/is
      : /^(?:complete|finish|submit|finalise|finalize)\s+(?:(?:the|this)\s+)?(.*?)(?:\s+(?:audit|one)[?!]?[.]?)?$/is,
  );
  if (op === "complete_five_s_audit" && complete) {
    const area = m(
      /^(?:complete|finish|submit|finalise|finalize)\s+(?:the\s+)?(?:(?:5\s*s|five\s+s)\s+)?audit\s+(?:in|at|for)\s+(.*)$/is,
    );
    put("target", area?.[1] ?? complete[1]);
    return slots;
  }
  if (op === "upsert_five_s_audit_answer") {
    // Two complete answer grammars. The second one places the question
    // after the audit name. Both capture whole name slots.
    const after = m(
      /^(?:answer|score|mark|set|change|update|record|save)\s+(?:the\s+)?(?:answer\s+for\s+)?question\s+(?:in|on)\s+(?:the\s)?(.*?)\s+audit\s+(?:question\s+)?(.*?)(?=\s+(?:with|as|to)\s+|:\s+|$)/is,
    );
    const before = m(
      /^(?:answer|score|mark|set|change|update|record|save)\s+(?:the\s+)?(?:answer\s+for\s+)?(.*?)(?:\s+question)?\s+(?:in|on)\s+(?:the\s)?(.*?)\s+audit(?=\s*(?:$|:\s*|[.!?]$|(?:as|with|to|n\/a|not applicable)\b))/is,
    );
    put("target", after?.[1] ?? before?.[2]);
    put("question", after?.[2] ?? before?.[1]);
  } else {
    // Separate the target from the optional explicitly requested linked
    // records and from supplied content. Never scan that content for names.
    const request = m(
      /^(?:record|add|log|capture|create|raise)\b.*?\b(?:in|on)\s+(?:the\s)?(.*?)\s+audit(\s*(?=$|:\s*|[.!?]$|(?:under|for|linked to|assigned to)\b).*)$/is,
    );
    put("target", request?.[1]);
    const audit = request?.[2] ?? "";
    // A colon in a record name is not a content delimiter. Recognise only
    // a colon followed by the explicitly supplied observation or action title;
    // quote-aware captures retain any earlier colon in the complete name.
    const delimiters = [...audit.matchAll(/:/g)].flatMap(({ index }) => {
      const split = m(new RegExp("^(.{" + index + "}):\\s*(.*)$", "s"), audit);
      if (!split) return [];
      const first = m(/^(.*?);/, split[2] ?? "")?.[1] ?? split[2] ?? "";
      return content &&
        [split[2] ?? "", first].some(
          (value) =>
            normalizeContent(value) === normalizeContent(content) ||
            normalizeContent(trimRequestPoliteness(value)) ===
              normalizeContent(content),
        )
        ? [split]
        : [];
    });
    const delimiter = delimiters.length === 1 ? delimiters[0] : undefined;
    const named = delimiter?.[1] ?? audit;
    const supplied = delimiter?.[2] ?? "";
    const link = m(/^\s+under\s+(.*?)(?=\s+for\s+|$)/is, named);
    put("section", link?.[1]);
    if (op === "create_five_s_action") {
      const finding = m(
        /^\s+linked to\s+(?:the\s+finding\s+)?(.*?)(?=,\s+assigned to\s+|\s+assigned to\s+|$)/is,
        named,
      );
      put("finding", finding?.[1]);
      const person = m(
        /(?:,\s*|\s+)assigned to\s+(.*?)(?=\s+and due\s+|,\s+due\s+|$)/is,
        named,
      );
      put("assignee", person?.[1]);
      // The action form also accepts the explicit compact
      // "<title>; <assignee>; <due date>" sequence following a colon.
      const compact = m(/^(.*?);\s*(.*?);\s*([^;]+)$/s, supplied);
      if (compact) put("assignee", compact[2]);
    }
    const linkedQuestion = m(
      /^(?:\s+under\s+.*?)?\s+for\s+(?:the\s+question\s+)?(.*?)(?=,\s+assigned to\s+|\s+assigned to\s+|$)/is,
      named,
    );
    put("question", linkedQuestion?.[1]);
  }
  return slots;
}

// The generated question text only identifies a field; it never supplies a
// value. A card response to that field supersedes the original slot.
function cardField(prompt: string): NameSlot | "link" | undefined {
  if (
    normalizeStrictName(prompt) === "link this action to a question or finding"
  )
    return "link";
  if (/^(?:which|select)\b/i.test(prompt)) {
    if (/\bstandard\b/i.test(prompt)) return "standard";
    if (/\b(?:area|unit)\b/i.test(prompt)) return "area";
    if (/\b(?:schedule|scheduled|occurrence)\b/i.test(prompt))
      return "schedule";
    if (/\bcategory\b/i.test(prompt)) return "section";
    if (/\bquestion\b/i.test(prompt)) return "question";
    if (/\bfinding\b/i.test(prompt)) return "finding";
    if (/\baudit\b/i.test(prompt)) return "target";
  }
  if (/\b(?:who|assign|own)\b/i.test(prompt)) return "assignee";
  return undefined;
}

function cardNameReplies(reply: string) {
  if (!/^my answers:\s*/i.test(reply)) return [];
  const values = cardAnswerValues(reply);
  const fields = reply
    .split(/;\s*\d+\)\s*/)
    .map((part) =>
      cardField(
        part.replace(/^my answers:\s*\d+\)\s*/i, "").split(" → ")[0] ?? "",
      ),
    );
  return values.map((value, index) => ({ value, field: fields[index] }));
}

function resolveSlot<T>(
  messages: readonly string[],
  op: Operation,
  content: string | null,
  field: NameSlot,
  proposed: string | null,
  all: T[],
  label: (r: T) => string,
  aliases?: (r: T) => readonly string[],
  reservedNames: readonly string[] = [],
): T[] {
  if (!proposed) return [];
  const entries = catalogue(all, label, aliases);
  const message = messages[0] ?? "";
  const request = requestNameSlots(op, message, content)[field] ?? [];
  // A courtesy after the operation noun ("complete the Packing audit please")
  // may change where the name slot ends. The shared resolver still prefers
  // any full literal raw name, including ambiguous or inapplicable matches.
  const polite = trimRequestPoliteness(message);
  let alternatives =
    polite !== message.trim() || op === "complete_five_s_audit"
      ? (requestNameSlots(op, polite, content, true)[field] ?? [])
      : [];
  let slots = request.length ? request : alternatives;
  let fromRequest = slots.length > 0;
  if (!request.length) alternatives = [];
  for (const reply of messages.slice(1)) {
    if (/^my answers:\s*/i.test(reply)) {
      const replies = cardNameReplies(reply);
      const targeted = replies.filter((item) => item.field === field);
      if (targeted.length) {
        slots = targeted.map((item) => item.value);
        alternatives = [];
        fromRequest = false;
      } else if (
        !slots.length &&
        (field === "question" || field === "finding")
      ) {
        const links = replies.filter((item) => item.field === "link");
        if (links.length) {
          slots = links.map((item) => item.value);
          alternatives = [];
          fromRequest = false;
        }
      }
    } else if (!slots.length && resolveRequestName(reply, null, entries)) {
      slots = [reply];
      alternatives = [];
      fromRequest = false;
    }
  }
  const found = slots.map((slot, index) => {
    let alternative = alternatives[index];
    // "question Cleanliness" can be a noun introducer or a literal
    // question called "Question Cleanliness"; prefer the literal record.
    if (field === "question" && fromRequest) {
      const candidate = alternative ?? slot;
      if (/^question\s+/i.test(candidate))
        alternative = candidate.replace(/^question\s+/i, "");
    }
    // A compound audit noun is an alternative grammar, not permission to
    // shorten the name of a real site area with no readable audit.
    if (
      alternative &&
      !resolveRequestName(slot, null, entries) &&
      reservedNames.some(
        (name) => !!resolveRequestName(slot, null, [{ id: "reserved", name }]),
      )
    )
      return null;
    return resolveRequestName(slot, proposed, entries, alternative);
  });
  if (
    !found.length ||
    found.some((entry) => !entry || entry.id !== found[0]?.id)
  )
    return [];
  return [found[0]!.row];
}
function one<T>(list: T[], message = unverifiable) {
  requireValid(list.length === 1, message);
  return list[0]!;
}
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before working on a 5S audit in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. 5S audits cannot be changed.",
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
          !row.grace_expires_at ||
          Date.parse(row.grace_expires_at) > Date.now()),
      "LeanAI requires an active trial or subscription.",
    );
  }
  const entitlement = await assertPlanModuleWrite("five_s");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  if (operation(c) === "create_five_s_action") {
    const e = await assertPlanModuleWrite("actions");
    requireValid(e.ok, e.ok ? "" : e.error);
  }
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(resolved.unitIds?.includes(site.id), unverifiable);
  return { site, unitIds: resolved.unitIds! };
}
async function rows<T extends Table>(
  c: Context,
  table: T,
  filters: Record<string, string | readonly string[]> = {},
): Promise<Row<T>[]> {
  // Dynamic filters are checked against returned rows as well as applied to RLS reads.
  type Query = {
    eq: (k: string, v: string) => Query;
    in: (k: string, v: readonly string[]) => Query;
    order: (k: string) => Query;
    range: (
      a: number,
      b: number,
    ) => PromiseLike<{ data: unknown[] | null; error: unknown }>;
  };
  const all: Row<T>[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = (c.supabase.from(table).select("*") as unknown as Query).eq(
      "organisation_id",
      c.organisationId,
    );
    for (const [k, v] of Object.entries(filters))
      query = typeof v === "string" ? query.eq(k, v) : query.in(k, v);
    const result = await query
      .order(table === "action_assignees" ? "membership_id" : "id")
      .range(offset, offset + 499);
    requireValid(!result.error && result.data, unverifiable);
    for (const raw of result.data) {
      const row = raw as Record<string, unknown>;
      requireValid(
        row.organisation_id === c.organisationId &&
          Object.entries(filters).every(([k, v]) =>
            typeof v === "string" ? row[k] === v : v.includes(String(row[k])),
          ),
        unverifiable,
      );
      all.push(raw as Row<T>);
    }
    if (result.data.length < 500) return all;
  }
}
const scopedAudit = (a: Audit, units: string[]) =>
  a.site_unit_id !== null &&
  units.includes(a.site_unit_id) &&
  units.includes(a.unit_id);
async function auditRows(c: Context, units: string[]) {
  return (await rows(c, "five_s_audits", { site_unit_id: units })).filter((a) =>
    scopedAudit(a, units),
  );
}
async function occurrenceFor(
  c: Context,
  id: string | null,
  standardId: string,
  unitId: string,
  units: string[],
) {
  if (!id) return { occurrence: null, definition: null };
  const occurrence = one(
    await rows(c, "schedule_occurrences", { id }),
    "The scheduled occurrence is unavailable.",
  );
  const definition = one(
    await rows(c, "schedule_definitions", {
      id: occurrence.schedule_definition_id,
    }),
    "The scheduled occurrence is unavailable.",
  );
  requireValid(
    occurrence.site_unit_id &&
      units.includes(occurrence.site_unit_id) &&
      occurrence.unit_id === unitId &&
      definition.activity_resource_id === standardId,
    "The schedule does not belong to this standard and area.",
  );
  return { occurrence, definition };
}
async function snapshotStart(
  c: Context,
  units: string[],
  standardId: string,
  unitId: string,
  occurrenceId: string | null,
): Promise<Snapshot> {
  const standard = one(await rows(c, "five_s_standards", { id: standardId }));
  const versions = await rows(c, "five_s_standard_versions", {
    standard_id: standardId,
  });
  const published = versions
    .filter((v) => v.status === "published")
    .sort((a, b) => b.version_number - a.version_number);
  const version = published[0];
  requireValid(version, "This 5S standard has no published version.");
  const unit = one(await rows(c, "organisation_units", { id: unitId }));
  requireValid(units.includes(unitId), unverifiable);
  const applicable = (
    await rows(c, "five_s_standard_applicable_units", {
      standard_id: standardId,
    })
  )
    .map((x) => x.unit_id)
    .sort();
  const existingAudits = (await auditRows(c, units)).filter(
    (a) =>
      (a.unit_id === unitId &&
        versions.some((v) => v.id === a.standard_version_id)) ||
      (!!occurrenceId && a.schedule_occurrence_id === occurrenceId),
  );
  return {
    audit: null,
    standard,
    version,
    unit,
    applicable,
    ...(await occurrenceFor(c, occurrenceId, standardId, unitId, units)),
    submission: null,
    sections: [],
    questions: [],
    answers: [],
    findings: [],
    contexts: [],
    evidence: [],
    existingAudits,
  };
}
async function snapshotAudit(
  c: Context,
  units: string[],
  auditId: string,
  op: Operation,
): Promise<Snapshot> {
  const audit = one(await rows(c, "five_s_audits", { id: auditId }));
  requireValid(scopedAudit(audit, units), unverifiable);
  const version = one(
    await rows(c, "five_s_standard_versions", {
      id: audit.standard_version_id,
    }),
  );
  const standard = one(
    await rows(c, "five_s_standards", { id: version.standard_id }),
  );
  const unit = one(await rows(c, "organisation_units", { id: audit.unit_id }));
  const readSubmission =
    op === "upsert_five_s_audit_answer" || op === "complete_five_s_audit";
  const submission = readSubmission
    ? one(
        await rows(c, "template_submissions", { id: audit.submission_id }),
        "The submission is unreadable. Open the 5S audit page.",
      )
    : null;
  requireValid(
    !submission ||
      submission.template_version_id === version.template_version_id,
    unverifiable,
  );
  if (submission)
    requireValid(
      await currentMemberHasScopedPermission(
        "submissions.read",
        null,
        submission.created_by_membership_id,
      ),
      "The submission answers are unreadable. Open the 5S audit page.",
    );
  const sections =
    op === "start_five_s_audit"
      ? []
      : await rows(c, "template_sections", {
          template_version_id: version.template_version_id,
        });
  const questions =
    op === "start_five_s_audit"
      ? []
      : await rows(c, "template_questions", {
          template_version_id: version.template_version_id,
        });
  requireValid(
    questions.every((q) => sections.some((s) => s.id === q.section_id)),
    unverifiable,
  );
  const answers = readSubmission
    ? await rows(c, "template_answers", { submission_id: audit.submission_id })
    : [];
  requireValid(
    answers.every((a) => questions.some((q) => q.id === a.question_id)) &&
      new Set(answers.map((a) => a.question_id)).size === answers.length,
    unverifiable,
  );
  const findings =
    op === "create_five_s_finding" ||
    op === "create_five_s_action" ||
    op === "complete_five_s_audit"
      ? await rows(c, "five_s_audit_findings", { audit_id: auditId })
      : [];
  const contexts =
    op === "create_five_s_action" || op === "complete_five_s_audit"
      ? await rows(c, "five_s_action_context", { audit_id: auditId })
      : [];
  const evidence =
    op === "complete_five_s_audit"
      ? await rows(c, "five_s_evidence_links", { audit_id: auditId })
      : [];
  const validLink = (link: {
    section_id: string | null;
    question_id: string | null;
    finding_id?: string | null;
  }) => {
    const q = questions.find((x) => x.id === link.question_id);
    const f = findings.find((x) => x.id === link.finding_id);
    return (
      (!link.section_id || sections.some((x) => x.id === link.section_id)) &&
      (!link.question_id ||
        (!!q && (!link.section_id || q.section_id === link.section_id))) &&
      (!link.finding_id ||
        (!!f &&
          (!link.section_id || link.section_id === f.section_id) &&
          (!link.question_id || link.question_id === f.question_id)))
    );
  };
  requireValid(
    findings.every(validLink) &&
      contexts.every(validLink) &&
      evidence.every(validLink),
    unverifiable,
  );
  const occurrence = await occurrenceFor(
    c,
    audit.schedule_occurrence_id,
    standard.id,
    unit.id,
    units,
  );
  return {
    audit,
    version,
    standard,
    unit,
    applicable: [],
    ...occurrence,
    submission,
    sections,
    questions,
    answers,
    findings,
    contexts,
    evidence,
    existingAudits: [],
  };
}
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
async function people(c: Context) {
  const all: Person[] = [];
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
    all.push(
      ...p.people.filter(
        (x) =>
          x.status === "active" &&
          z.string().uuid().safeParse(x.membership_id).success,
      ),
    );
    if (page * (p.page_size ?? 100) >= p.total_count || !p.people.length) break;
  }
  return [...new Map(all.map((p) => [p.membership_id, p])).values()];
}
async function assignable(c: Context) {
  const ctx = await loadActionCreateContext();
  requireValid(ctx.currentMembershipId === c.membershipId, unverifiable);
  return (await people(c)).filter(
    (p) =>
      p.membership_id === c.membershipId ||
      ctx.assignablePeople.some((q) => q.membership_id === p.membership_id),
  );
}
const personLabel = (p: Person) => p.display_name?.trim() || "Team member";
async function permitted(
  c: Context,
  s: Snapshot,
  op: Operation,
  assignee?: string | null,
) {
  const auditor = s.audit?.auditor_membership_id ?? c.membershipId;
  const self = auditor === c.membershipId;
  requireValid(
    (await currentMemberHasScopedPermission("five_s.read", s.unit.id)) ||
      (self &&
        (await currentMemberHasScopedPermission(
          "five_s.read",
          null,
          c.membershipId,
        ))) ||
      (await currentMemberHasScopedPermission(
        "five_s.audit.review",
        s.unit.id,
      )),
    denied,
  );
  requireValid(
    (await currentMemberHasScopedPermission(
      "five_s.audit.perform",
      s.unit.id,
    )) ||
      (self &&
        (await currentMemberHasScopedPermission(
          "five_s.audit.perform",
          null,
          c.membershipId,
        ))),
    denied,
  );
  if (op !== "start_five_s_audit")
    requireValid(
      await currentMemberHasPermission("five_s.audit.perform"),
      denied,
    );
  if (op === "create_five_s_action") {
    requireValid(await currentMemberHasPermission("actions.create"), denied);
    if (assignee) {
      requireValid(
        (await assignable(c)).some((p) => p.membership_id === assignee),
        "The action assignee is no longer available.",
      );
      if (assignee !== c.membershipId)
        requireValid(
          await currentMemberHasScopedPermission("actions.assign", s.unit.id),
          denied,
        );
    }
  }
  if (op === "complete_five_s_audit")
    requireValid(
      await currentMemberHasOrganisationScopedPermission("submissions.create"),
      "Completing a 5S audit requires organisation-wide submissions.create permission.",
    );
}
function gate(c: Context, s: Snapshot, op: Operation) {
  if (op === "start_five_s_audit") {
    requireValid(s.unit.status === "active", "Choose an active area.");
    requireValid(
      s.version.status === "published",
      "Choose a published 5S standard.",
    );
    requireValid(
      standardExecutionIds(s.standard.visibility_scope, new Set(s.applicable), [
        s.unit.id,
      ]).has(s.unit.id),
      "The standard is not applicable to this area.",
    );
    if (s.occurrence)
      requireValid(
        s.occurrence.lifecycle_status === "open" &&
          !s.existingAudits.some(
            (a) => a.schedule_occurrence_id === s.occurrence?.id,
          ),
        "The scheduled occurrence is unavailable or already has an audit.",
      );
  } else {
    requireValid(
      s.audit?.status === "in_progress",
      "Only in-progress 5S audits can be changed.",
    );
    if (op === "upsert_five_s_audit_answer" || op === "complete_five_s_audit")
      requireValid(
        s.submission?.status === "draft",
        "The audit submission is not a readable draft.",
      );
    if (op === "complete_five_s_audit" && s.occurrence)
      requireValid(
        s.occurrence.lifecycle_status === "open",
        "The linked scheduled occurrence is unavailable.",
      );
  }
}
const labels = {
  start_five_s_audit: "Start 5S audit",
  upsert_five_s_audit_answer: "Save 5S answer",
  create_five_s_finding: "Record 5S finding",
  create_five_s_action: "Create 5S action",
  complete_five_s_audit: "Complete 5S audit",
};
const opOptions = Object.entries(labels).map(([value, label]) => ({
  label,
  value,
}));
type Payload = NonNullable<
  | WorkspaceFiveSAuditProposal["five_s_audit_start"]
  | WorkspaceFiveSAuditProposal["five_s_answer_upsert"]
  | WorkspaceFiveSAuditProposal["five_s_finding_create"]
  | WorkspaceFiveSAuditProposal["five_s_action_create"]
  | WorkspaceFiveSAuditProposal["five_s_audit_complete"]
>;
function payload(c: Context): Payload {
  const p = c.proposal;
  switch (p.type) {
    case "five_s.start_five_s_audit":
      return p.five_s_audit_start;
    case "five_s.upsert_five_s_audit_answer":
      return p.five_s_answer_upsert;
    case "five_s.create_five_s_finding":
      return p.five_s_finding_create;
    case "five_s.create_five_s_action":
      return p.five_s_action_create;
    case "five_s.complete_five_s_audit":
      return p.five_s_audit_complete;
  }
}
function userAnswerTexts(texts: readonly string[]) {
  return texts.flatMap((text) =>
    /^my answers:\s*/i.test(text) ? cardAnswerValues(text) : [text],
  );
}
const normal = (s: string) => key(s.replace(/[’‘]/g, "'"));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (text: string, v: string | null | undefined) =>
  !!v &&
  new RegExp(
    "(?<![\\p{L}\\p{N}])" + escape(normal(v)) + "(?![\\p{L}\\p{N}])",
    "u",
  ).test(normal(text));
const normalizeContent = (s: string) =>
  normal(s).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
function contents(c: Context) {
  return Object.entries(payload(c))
    .filter(
      ([k]) =>
        ![
          "target",
          "standard",
          "area",
          "schedule",
          "section",
          "question",
          "finding",
          "assignee",
        ].includes(k),
    )
    .map(([, v]) => v)
    .filter((v): v is string => typeof v === "string" && !!v);
}
const requestStart =
  /^(?:(?:actually|instead|rather|please|now)[, ]+)*(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:i|we)(?:'d like to| would like to| want to| need to)\s+|let's\s+)?(?:start|begin|open|do|answer|record|set|change|update|score|mark|add|log|capture|raise|create|complete|finish|submit|finalise|finalize|save)\b/i;
const negated =
  /^(?:(?:actually|please)[, ]+)*(?:no\b|what if\b|what happens\b|how\b|should\b|if\b|when\b|unless\b|suppose\b|imagine\b|did\b|is\b|was\b|were\b|has\b|have\b|can (?:we|i)\b|could (?:we|i)\b)|\b(?:don't|doesn't|didn't|do not|does not|did not|shouldn't|should not|wouldn't|would not|cannot|can't|never|no need)\b|\b(?:if|when|unless|provided that|only after|once)\b/i;
function requestingParts(c: Context, text: string) {
  let value = normal(
    stripRequestLeadingCourtesy(text.split(/leanai-e2e-5s-audit-/i)[0]!),
  );
  for (const content of contents(c).sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(
      "(\\b(?:to|with|as|saying|because|since)\\s+|:\\s*|[\u0022“])" +
        escape(normal(content)) +
        "(?=$|[\\s.,;!?\u0022”])",
      "gu",
    );
    value = value.replace(pattern, "$1[content]");
  }
  // Quoted spans are opaque for intent; the raw request and card values are
  // independently passed to the strict resolver without changing their text.
  value = value.replace(
    /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'(?:[^']|'(?=[\p{L}\p{N}]))*'(?![\p{L}\p{N}])|‘[^’]*’/gu,
    "[content]",
  );
  return value
    .split(/(?<=[.!?])\s+/u)
    .map((p) =>
      p
        .split(/\s+(?:because|since|so that)\b|:/i)[0]!
        .replace(
          /\s+(?:and|but)\s+(?:please\s+)?(?:don't|do not)\s+(?:change|touch|update|edit)\s+(?:anything|other things|everything)\s+else\b.*$/i,
          "",
        )
        .trim(),
    )
    .filter(Boolean);
}
type AuditChoice = {
  audit: Audit;
  standard: Standard;
  version: Version;
  unit: Unit;
  label: string;
  aliases: string[];
};
function classify(c: Context, text: string): Operation[] | null {
  const ops = new Set<Operation>();
  for (const request of requestingParts(c, text)) {
    if (isWithdrawn(request) || negated.test(request)) return null;
    if (!requestStart.test(request)) continue;
    if (
      /\bgemba\b|\b(?:schedule|publish|cancel)\s+(?:a|the)?\s*(?:5\s*s|five\s+s)?\s*(?:standard|audit)\b/i.test(
        request,
      )
    )
      return [];
    const context =
      /\b(?:5\s*s|five\s+s|audits?)\b/i.test(request) ||
      !!requestNameSlots(operation(c), request).target?.length;
    if (!context) continue;
    if (
      /\b(?:start|begin|open|do)\b/i.test(request) &&
      /\b(?:audits?|5\s*s|five\s+s)\b/i.test(request)
    )
      ops.add("start_five_s_audit");
    if (
      /\b(?:answer|score)\b/i.test(request) ||
      (/\b(?:set|change|update|record|save|mark)\b/i.test(request) &&
        /\b(?:question|answer|score|n\/a|not applicable)\b/i.test(request) &&
        !/\b(?:record|add|log|capture|create|raise)\s+(?:(?:a|an|the|this|new|5\s*s|corrective)\s+)*(?:findings?|actions?)\b/i.test(
          request,
        ))
    )
      ops.add("upsert_five_s_audit_answer");
    if (
      /\b(?:record|add|log|capture|create)\s+(?:(?:a|an|the|this|new|5\s*s)\s+)*findings?\b/i.test(
        request,
      )
    )
      ops.add("create_five_s_finding");
    if (
      /\b(?:raise|create|add)\s+(?:(?:a|an|the|this|new|5\s*s|corrective)\s+)*actions?\b/i.test(
        request,
      )
    )
      ops.add("create_five_s_action");
    if (/\b(?:complete|finish|submit|finalise|finalize)\b/i.test(request))
      ops.add("complete_five_s_audit");
  }
  return [...ops];
}
function followUp(c: Context, msg: string, index: number) {
  if (index === 0) return false;
  const s = normalizeContent(msg);
  if (operation(c) === "start_five_s_audit" && s === "start a separate audit")
    return true;
  if (
    operation(c) === "upsert_five_s_audit_answer" &&
    ["yes", "no", "n/a", "not applicable"].includes(s) &&
    (contents(c).some((v) => normalizeContent(v) === s) ||
      ("not_applicable" in payload(c) && ["n/a", "not applicable"].includes(s)))
  )
    return true;
  if (
    operation(c) === "create_five_s_finding" &&
    "action_required" in payload(c) &&
    /^(yes|no|no action required|action required)$/.test(s) &&
    s !== "no"
  )
    return true;
  if (
    isWithdrawn(s) ||
    /^(?:actually|instead|rather|can you|could you|would you|please|don't|do not|never|what if|how|should|if|when|suppose|did|is)\b/i.test(
      s,
    )
  )
    return false;
  const classification = classify(c, msg);
  if (
    classification?.length &&
    requestStart.test(s) &&
    !!requestNameSlots(operation(c), msg).target?.length
  )
    return false;
  return contents(c).some((v) => {
    const n = normalizeContent(v);
    return (
      n === s ||
      (!!n &&
        !requestStart.test(s) &&
        s.includes(n) &&
        n.length / s.length >= 0.6)
    );
  });
}
function answerNo(c: Context, text: string): boolean {
  const bareNo = normalizeContent(text) === "no";
  if (bareNo) {
    const body = payload(c);
    return (
      ("answer" in body && normalizeContent(body.answer ?? "") === "no") ||
      ("action_required" in body && body.action_required === false)
    );
  }
  if (!/^my answers:\s*/i.test(text)) return false;
  const values = cardAnswerValues(text);
  return (
    values.length === 1 &&
    normalizeContent(values[0]!) === "no" &&
    /\b(?:what answer|yes or no|yes\/no|is an action required)\b/i.test(text) &&
    answerNo(c, values[0]!)
  );
}

function intent(c: Context & { userTexts: readonly string[] }, op: Operation) {
  for (let index = c.userTexts.length - 1; index >= 0; index--) {
    const t = c.userTexts[index]!;
    if (
      isWithdrawn(t.split(/leanai-e2e-5s-audit-/i)[0]!, {
        allowBareNo: answerNo(c, t),
      })
    )
      return { accepted: false, index, withdrawn: true as const };
    if (answerNo(c, t) && index > 0) continue;
    if (/^my answers:\s*/i.test(t) || followUp(c, t, index)) continue;
    const found = classify(c, t);
    if (found === null) return { accepted: false, index };
    if (found.length > 1) {
      const answers = userAnswerTexts(
        c.userTexts
          .slice(index + 1)
          .filter((t) => t.startsWith("My answers: ")),
      );
      return {
        accepted: answers.some(
          (t) => key(t) === op || key(t) === key(labels[op]),
        )
          ? true
          : ("ambiguous" as const),
        index,
      };
    }
    if (found.length === 1) return { accepted: found[0] === op, index };
    if (requestStart.test(normal(t))) return { accepted: false, index };
  }
  return { accepted: false, index: 0 };
}
async function auditChoices(
  c: Context,
  units: string[],
): Promise<AuditChoice[]> {
  const all = await auditRows(c, units);
  if (!all.length) return [];
  const versions = await rows(c, "five_s_standard_versions", {
    id: [...new Set(all.map((a) => a.standard_version_id))],
  });
  const standards = await rows(c, "five_s_standards", {
    id: [...new Set(versions.map((v) => v.standard_id))],
  });
  const areas = await rows(c, "organisation_units", {
    id: [...new Set(all.map((a) => a.unit_id))],
  });
  const choices = all.map((a) => {
    const version = one(versions.filter((v) => v.id === a.standard_version_id)),
      standard = one(standards.filter((s) => s.id === version.standard_id)),
      unit = one(areas.filter((u) => u.id === a.unit_id));
    const date = a.started_at ? new Date(a.started_at) : new Date(a.created_at);
    const formatted = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(date);
    const label =
      standard.display_name + " · " + unit.name + " · started " + formatted;
    const aliases = [
      label,
      shortLabel(label),
      standard.display_name,
      unit.name,
      ...(unit.code ? [unit.code] : []),
      date.toISOString().slice(0, 10),
      new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Europe/London",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(date),
      formatted,
      formatted.replace(/:\d{2}$/, ""),
      label.replace(/:\d{2}$/, ""),
      standard.display_name + " · " + unit.name,
    ];
    return { audit: a, version, standard, unit, label, aliases };
  });
  if (
    choices.some(
      (a) =>
        choices.filter(
          (b) => key(shortLabel(a.label)) === key(shortLabel(b.label)),
        ).length > 1,
    )
  ) {
    const directory = await people(c);
    for (const a of choices) {
      const auditor = directory.find(
        (p) => p.membership_id === a.audit.auditor_membership_id,
      );
      if (!auditor) continue;
      const person = personLabel(auditor);
      a.aliases.push(person, a.label + " · " + person);
      // Retain the unique distinguishing detail within the 160-char label.
      a.label = shortLabel(
        a.label.slice(0, Math.max(0, 157 - person.length)) + " · " + person,
      );
      a.aliases.push(a.label);
    }
  }
  return choices;
}
const auditOptions = (a: AuditChoice[], all: AuditChoice[]) =>
  choose(a, (x) => x.label).filter(
    (option) =>
      !!resolveStrictName(
        option.value,
        null,
        catalogue(
          all,
          (x) => x.label,
          (x) => x.aliases,
        ),
      ),
  );
const numerical = (q: Question) =>
  ["score", "number", "percentage"].includes(q.question_type);
function validDate(v: string | null) {
  return (
    !!v &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
    new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v
  );
}
// Verify unambiguous human-readable dates against the proposed calendar date.
function suppliedDate(value: string, texts: string[]) {
  const date = new Date(value + "T00:00:00Z");
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();
  const variants = [value];
  for (const month of ["long", "short"] as const) {
    const name = new Intl.DateTimeFormat("en-GB", {
      month,
      timeZone: "UTC",
    }).format(date);
    const suffix =
      day >= 11 && day <= 13
        ? "th"
        : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[
            day % 10
          ] ?? "th");
    variants.push(
      `${day} ${name} ${year}`,
      `${day}${suffix} ${name} ${year}`,
      `${name} ${day}, ${year}`,
      `${name} ${day} ${year}`,
    );
  }
  return texts.some((text) => variants.some((v) => contains(text, v)));
}
function yesNoValue(v: string): "yes" | "no" | null {
  const n = normalizeContent(v);
  if (["yes", "yeah", "yep", "true"].includes(n)) return "yes";
  if (["no", "nope", "false"].includes(n)) return "no";
  return null;
}
function groundedYesNo(
  texts: string[],
  answer: "yes" | "no",
  selectors: string[],
) {
  // Remove question/audit labels so "yes/no question" cannot supply an answer.
  return texts.some((text, index) => {
    let value = normal(text);
    for (const label of selectors
      .filter(Boolean)
      .sort((a, b) => b.length - a.length))
      value = value.replace(
        new RegExp(escape(normal(label)), "gu"),
        "[selector]",
      );
    if (index > 0 && yesNoValue(value) === answer) return true;
    const matches = [
      ...value.matchAll(
        /(?:\b(?:to|with|as|answer|is)\s+|:\s*)(yes|no|yeah|yep|nope|true|false)\b/gi,
      ),
    ];
    return matches.length === 1 && yesNoValue(matches[0]![1]!) === answer;
  });
}
function londonNoon(v: string) {
  const noon = Date.parse(v + "T12:00:00Z");
  const h = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date(noon)),
  );
  return new Date(noon - (h - 12) * 3600000).toISOString();
}
const answerValues = (a: Answer | undefined) => ({
  target_is_not_applicable: a?.is_not_applicable ?? false,
  target_text_value: a?.text_value ?? null,
  target_number_value: a?.number_value ?? null,
  target_date_value: a?.date_value ?? null,
  target_json_value: a?.json_value ?? null,
});
function answerDisplay(a: ReturnType<typeof answerValues>) {
  return a.target_is_not_applicable
    ? "N/A"
    : (a.target_text_value ??
        (a.target_number_value == null
          ? "Not answered"
          : String(a.target_number_value)));
}
export async function prepareWorkspaceFiveSAudit(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unitIds } = await scope(c),
      op = operation(c),
      d = payload(c);
    const existing = await auditChoices(c, unitIds);
    if (
      op === "upsert_five_s_audit_answer" &&
      requestingParts(c, c.userTexts.at(-1) ?? "").some((t) =>
        /^(?:please\s+)?(?:clear|delete|erase|remove|unset)\b.*\b(?:answer|question|score)\b/i.test(
          t,
        ),
      )
    )
      return fail(
        "A saved 5S answer cannot be cleared through chat. Open the audit page.",
      );
    const i = intent(c, op);
    if ("withdrawn" in i && i.withdrawn)
      return fail("OK, I won't make that change.");
    if (i.accepted === "ambiguous")
      return question(
        "five_s_audit_action",
        "Which single 5S audit operation should be prepared first?",
        opOptions,
      );
    requireValid(
      i.accepted,
      "Ask explicitly which 5S audit operation you want.",
    );
    const current = c.userTexts
        .slice(i.index)
        .map((t) => t.split(/leanai-e2e-5s-audit-/i)[0]!),
      texts = userAnswerTexts(current);
    const content =
      "observation" in d ? d.observation : "title" in d ? d.title : null;
    const requestedNames = requestNameSlots(op, current[0] ?? "", content);
    const reservedTargetNames =
      op === "complete_five_s_audit"
        ? (await rows(c, "organisation_units", { id: unitIds })).flatMap(
            (unit) => [unit.name, ...(unit.code ? [unit.code] : [])],
          )
        : [];
    const select = <T>(
      field: NameSlot,
      value: string | null,
      all: T[],
      label: (r: T) => string,
      aliases?: (r: T) => readonly string[],
    ) =>
      resolveSlot(
        current,
        op,
        content,
        field,
        value,
        all,
        label,
        aliases,
        field === "target" ? reservedTargetNames : [],
      );
    const supplied = (v: string | null | undefined) =>
      !!v && texts.some((t) => contains(t, v));
    const optional = (
      v: string | null | undefined,
      field: WorkspaceQuestion["field_key"],
    ) => {
      if (
        v &&
        key(v) !== "leave blank" &&
        !supplied(v) &&
        key(texts.at(-1) ?? "") !== "leave blank"
      )
        return question(field, "Supply your own words or choose Leave blank.", [
          { label: "Leave blank", value: "Leave blank" },
        ]);
      return null;
    };
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [];
    const add = (label: string, value: string) =>
      changes.push({ label, value: visible(value) });
    let snapshot: Snapshot,
      values: Values = {},
      note: string | undefined;
    const ask = (field: WorkspaceQuestion["field_key"], prompt: string) =>
      question(field, prompt);
    if (op === "start_five_s_audit" && "standard" in d) {
      const allAreas = await rows(c, "organisation_units", { id: unitIds });
      const areas = allAreas.filter((u) => u.status === "active");
      const standards = await rows(c, "five_s_standards");
      const mappings = await rows(c, "five_s_standard_applicable_units");
      const visibleStandards = standards.filter((s) =>
        standardVisibleAtSite(
          s.visibility_scope,
          mappings.filter((x) => x.standard_id === s.id).map((x) => x.unit_id),
          unitIds,
        ),
      );
      const standard = select(
        "standard",
        d.standard,
        standards,
        (s) => s.display_name,
      );
      if (
        standard.length !== 1 ||
        !visibleStandards.some((s) => s.id === standard[0]!.id)
      )
        return question(
          "five_s_audit_standard",
          "Which 5S standard?",
          choose(visibleStandards, (s) => s.display_name),
        );
      const std = standard[0]!;
      const applicable = standardExecutionIds(
        std.visibility_scope,
        new Set(
          mappings
            .filter((x) => x.standard_id === std.id)
            .map((x) => x.unit_id),
        ),
        areas.map((a) => a.id),
      );
      const choices = areas.filter((a) => applicable.has(a.id));
      const selected = select(
        "area",
        d.area,
        allAreas,
        (a) => a.name,
        (a) => (a.code ? [a.code] : []),
      );
      if (
        selected.length !== 1 ||
        !choices.some((a) => a.id === selected[0]!.id)
      )
        return question(
          "five_s_audit_area",
          "Which active applicable area?",
          choose(choices, (a) => a.name),
        );
      const area = selected[0]!;
      let occurrenceId: string | null = null;
      const scheduling = requestingParts(c, current[0] ?? "").join(" ");
      if (/\bschedul(?:ed|e)\b/i.test(scheduling) || d.schedule) {
        requireValid(
          /\bschedul(?:ed|e)\b/i.test(scheduling),
          "Ask explicitly to start a scheduled audit.",
        );
        const defs = await rows(c, "schedule_definitions", {
          activity_resource_id: std.id,
        });
        const occurrences = (
          await rows(c, "schedule_occurrences", { unit_id: area.id })
        ).filter(
          (o) =>
            o.lifecycle_status === "open" &&
            o.site_unit_id &&
            unitIds.includes(o.site_unit_id) &&
            defs.some((def) => def.id === o.schedule_definition_id) &&
            !existing.some((a) => a.audit.schedule_occurrence_id === o.id),
        );
        const label = (o: Occurrence) =>
          defs.find((x) => x.id === o.schedule_definition_id)!.title +
          " · " +
          o.planned_local_date;
        const found = select(
          "schedule",
          d.schedule,
          occurrences,
          label,
          (o) => [
            o.planned_local_date,
            defs.find((x) => x.id === o.schedule_definition_id)!.title,
          ],
        );
        if (found.length !== 1)
          return question(
            "five_s_audit_schedule",
            "Which open scheduled occurrence?",
            choose(occurrences, label),
          );
        occurrenceId = found[0]!.id;
      }
      snapshot = await snapshotStart(c, unitIds, std.id, area.id, occurrenceId);
      await permitted(c, snapshot, op);
      gate(c, snapshot, op);
      if (
        snapshot.existingAudits.some(
          (a) => a.status === "in_progress" && a.unit_id === snapshot.unit.id,
        ) &&
        !texts.slice(1).some((t) => key(t) === "start a separate audit")
      )
        return question(
          "five_s_audit_action",
          "An in-progress audit already exists. Start a separate audit?",
          [
            {
              label: "Start a separate audit",
              value: "Start a separate audit",
            },
          ],
        );
      values = {
        target_standard_id: std.id,
        target_unit_id: area.id,
        target_schedule_occurrence_id: occurrenceId,
      };
      add("Standard", std.display_name);
      add("Published version", String(snapshot.version.version_number));
      add("Area", area.name);
      add("Site", site.name);
      add("Auditor", "Me");
      add(
        "Scheduled occurrence",
        snapshot.occurrence
          ? snapshot.definition!.title +
              " · " +
              snapshot.occurrence.planned_local_date
          : "Not scheduled",
      );
      add("Result", "In progress");
      if (
        !(await currentMemberHasScopedPermission(
          "submissions.read",
          null,
          c.membershipId,
        ))
      )
        note =
          "LeanAI will not be able to read or save this audit's answers later. Open the audit page.";
    } else if ("target" in d) {
      const found = select(
        "target",
        d.target,
        existing,
        (a) => a.label,
        (a) => a.aliases,
      );
      if (found.length !== 1) {
        const opts = auditOptions(
          existing.filter((a) => a.audit.status === "in_progress"),
          existing,
        );
        return opts.length
          ? question("five_s_audit_target", "Which 5S audit?", opts)
          : fail("No unique readable audit is available. Open the 5S page.");
      }
      const a = found[0]!;
      snapshot = await snapshotAudit(c, unitIds, a.audit.id, op);
      await permitted(c, snapshot, op);
      gate(c, snapshot, op);
      add("Audit", a.label);
      const selectQuestion = (v: string | null) =>
        select("question", v, snapshot.questions, (q) => q.prompt);
      const selectSection = (v: string | null) =>
        select("section", v, snapshot.sections, (s) => s.title);
      const questionChoices = () => choose(snapshot.questions, (q) => q.prompt);
      if (op === "upsert_five_s_audit_answer" && "not_applicable" in d) {
        const qs = selectQuestion(d.question);
        if (qs.length !== 1)
          return question(
            "five_s_audit_question",
            "Which question?",
            questionChoices(),
          );
        const q = qs[0]!;
        const section = one(
          snapshot.sections.filter((s) => s.id === q.section_id),
        );
        const scale = resolveFiveSScoringScale(snapshot.version.scoring_scale);
        requireValid(
          numerical(q) ||
            ["yes_no", "short_text", "long_text"].includes(q.question_type),
          "This question type must be answered on the audit page.",
        );
        const na = d.not_applicable === true;
        const old = snapshot.answers.find((x) => x.question_id === q.id);
        const next: Values = {
          target_is_not_applicable: na,
          target_text_value: null,
          target_number_value: null,
          target_date_value: null,
          target_json_value: null,
        };
        if (na) {
          if (
            (d.answer && !["n/a", "not applicable"].includes(key(d.answer))) ||
            texts.some((t) =>
              /\b(?:not|no|never)\s+n\/a\b|\b(?:not|no|never)\s+not applicable\b/i.test(
                t,
              ),
            )
          )
            return ask(
              "five_s_audit_answer",
              "Choose one answer or confirm N/A.",
            );
          requireValid(
            q.allows_not_applicable,
            "This question does not allow N/A.",
          );
          if (!texts.some((t) => /\b(?:n\/a|not applicable)\b/i.test(t)))
            return ask(
              "five_s_audit_answer",
              "Confirm N/A or provide an answer.",
            );
        } else if (!d.answer)
          return ask("five_s_audit_answer", "What answer should be saved?");
        else if (q.question_type === "yes_no") {
          const ans = yesNoValue(d.answer);
          if (
            !ans ||
            !groundedYesNo(texts, ans, [
              q.prompt,
              section.title,
              d.target ?? "",
              ...a.aliases,
            ])
          )
            return ask("five_s_audit_answer", "Choose Yes or No.");
          next.target_text_value = ans;
        } else if (numerical(q)) {
          if (
            !texts.some(
              (t, index) =>
                (index > 0 &&
                  normalizeContent(t) === normalizeContent(d.answer!)) ||
                new RegExp(
                  "(?:\\b(?:to|with|as|is|score)\\s+|:\\s*)" +
                    escape(normal(d.answer!)) +
                    "(?=$|[^\\d.]|\\.\\s*$)",
                  "i",
                ).test(normal(trimRequestPoliteness(t))),
            )
          )
            return ask(
              "five_s_audit_answer",
              "What numeric answer should be saved?",
            );
          requireValid(
            /^-?\d+(?:\.\d{1,2})?$/.test(d.answer) &&
              scoreIsOnFiveSScale(Number(d.answer), scale),
            "That answer is outside the published scoring scale.",
          );
          next.target_number_value = Number(d.answer);
        } else {
          const answer = d.answer;
          const isSelector = [q.prompt, section.title, ...a.aliases].some(
            (label) => key(label) === key(answer),
          );
          if (
            !supplied(answer) ||
            (isSelector &&
              !texts.some(
                (t, index) =>
                  (index > 0 && key(t) === key(answer)) ||
                  key(
                    t
                      .split(/:|\s+(?:with|as)\b/i)
                      .slice(1)
                      .join(" "),
                  ).includes(key(answer)),
              ))
          )
            return ask("five_s_audit_answer", "What answer should be saved?");
          next.target_text_value = trim(answer);
        }
        requireValid(
          !old || !same(answerValues(old), next),
          "This answer is unchanged.",
        );
        values = {
          target_audit_id: a.audit.id,
          target_question_id: q.id,
          ...next,
        };
        add("Category", section.title);
        add("Question", q.prompt);
        changes.push({
          label: "Answer",
          value: "Changed",
          before: visible(answerDisplay(answerValues(old))),
          after: visible(
            answerDisplay(next as ReturnType<typeof answerValues>),
          ),
        });
      } else if (op === "create_five_s_finding" && "observation" in d) {
        if (!d.observation || !supplied(d.observation))
          return ask("five_s_finding_observation", "What was observed?");
        const qs = selectQuestion(d.question),
          ss = selectSection(d.section);
        if ((d.question || requestedNames.question?.length) && qs.length !== 1)
          return question(
            "five_s_audit_question",
            "Which question?",
            questionChoices(),
          );
        if ((d.section || requestedNames.section?.length) && ss.length !== 1)
          return question(
            "five_s_audit_question",
            "Which category?",
            choose(snapshot.sections, (s) => s.title),
          );
        const q = qs[0],
          section =
            ss[0] ?? snapshot.sections.find((s) => s.id === q?.section_id);
        requireValid(
          !q || q.section_id === section?.id,
          "The question does not belong to the selected category.",
        );
        for (const v of [d.severity, d.priority]) {
          const issue = optional(v, "five_s_finding_observation");
          if (issue) return issue;
        }
        const explicitFlags = texts.flatMap((t, index) => {
          const user = normal(t);
          // Content of the observation is not an instruction to create an action.
          const req = user.replace(normal(d.observation!), " [observation] ");
          if (index > 0 && /^(yes|no)[.!]?$/.test(req))
            return [req.startsWith("yes")];
          if (
            /\b(?:no action(?: required)?|action (?:is )?not required|does not require (?:an )?action|doesn't require (?:an )?action)\b/i.test(
              req,
            )
          )
            return [false];
          if (
            /\b(?:action (?:is )?required|requires? (?:an )?action|needs? (?:an )?action)\b/i.test(
              req,
            )
          )
            return [true];
          return [];
        });
        const explicit = explicitFlags.at(-1);
        if (
          (d.action_required !== null && d.action_required !== explicit) ||
          (d.action_required === null && explicit !== undefined)
        )
          return question(
            "five_s_finding_observation",
            "Is an action required?",
            [
              { label: "Yes", value: "Yes" },
              { label: "No", value: "No" },
            ],
          );
        const required = d.action_required ?? true;
        const observation = d.observation.trim();
        requireValid(
          !snapshot.findings.some(
            (f) =>
              f.observation === observation &&
              f.section_id === (section?.id ?? null) &&
              f.question_id === (q?.id ?? null),
          ),
          "An identical finding already exists. Open the audit page.",
        );
        values = {
          target_audit_id: a.audit.id,
          target_observation: observation,
          target_section_id: section?.id ?? null,
          target_question_id: q?.id ?? null,
          target_severity:
            d.severity &&
            key(d.severity) !== "leave blank" &&
            supplied(d.severity)
              ? trim(d.severity)
              : null,
          target_priority:
            d.priority &&
            key(d.priority) !== "leave blank" &&
            supplied(d.priority)
              ? trim(d.priority)
              : null,
          target_action_required: required,
        };
        add("Observation", observation);
        add("Category", section?.title ?? "Whole audit");
        add("Question", q?.prompt ?? "None");
        add("Severity", String(values.target_severity ?? "None"));
        add("Priority", String(values.target_priority ?? "None"));
        add("Action required", required ? "Yes" : "No");
      } else if (op === "create_five_s_action" && "assignee" in d) {
        if (!d.title || !supplied(d.title))
          return ask("five_s_action_title", "What is the action title?");
        const issue = optional(d.description, "five_s_action_title");
        if (issue) return issue;
        const eligible = await assignable(c);
        const selected = select(
          "assignee",
          d.assignee,
          eligible,
          personLabel,
          (p) => (p.membership_id === c.membershipId ? ["me"] : []),
        );
        if (selected.length !== 1)
          return question(
            "five_s_action_assignee",
            "Who should own the action?",
            choose(eligible, personLabel),
          );
        const person = selected[0]!;
        await permitted(c, snapshot, op, person.membership_id);
        if (!validDate(d.due_date) || !suppliedDate(d.due_date!, texts))
          return ask("five_s_action_due_date", "What due date (YYYY-MM-DD)?");
        const date = londonNoon(d.due_date!);
        if (d.priority && !supplied(d.priority))
          return ask(
            "five_s_action_title",
            "What priority should this action use?",
          );
        const genericLink = current
          .flatMap(cardNameReplies)
          .filter((item) => item.field === "link")
          .map((item) => item.value);
        if (
          genericLink.some(
            (value) =>
              resolveStrictName(
                value,
                null,
                catalogue(snapshot.questions, (q) => q.prompt),
              ) &&
              resolveStrictName(
                value,
                null,
                catalogue(snapshot.findings, (f) => f.observation),
              ),
          )
        )
          return fail(
            "This name identifies both a question and a finding. Choose the link on the audit page.",
          );
        const findings = select(
          "finding",
          d.finding,
          snapshot.findings,
          (f) => f.observation,
        );
        if (
          (d.finding || requestedNames.finding?.length) &&
          findings.length !== 1
        )
          return question(
            "five_s_action_link",
            "Which finding?",
            choose(snapshot.findings, (f) => f.observation),
          );
        const finding = findings[0],
          qs = selectQuestion(d.question),
          ss = selectSection(d.section);
        if ((d.question || requestedNames.question?.length) && qs.length !== 1)
          return question(
            "five_s_audit_question",
            "Which question?",
            questionChoices(),
          );
        if ((d.section || requestedNames.section?.length) && ss.length !== 1)
          return question(
            "five_s_action_link",
            "Which category?",
            choose(snapshot.sections, (s) => s.title),
          );
        const q =
          qs[0] ??
          snapshot.questions.find((q) => q.id === finding?.question_id);
        const section =
          ss[0] ??
          snapshot.sections.find(
            (s) => s.id === (finding?.section_id ?? q?.section_id),
          );
        requireValid(
          !finding ||
            ((!finding.question_id || q?.id === finding.question_id) &&
              (!finding.section_id || section?.id === finding.section_id) &&
              (!d.question || q?.id === finding.question_id) &&
              (!d.section || section?.id === finding.section_id)),
          "The finding does not match the selected question or category.",
        );
        requireValid(
          !q || q.section_id === section?.id,
          "The question does not match the selected category.",
        );
        if (!q && !finding)
          return question(
            "five_s_action_link",
            "Link this action to a question or finding.",
            [
              ...questionChoices(),
              ...choose(snapshot.findings, (f) => f.observation),
            ]
              .filter(
                (option, _index, all) =>
                  all.filter(
                    (other) =>
                      normalizeStrictName(other.label) ===
                      normalizeStrictName(option.label),
                  ).length === 1,
              )
              .slice(0, 6),
          );
        values = {
          target_title: d.title.trim(),
          target_audit_id: a.audit.id,
          target_assignee_membership_id: person.membership_id,
          target_due_at: date,
          target_idempotency_key: randomUUID(),
          target_section_id: section?.id ?? null,
          target_question_id: q?.id ?? null,
          target_finding_id: finding?.id ?? null,
          target_description:
            d.description &&
            key(d.description) !== "leave blank" &&
            supplied(d.description)
              ? trim(d.description)
              : null,
          target_priority: d.priority ?? "normal",
        };
        add("Title", d.title);
        add("Description", String(values.target_description ?? "None"));
        add("Assignee", personLabel(person));
        add("Due date", d.due_date!);
        add("Priority", String(values.target_priority));
        add("Category", section?.title ?? "None");
        add("Question", q?.prompt ?? "None");
        add("Finding", finding?.observation ?? "None");
        if (Date.parse(date) < Date.now())
          note = "The due date is in the past.";
      } else if (op === "complete_five_s_audit") {
        const scale = resolveFiveSScoringScale(snapshot.version.scoring_scale);
        requireValid(
          snapshot.answers.every(
            (x) =>
              x.is_not_applicable ||
              !numerical(
                one(snapshot.questions.filter((q) => q.id === x.question_id)),
              ) ||
              x.number_value === null ||
              scoreIsOnFiveSScale(x.number_value, scale),
          ),
          "A saved answer is outside the published scoring scale.",
        );
        const unanswered = snapshot.questions.filter(
          (q) =>
            !hasUsableFiveSAuditAnswer(
              q,
              snapshot.answers.find((a) => a.question_id === q.id),
            ),
        );
        values = { target_audit_id: a.audit.id };
        add("Status", "In progress → Completed");
        add(
          "Answered",
          String(snapshot.questions.length - unanswered.length) +
            " / " +
            snapshot.questions.length,
        );
        add(
          "Unanswered",
          unanswered
            .map((q) => q.prompt + (q.is_required ? " (required)" : ""))
            .join("; ") || "None",
        );
        add("Target", String(snapshot.version.target_threshold_percent) + "%");
        note =
          "This will complete the 5S audit and save its final score. The completed audit's answers, findings, actions and evidence can no longer be changed.";
        if (snapshot.occurrence)
          note += " This will also complete the linked scheduled occurrence.";
      } else return fail(unverifiable);
    } else return fail(unverifiable);
    const plan: FiveSAuditPlan = {
      operation: op,
      siteId: site.id,
      auditId: snapshot.audit?.id ?? null,
      standardId: snapshot.standard.id,
      unitId: snapshot.unit.id,
      preparedAt: Date.now(),
      values,
      snapshot,
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan), "utf8") <= 36000,
      "This audit is too large to approve safely in chat. Open the audit page.",
    );
    return {
      ok: true as const,
      fiveSAuditPlan: structuredClone(plan),
      preview: {
        title: labels[op] + " for " + visible(site.name),
        target: "5S",
        changes,
        ...(note ? { note } : {}),
      },
    };
  } catch (e) {
    return exception(e);
  }
}

const fiveSAuditPending = new Set<string>();
const fiveSAuditAttempts = new Map<string, number>();
const fiveSAuditInvalidResults = new Set<string>();
const applyStale =
  "This audit or its related records changed since the proposal was prepared. Request a new proposal before approving.";
const applyUncertain =
  "The audit change could not be verified safely. Check the 5S audit before trying again.";

function applyFresh(value: string | null, p: FiveSAuditPlan) {
  return value !== null && Date.parse(value) >= p.preparedAt;
}
function applySameDate(a: string | null, b: string | null) {
  return a !== null && b !== null ? Date.parse(a) === Date.parse(b) : a === b;
}
function applyAnswerValues(answer: Answer) {
  return {
    target_is_not_applicable: answer.is_not_applicable,
    target_text_value: answer.text_value,
    target_number_value: answer.number_value,
    target_date_value: answer.date_value,
    target_json_value: answer.json_value,
  };
}
function applyFinalAnswer(p: FiveSAuditPlan) {
  return {
    target_is_not_applicable: p.values.target_is_not_applicable,
    target_text_value: p.values.target_text_value,
    target_number_value: p.values.target_number_value,
    target_date_value: p.values.target_date_value,
    target_json_value: p.values.target_json_value,
  };
}
function applyFindingMatches(f: Finding, p: FiveSAuditPlan) {
  return (
    f.audit_id === p.auditId &&
    f.observation === p.values.target_observation &&
    f.section_id === p.values.target_section_id &&
    f.question_id === p.values.target_question_id &&
    f.severity === p.values.target_severity &&
    f.priority === p.values.target_priority &&
    f.action_required === p.values.target_action_required
  );
}
function applyContextMatches(x: ActionContext, p: FiveSAuditPlan) {
  return (
    x.audit_id === p.auditId &&
    x.section_id === p.values.target_section_id &&
    x.question_id === p.values.target_question_id &&
    x.finding_id === p.values.target_finding_id
  );
}

async function applyStartSnapshot(
  c: FiveSAuditContext,
  unitIds: string[],
  p: FiveSAuditPlan,
): Promise<Snapshot> {
  const standard = one(await rows(c, "five_s_standards", { id: p.standardId }));
  const version = one(
    await rows(c, "five_s_standard_versions", { id: p.snapshot.version.id }),
  );
  requireValid(version.standard_id === standard.id, applyStale);
  const unit = one(await rows(c, "organisation_units", { id: p.unitId }));
  const existingAudits = (await auditRows(c, unitIds)).filter(
    (a) => a.unit_id === unit.id && a.standard_version_id === version.id,
  );
  return {
    ...p.snapshot,
    standard,
    version,
    unit,
    existingAudits,
    ...(await occurrenceFor(
      c,
      p.values.target_schedule_occurrence_id as string | null,
      standard.id,
      unit.id,
      unitIds,
    )),
  };
}
async function applyReread(
  c: FiveSAuditContext,
  p: FiveSAuditPlan,
  recovering = false,
) {
  const { site, unitIds } = await scope(c);
  requireValid(
    site.id === p.siteId &&
      c.proposal.type === "five_s." + p.operation &&
      unitIds.includes(p.unitId),
    applyStale,
  );
  const s =
    p.operation === "start_five_s_audit"
      ? recovering
        ? await applyStartSnapshot(c, unitIds, p)
        : await snapshotStart(
            c,
            unitIds,
            p.standardId,
            p.unitId,
            p.values.target_schedule_occurrence_id as string | null,
          )
      : await snapshotAudit(c, unitIds, p.auditId!, p.operation);
  requireValid(
    s.standard.id === p.standardId &&
      s.unit.id === p.unitId &&
      (!s.audit ||
        (s.audit.id === p.auditId &&
          s.audit.site_unit_id === p.snapshot.audit?.site_unit_id &&
          s.audit.standard_version_id ===
            p.snapshot.audit?.standard_version_id &&
          s.audit.submission_id === p.snapshot.audit?.submission_id &&
          s.audit.auditor_membership_id ===
            p.snapshot.audit?.auditor_membership_id &&
          s.audit.schedule_occurrence_id ===
            p.snapshot.audit?.schedule_occurrence_id)),
    applyStale,
  );
  await permitted(
    c,
    s,
    p.operation,
    p.values.target_assignee_membership_id as string | null | undefined,
  );
  return { s, unitIds };
}

async function applyRecover(
  c: FiveSAuditContext,
  p: FiveSAuditPlan,
  s: Snapshot,
): Promise<string | null> {
  const v = p.values;
  switch (p.operation) {
    case "start_five_s_audit": {
      const matches = s.existingAudits.filter(
        (a) =>
          !p.snapshot.existingAudits.some((old) => old.id === a.id) &&
          a.organisation_id === c.organisationId &&
          a.standard_version_id === p.snapshot.version.id &&
          a.unit_id === p.unitId &&
          a.site_unit_id === p.siteId &&
          a.schedule_occurrence_id === v.target_schedule_occurrence_id &&
          a.created_by_membership_id === c.membershipId &&
          a.auditor_membership_id === c.membershipId &&
          applyFresh(a.started_at, p),
      );
      return matches.length === 1 ? matches[0]!.id : null;
    }
    case "upsert_five_s_audit_answer": {
      const old = p.snapshot.answers.find(
        (a) => a.question_id === v.target_question_id,
      );
      const matches = s.answers.filter(
        (a) =>
          a.question_id === v.target_question_id &&
          a.submission_id === s.audit?.submission_id &&
          a.organisation_id === c.organisationId,
      );
      if (matches.length !== 1) return null;
      const a = matches[0]!;
      if (!same(applyAnswerValues(a), applyFinalAnswer(p))) return null;
      if (old) {
        if (
          same(applyAnswerValues(old), applyFinalAnswer(p)) ||
          a.id !== old.id ||
          a.updated_at === old.updated_at ||
          !applyFresh(a.updated_at, p)
        )
          return null;
      } else if (!applyFresh(a.created_at, p)) return null;
      return a.id;
    }
    case "create_five_s_finding": {
      const matches = s.findings.filter(
        (f) =>
          !p.snapshot.findings.some((old) => old.id === f.id) &&
          f.organisation_id === c.organisationId &&
          f.created_by_membership_id === c.membershipId &&
          applyFresh(f.created_at, p) &&
          applyFindingMatches(f, p),
      );
      return matches.length === 1 ? matches[0]!.id : null;
    }
    case "create_five_s_action": {
      const namespace =
        "five_s:" + c.membershipId + ":" + v.target_idempotency_key;
      const actions = await rows(c, "actions", { idempotency_key: namespace });
      const matches = actions.filter(
        (a) =>
          a.organisation_id === c.organisationId &&
          a.idempotency_key === namespace &&
          a.created_by_membership_id === c.membershipId &&
          a.source_resource_id === p.auditId &&
          a.unit_id === p.unitId &&
          a.site_unit_id === p.siteId &&
          a.title === v.target_title &&
          a.description === v.target_description &&
          a.priority === v.target_priority &&
          applySameDate(a.due_at, v.target_due_at as string) &&
          applyFresh(a.created_at, p),
      );
      if (matches.length !== 1) return null;
      const id = matches[0]!.id;
      const linked = s.contexts.filter(
        (x) =>
          x.action_id === id &&
          !p.snapshot.contexts.some((old) => old.id === x.id),
      );
      if (
        linked.length !== 1 ||
        !applyContextMatches(linked[0]!, p) ||
        linked[0]!.created_by_membership_id !== c.membershipId ||
        !applyFresh(linked[0]!.created_at, p)
      )
        return null;
      const assigned = await rows(c, "action_assignees", { action_id: id });
      return assigned.length === 1 &&
        assigned[0]!.membership_id === v.target_assignee_membership_id
        ? id
        : null;
    }
    case "complete_five_s_audit":
      return p.snapshot.audit?.status === "in_progress" &&
        s.audit?.status === "completed" &&
        applyFresh(s.audit.completed_at, p) &&
        s.audit.updated_at !== p.snapshot.audit.updated_at &&
        s.submission?.status === "completed" &&
        (!p.snapshot.audit.schedule_occurrence_id ||
          (s.occurrence?.id === p.snapshot.audit.schedule_occurrence_id &&
            s.occurrence.lifecycle_status === "completed" &&
            s.occurrence.completion_resource_id === s.audit.id))
        ? s.audit.id
        : null;
  }
}

async function applyValidateWrite(
  c: FiveSAuditContext,
  p: FiveSAuditPlan,
  s: Snapshot,
) {
  requireValid(same(s, p.snapshot), applyStale);
  gate(c, s, p.operation);
  if (p.operation === "upsert_five_s_audit_answer") {
    const old = s.answers.find(
      (a) => a.question_id === p.values.target_question_id,
    );
    requireValid(
      !old || !same(applyAnswerValues(old), applyFinalAnswer(p)),
      "The requested answer is already saved.",
    );
  }
  if (p.operation === "create_five_s_finding") {
    requireValid(
      !s.findings.some(
        (f) =>
          f.observation.trim() === p.values.target_observation &&
          f.section_id === p.values.target_section_id &&
          f.question_id === p.values.target_question_id,
      ),
      "An identical finding already exists. Open the audit to review it.",
    );
  }
}
function applyMapError(error: unknown) {
  const e = error as { code?: string; message?: string } | null;
  const m = e?.message ?? "";
  if (e?.code === "42501")
    return /trial|read.only/i.test(m)
      ? "This trial is read-only."
      : "You do not have permission to make this 5S audit change.";
  if (/schedule|occurrence/i.test(m))
    return "The linked schedule occurrence is unavailable. Check the audit or schedule.";
  if (/scale|score/i.test(m))
    return "The requested score is outside the audit's published scoring scale.";
  if (/publish|applicab|standard/i.test(m))
    return "The 5S standard or area is no longer published or applicable.";
  if (/completed|immutable|in.progress/i.test(m))
    return "This audit is no longer in progress.";
  if (["P0002", "23503"].includes(e?.code ?? ""))
    return "The 5S audit or related record could not be found.";
  if (["22023", "23502", "23505", "23514", "55000"].includes(e?.code ?? ""))
    return "The audit or requested values are no longer eligible. Open the audit and request a new proposal.";
  return applyUncertain;
}
function applyWrite(c: FiveSAuditContext, p: FiveSAuditPlan) {
  const v = p.values;
  switch (p.operation) {
    case "start_five_s_audit":
      return c.supabase.rpc(p.operation, {
        target_standard_id: p.standardId,
        target_unit_id: p.unitId,
        target_schedule_occurrence_id:
          v.target_schedule_occurrence_id as string,
      });
    case "upsert_five_s_audit_answer":
      return c.supabase.rpc(p.operation, {
        target_audit_id: p.auditId!,
        target_question_id: v.target_question_id as string,
        target_is_not_applicable: v.target_is_not_applicable as boolean,
        target_text_value: v.target_text_value as string,
        target_number_value: v.target_number_value as number,
        target_date_value: v.target_date_value as string,
        target_json_value: null,
      });
    case "create_five_s_finding":
      return c.supabase.rpc(p.operation, {
        target_audit_id: p.auditId!,
        target_observation: v.target_observation as string,
        target_section_id: v.target_section_id as string,
        target_question_id: v.target_question_id as string,
        target_severity: v.target_severity as string,
        target_priority: v.target_priority as string,
        target_action_required: v.target_action_required as boolean,
      });
    case "create_five_s_action":
      return c.supabase.rpc(p.operation, {
        target_audit_id: p.auditId!,
        target_title: v.target_title as string,
        target_assignee_membership_id:
          v.target_assignee_membership_id as string,
        target_due_at: v.target_due_at as string,
        target_idempotency_key: v.target_idempotency_key as string,
        target_section_id: v.target_section_id as string,
        target_question_id: v.target_question_id as string,
        target_finding_id: v.target_finding_id as string,
        target_description: v.target_description as string,
        target_priority: v.target_priority as string,
      });
    case "complete_five_s_audit":
      return c.supabase.rpc(p.operation, { target_audit_id: p.auditId! });
  }
}
export async function validateFiveSAuditReceipt(
  c: FiveSAuditContext,
  p: FiveSAuditPlan,
  receiptId?: string,
) {
  try {
    if (p.operation === "start_five_s_audit") {
      const { site, unitIds } = await scope(c);
      requireValid(
        receiptId &&
          site.id === p.siteId &&
          c.proposal.type === "five_s.start_five_s_audit" &&
          unitIds.includes(p.unitId),
        applyStale,
      );
      const audit = await snapshotAudit(c, unitIds, receiptId, p.operation);
      requireValid(
        audit.audit &&
          audit.audit.id === receiptId &&
          audit.audit.site_unit_id === p.siteId &&
          audit.standard.id === p.standardId &&
          audit.audit.standard_version_id === p.snapshot.version.id &&
          audit.audit.unit_id === p.unitId &&
          audit.audit.schedule_occurrence_id ===
            p.values.target_schedule_occurrence_id &&
          audit.audit.auditor_membership_id === c.membershipId &&
          audit.audit.created_by_membership_id === c.membershipId &&
          !p.snapshot.existingAudits.some((old) => old.id === receiptId) &&
          applyFresh(audit.audit.started_at, p),
        applyStale,
      );
      await permitted(c, audit, p.operation);
    } else {
      const { s } = await applyReread(c, p);
      requireValid(
        receiptId && (await applyRecover(c, p, s)) === receiptId,
        applyStale,
      );
    }
    return { ok: true as const };
  } catch (e) {
    return fail(e instanceof ScheduleRefusal ? e.message : applyUncertain);
  }
}
export async function applyWorkspaceFiveSAudit(
  c: FiveSAuditContext,
  p: FiveSAuditPlan,
) {
  const lock = JSON.stringify([
    c.organisationId,
    p.auditId ?? [p.standardId, p.unitId],
  ]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (fiveSAuditPending.has(lock))
    return fail("An audit change is already being saved.");
  fiveSAuditPending.add(lock);
  for (const [k, expiry] of fiveSAuditAttempts)
    if (expiry <= Date.now()) {
      fiveSAuditAttempts.delete(k);
      fiveSAuditInvalidResults.delete(k);
    }
  try {
    const { s, unitIds } = await applyReread(
      c,
      p,
      fiveSAuditAttempts.has(attemptKey),
    );
    const success = async (id: string, replay = false, current?: Snapshot) => {
      const auditId = p.auditId ?? id;
      let readable = false;
      let score = current?.audit?.overall_score_percent;
      try {
        const result = await snapshotAudit(c, unitIds, auditId, p.operation);
        readable = !!result.audit;
        score = result.audit?.overall_score_percent ?? score;
      } catch {
        /* fallback to portfolio */
      }
      return {
        ok: true as const,
        id,
        auditId,
        label: visible(
          [
            p.snapshot.standard.display_name,
            p.snapshot.unit.name,
            p.operation === "complete_five_s_audit" && score != null
              ? score + "%"
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        href: readable ? "/platform/5s/audits/" + auditId : "/platform/5s",
        ...(replay ? { alreadyCreated: true as const } : {}),
      };
    };
    if (fiveSAuditAttempts.has(attemptKey)) {
      if (fiveSAuditInvalidResults.has(attemptKey)) return fail(applyUncertain);
      const recovered = await applyRecover(c, p, s);
      return recovered ? success(recovered, true, s) : fail(applyUncertain);
    }
    await applyValidateWrite(c, p, s);
    fiveSAuditAttempts.set(
      attemptKey,
      Math.max(p.preparedAt + 31 * 60 * 1000, Date.now() + 31 * 60 * 1000),
    );
    let error: unknown;
    let result: string | boolean | null = null;
    try {
      const r = await applyWrite(c, p);
      error = r.error;
      if (!r.error) result = r.data;
    } catch (e) {
      error = e;
    }
    if (p.operation === "complete_five_s_audit" && result === true)
      return success(p.auditId!);
    if (
      result !== null &&
      (p.operation === "complete_five_s_audit" ||
        !z.string().uuid().safeParse(result).success)
    ) {
      fiveSAuditInvalidResults.add(attemptKey);
      return fail(applyUncertain);
    }
    // Confirm the returned resource, or recover an ambiguous write strictly by reading.
    try {
      const { s: current } = await applyReread(c, p, true);
      const recovered = await applyRecover(c, p, current);
      if (recovered) {
        if (p.operation === "complete_five_s_audit")
          return result === false
            ? fail(applyUncertain)
            : success(recovered, true, current);
        if (z.string().uuid().safeParse(result).success) {
          if (recovered === result) return success(recovered, false, current);
          fiveSAuditInvalidResults.add(attemptKey);
          return fail(applyUncertain);
        }
        return success(recovered, true, current);
      }
    } catch {
      return fail(applyUncertain);
    }
    return fail(applyMapError(error));
  } catch (e) {
    return fail(e instanceof ScheduleRefusal ? e.message : applyUncertain);
  } finally {
    fiveSAuditPending.delete(lock);
  }
}
