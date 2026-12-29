import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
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
  currentMemberHasScopedPermission as scoped,
  currentMemberHasOrganisationScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  WorkspaceLeanMaturityProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { LEH_OPERATIONAL_EXCELLENCE_STANDARD } from "@/modules/maturity/templates/leh-operational-excellence-standard";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  normalizeStrictName,
  normalizeLiteralName,
  resolveStrictName,
  resolveRequestName,
  trimRequestPoliteness,
  stripRequestLeadingCourtesy,
  requestPolitenessCandidates,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";

export type LeanMaturityContext = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceLeanMaturityProposal;
};
type Context = Omit<LeanMaturityContext, "proposal">;
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
import { normaliseUnitTypeToSemanticScope } from "@/modules/maturity/semantic-scope";
import { isRequiredQuestionAnswered } from "@/modules/maturity/assessment-readiness";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
type Assessment = Row<"maturity_assessments">;
type Answer = Row<"template_answers">;
type Operation =
  WorkspaceLeanMaturityProposal["type"] extends `maturity.${infer O}`
    ? O
    : never;
const operation = (c: LeanMaturityContext) =>
  c.proposal.type.slice(9) as Operation;
const root = "/platform/maturity/assessments";
const unverifiable =
  "I couldn't verify this assessment. Open the Maturity assessment page.";
const denied = "You don't have permission for this Maturity operation.";
const stale =
  "The assessment or related records changed. Request a new proposal.";
const hidden =
  "I can't read the submission. Open the assessment page to check your answers.";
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
function snapshotHash(s: unknown) {
  const stable = (x: unknown): unknown =>
    Array.isArray(x)
      ? x
          .map(stable)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, stable(v)]),
          )
        : x;
  return createHash("sha256")
    .update(JSON.stringify(stable(s)))
    .digest("hex");
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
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
          id: "maturity_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
const choose = <T>(all: T[], label: (r: T) => string) =>
  all
    .flatMap((r) => {
      const v = shortLabel(label(r));
      return v &&
        all.filter(
          (x) =>
            normalizeLiteralName(shortLabel(label(x))) ===
            normalizeLiteralName(v),
        ).length === 1
        ? [{ label: v, value: v }]
        : [];
    })
    .slice(0, 6);
const matches = <T>(all: T[], v: string, label: (r: T) => string) => {
  const literal = normalizeLiteralName(v);
  const exactMatches = all.filter((r) =>
    [label(r), shortLabel(label(r))].some(
      (x) => literal && normalizeLiteralName(x) === literal,
    ),
  );
  return exactMatches.length
    ? exactMatches
    : all.filter((r) =>
        [label(r), shortLabel(label(r))].some((x) => exact(x, v)),
      );
};
function one<T>(list: T[], message = unverifiable) {
  requireValid(list.length === 1, message);
  return list[0]!;
}
async function scope(c: Context, op?: Operation) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before working on a Maturity assessment in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. Maturity assessments cannot be changed.",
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
  if (!op) {
    requireValid(
      organisationHasModuleEntitlement(
        await loadCurrentOrganisationEntitlements(),
        "maturity",
      ),
      denied,
    );
  } else {
    const entitlement = await assertPlanModuleWrite("maturity");
    requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
    if (op === "create_maturity_action") {
      const e = await assertPlanModuleWrite("actions");
      requireValid(e.ok, e.ok ? "" : e.error);
    }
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
  // Keep PostgREST URLs bounded even for large sites or question banks.
  for (const [field, ids] of Object.entries(filters)) {
    if (typeof ids === "string" || ids.length <= 80) continue;
    const result: Row<T>[] = [];
    for (let i = 0; i < ids.length; i += 80)
      result.push(
        ...(await rows(c, table, {
          ...filters,
          [field]: ids.slice(i, i + 80),
        })),
      );
    return result;
  }
  const all: Row<T>[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = (c.supabase.from(table).select("*") as unknown as Query).eq(
      "organisation_id",
      c.organisationId,
    );
    for (const [k, v] of Object.entries(filters))
      query = typeof v === "string" ? query.eq(k, v) : query.in(k, v);
    const result = await query.order("id").range(offset, offset + 499);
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

const normal = (x: string) =>
  x
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[“"'.,!?()\s]+|[”"'.,!?()\s]+$/g, "");
const contains = (x: string, v: string) =>
  (" " + normal(x).replace(/[“”",;:!?]/g, " ") + " ").includes(
    " " + normal(v) + " ",
  );
const start = "start_maturity_assessment",
  answer = "upsert_maturity_assessment_answer",
  note = "upsert_maturity_assessment_note",
  action = "create_maturity_action",
  complete = "complete_self_assessment",
  submit = "submit_maturity_assessment";
const needsAnswers = (o: Operation) =>
  o === answer || o === complete || o === submit;

async function unitOrSelf(c: Context, k: string, u: string) {
  return (await scoped(k, u)) || (await scoped(k, null, c.membershipId));
}
async function catalog(c: Context, op?: Operation) {
  const { site, unitIds } = await scope(c, op);
  requireValid(await currentMemberHasPermission("templates.read"), denied);
  const [units, models, versions, assessments] = await Promise.all([
    rows(c, "organisation_units", { id: unitIds }),
    rows(c, "maturity_models"),
    rows(c, "maturity_model_versions"),
    rows(c, "maturity_assessments", {
      site_unit_id: unitIds,
      unit_id: unitIds,
    }),
  ]);
  for (let offset = 0; offset < assessments.length; offset += 8) {
    await Promise.all(
      assessments.slice(offset, offset + 8).map((a) => readable(c, a)),
    );
  }
  const version = (id: string) => one(versions.filter((v) => v.id === id));
  const model = (id: string) => one(models.filter((m) => m.id === id));
  const unit = (id: string) => one(units.filter((u) => u.id === id));
  const name = (id: string) =>
    version(id).display_name || model(version(id).model_id).display_name;
  const framework = (id: string) =>
    name(id) + " v" + version(id).version_number;
  const label = (a: Assessment) =>
    [
      framework(a.model_version_id),
      a.assessment_type === "formal" ? "Formal" : "Self",
      unit(a.unit_id).name,
      "started " +
        (a.started_at
          ? new Date(a.started_at).toLocaleString("en-GB", {
              timeZone: "Europe/London",
              day: "numeric",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })
          : "date unavailable"),
      a.status.replaceAll("_", " "),
    ].join(" · ");
  const names = versions.flatMap((v) => [
    name(v.id),
    model(v.model_id).display_name,
    framework(v.id),
    model(v.model_id).display_name + " v" + v.version_number,
    name(v.id) + " version " + v.version_number,
    model(v.model_id).display_name + " version " + v.version_number,
  ]);
  const unitNames = units
    .flatMap((u) => [u.name, u.code || ""])
    .filter(Boolean);
  return {
    site,
    units,
    models,
    versions,
    assessments,
    version,
    model,
    unit,
    framework,
    label,
    names,
    unitNames,
  };
}
type Catalog = Awaited<ReturnType<typeof catalog>>;
async function structure(c: Context, b: Catalog, id: string) {
  const v = b.version(id),
    model = b.model(v.model_id);
  const peers = b.versions.filter((x) => x.model_id === model.id);
  const [templates, pillars, questions, levels, scopes] = await Promise.all([
    rows(c, "template_versions", { id: v.template_version_id }),
    rows(c, "maturity_pillars", { model_version_id: peers.map((x) => x.id) }),
    rows(c, "template_questions", {
      template_version_id: peers.map((x) => x.template_version_id),
    }),
    rows(c, "maturity_levels", { model_version_id: id }),
    rows(c, "maturity_model_version_assessment_scopes", {
      model_version_id: id,
    }),
  ]);
  const template = one(templates);
  requireValid(template.template_id === model.template_id, unverifiable);
  const criteria = pillars.length
    ? await rows(c, "maturity_criteria", {
        pillar_id: pillars.map((p) => p.id),
      })
    : [];
  const ps = pillars.filter((p) => p.model_version_id === id);
  const cs = criteria.filter((r) => ps.some((p) => p.id === r.pillar_id));
  const links = cs.length
    ? await rows(c, "maturity_criterion_questions", {
        criterion_id: cs.map((r) => r.id),
      })
    : [];
  const qs = questions.filter(
    (q) =>
      q.template_version_id === v.template_version_id &&
      links.some((l) => l.question_id === q.id),
  );
  requireValid(
    qs.length && links.every((l) => qs.some((q) => q.id === l.question_id)),
    unverifiable,
  );
  const pillar = (cid: string) =>
    one(ps.filter((p) => cs.some((r) => r.id === cid && r.pillar_id === p.id)));
  const forQuestion = (qid: string) =>
    cs.filter((r) =>
      links.some((l) => l.question_id === qid && l.criterion_id === r.id),
    );
  const qLabel = (q: (typeof qs)[number]) =>
    q.prompt +
    " · " +
    forQuestion(q.id)
      .map((r) => pillar(r.id).name + " · " + r.name)
      .join(", ");
  const names = [
    ...b.names,
    ...b.unitNames,
    ...pillars.map((p) => p.name),
    ...criteria.map((r) => r.name),
    ...questions.map((q) => q.prompt),
    // Match the complete offered label before inspecting punctuation in its prompt.
    ...qs.flatMap((q) => [qLabel(q), shortLabel(qLabel(q))]),
    ...levels.map((l) => l.name),
  ];
  const itemNames = [
    ...pillars.map((p) => p.name),
    ...criteria.map((r) => r.name),
    ...questions.map((q) => q.prompt),
    ...qs.flatMap((q) => [qLabel(q), shortLabel(qLabel(q))]),
  ];
  return {
    v,
    model,
    template,
    ps,
    cs,
    qs,
    links,
    levels,
    scopes,
    pillar,
    forQuestion,
    qLabel,
    names,
    itemNames,
  };
}
type Structure = Awaited<ReturnType<typeof structure>>;
const readable = async (c: Context, a: Assessment) => {
  const r = await c.supabase.rpc("can_read_maturity_assessment", {
    target_organisation_id: c.organisationId,
    target_assessment_id: a.id,
  });
  requireValid(!r.error && r.data === true, denied);
};
async function submission(c: Context, a: Assessment, s: Structure) {
  const [sub] = await rows(c, "template_submissions", { id: a.submission_id });
  if (
    !sub ||
    !(await scoped("submissions.read", null, sub.created_by_membership_id))
  )
    return null;
  requireValid(sub.template_version_id === s.v.template_version_id, hidden);
  const answers = await rows(c, "template_answers", { submission_id: sub.id });
  requireValid(
    answers.every((x) => s.qs.some((q) => q.id === x.question_id)),
    unverifiable,
  );
  return { sub, answers };
}
async function state(
  c: LeanMaturityContext,
  b: Catalog,
  vid: string,
  uid: string,
  type: string,
  aid: string | null,
) {
  const op = operation(c),
    u = b.unit(uid),
    s = await structure(c, b, vid);
  const a = aid
    ? one(
        b.assessments.filter(
          (x) =>
            x.id === aid &&
            x.unit_id === uid &&
            x.model_version_id === vid &&
            x.assessment_type === type,
        ),
      )
    : null;
  requireValid(
    ["formal", "self"].includes(type) &&
      (await unitOrSelf(c, "maturity.assess." + type, uid)),
    denied,
  );
  requireValid((op === start) === !a, unverifiable);
  let warning = "";
  const scopeType = normaliseUnitTypeToSemanticScope(u.unit_type);
  if (!a) {
    requireValid(await unitOrSelf(c, "maturity.read", uid), denied);
    requireValid(
      u.status === "active" && scopeType,
      "Select an active site, department or area.",
    );
    requireValid(
      s.v.status === "published" && !s.v.archived_at,
      "Choose a published, non-archived framework.",
    );
    requireValid(
      s.scopes.some((x) => x.scope_type === scopeType),
      "This scope is disabled for the framework.",
    );
    let found = false;
    for (let i = 0; ; i += 500) {
      const r = await c.supabase
        .rpc("list_maturity_assessment_scope_entities", {
          target_model_version_id: vid,
          target_scope_type: scopeType,
        })
        .order("unit_id")
        .range(i, i + 499);
      requireValid(!r.error && r.data, unverifiable);
      found ||= r.data.some(
        (x) =>
          x.unit_id === uid &&
          x.unit_type === u.unit_type &&
          x.unit_name === u.name,
      );
      if (r.data.length < 500) break;
    }
    requireValid(found, "This unit isn't eligible for the framework.");
    if (!(await scoped("submissions.read", null, c.membershipId)))
      warning =
        "LeanAI will not be able to save answers, complete or submit this assessment for you.";
  } else {
    await readable(c, a);
    if (op === action)
      requireValid(
        (await scoped("actions.create", uid)) &&
          ((await unitOrSelf(c, "actions.read", uid)) ||
            (await currentMemberHasOrganisationScopedPermission(
              "actions.read",
            ))),
        denied,
      );
  }
  const existing = b.assessments.filter(
    (x) =>
      x.unit_id === uid &&
      x.assessment_type === type &&
      b.version(x.model_version_id).model_id === s.model.id,
  );
  const data = a && needsAnswers(op) ? await submission(c, a, s) : null;
  requireValid(!needsAnswers(op) || data, hidden);
  const lifecycle = op === complete || op === submit;
  const filter = { assessment_id: aid || "" };
  const [cn, qn, contexts, transitions] = await Promise.all([
    a && (op === note || lifecycle)
      ? rows(c, "maturity_assessment_criterion_notes", filter)
      : [],
    a && (op === note || lifecycle)
      ? rows(c, "maturity_assessment_question_notes", filter)
      : [],
    a && (op === action || lifecycle)
      ? rows(c, "maturity_action_context", filter)
      : [],
    a && lifecycle ? rows(c, "maturity_assessment_transitions", filter) : [],
  ]);
  requireValid(
    cn.every((n) => s.cs.some((r) => r.id === n.criterion_id)) &&
      qn.every((n) => s.qs.some((q) => q.id === n.question_id)) &&
      contexts.every(
        (x) =>
          s.pillar(x.criterion_id).id === x.pillar_id &&
          (!x.question_id ||
            s.forQuestion(x.question_id).some((r) => r.id === x.criterion_id)),
      ),
    unverifiable,
  );
  const actions =
    op === action && contexts.length
      ? await rows(c, "actions", {
          id: contexts.map((x) => x.action_id),
          source_resource_id: aid!,
          unit_id: uid,
        })
      : [];
  const snapshot = {
    a,
    u,
    s,
    data,
    cn,
    qn,
    contexts,
    transitions,
    actions,
    warning,
    existing,
    assessmentLabels: b.assessments.map((y) => ({
      id: y.id,
      label: b.label(y),
    })),
    units: b.units.map((x) => [x.id, x.name, x.code, x.status]),
    names: b.names,
  };
  return {
    ...snapshot,
    existing,
    scopeType,
    answers: data?.answers ?? [],
    hash: snapshotHash(snapshot),
  };
}
type State = Awaited<ReturnType<typeof state>>;
function readiness(s: Structure, answers: Answer[]) {
  const saved = (id: string) => answers.find((x) => x.question_id === id);
  const missing = s.qs.filter((q) => !isRequiredQuestionAnswered(saved(q.id)));
  const required = missing.filter((q) => q.is_required);
  const total = s.qs.filter((q) => q.is_required).length;
  const scored = s.links.some(
    (l) =>
      l.contributes_to_score &&
      isRequiredQuestionAnswered(saved(l.question_id)) &&
      !saved(l.question_id)?.is_not_applicable,
  );
  return {
    missing,
    required,
    scored,
    progress:
      total - required.length + " of " + total + " required questions answered",
  };
}
function remaining(qs: Structure["qs"]) {
  return qs
    .slice(0, 10)
    .map((q) => visible(q.prompt))
    .concat(qs.length > 10 ? [qs.length - 10 + " more"] : [])
    .join("\n");
}
function gate(x: State, op: Operation) {
  if (!x.a) return;
  requireValid(
    x.a.status === "in_progress",
    "This assessment is " +
      visible(x.a.status.replaceAll("_", " ")) +
      ". Only in-progress assessments can be changed. Open the assessment page.",
  );
  if (needsAnswers(op)) requireValid(x.data?.sub.status === "draft", hidden);
  if (op === complete || op === submit) {
    requireValid(
      x.a.assessment_type === (op === complete ? "self" : "formal"),
      "Choose the correct assessment type.",
    );
    const r = readiness(x.s, x.answers);
    requireValid(
      !r.required.length,
      "Required questions are unanswered:\n" + remaining(r.required),
    );
  }
}

export function userAnswerTexts(text: string) {
  return /^my answers:\s*/i.test(text) ? cardAnswerValues(text) : [text.trim()];
}
// The canonical catalogue is available before the model is called. The planner
// also supplies the readable, pinned framework's actual names for custom models.
const canonicalItemNames = LEH_OPERATIONAL_EXCELLENCE_STANDARD.pillars.flatMap(
  (p) => [
    p.name,
    ...p.criteria.flatMap((r) => [
      r.name,
      ...r.questions.flatMap((q) => {
        const label = q.prompt + " · " + p.name + " · " + r.name;
        return [q.prompt, label, shortLabel(label)];
      }),
    ]),
  ],
);
function withoutItemNames(text: string, names: string[]) {
  let result = text;
  for (const name of [...new Set(names)]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)) {
    if (!result.toLowerCase().includes(name.toLowerCase())) continue;
    const pattern = new RegExp(
      "(?<![\\p{L}\\p{N}])" + safeContent(name) + "(?![\\p{L}\\p{N}])",
      "giu",
    );
    result = result.replace(pattern, " ");
  }
  return result.replace(/"([^"]*)"|“([^”]*)”/g, (_quoted, straight, curly) => {
    const content = String(straight ?? curly).trim();
    return /^(?:self|formal)$/i.test(content) ? content : " ";
  });
}
export function maturityModuleText(text: string) {
  const outside = withoutItemNames(text, canonicalItemNames);
  return (
    /\b(?:maturity|(?:formal|self)[ -]assessments?)\b/i.test(outside) ||
    (/\b(?:criterion|pillar|assessment|maturity)\b/i.test(outside) &&
      canonicalItemNames.some((n) =>
        text.toLowerCase().includes(n.toLowerCase()),
      ))
  );
}
export const modulePrompt =
  "Do you mean a Maturity assessment, a 5S audit, a Gemba walk or a skills assessment?";
const moduleOptions = [
  "Maturity assessment",
  "5S audit",
  "Gemba walk",
  "Skills assessment",
];
// Classify the action's object before considering a trailing reference to another module.
export function maturityModuleRoute(text: string, names = canonicalItemNames) {
  const outside = requestPart(text, names);
  // A main object such as "a Gemba walk" belongs to that module, even if
  // the purpose/location of the walk mentions a maturity assessment.
  const main = outside.split(
    /\b(?:before|after|for|at|in|because|based on|to support|to inform)\b/,
    1,
  )[0]!;
  const otherObject =
    /\b(?:5s audit(?:s| results)?|gemba walk(?:s)?|skills? assessment(?:s)?|skills? matrix)\b/;
  const maturityObject =
    /\b(?:maturity|(?:formal|self)[ -]assessments?|criterion|pillar)\b/;
  if (otherObject.test(main) && !maturityObject.test(main)) return "other";
  const hasOther = /\b(?:skills?|gemba|5s)\b/.test(outside);
  if (!hasOther) return maturityModuleText(text) ? "maturity" : "unspecified";
  if (/\bmaturity\b/.test(outside)) return "maturity";
  if (maturityModuleText(text)) return "ambiguous";
  return "other";
}
export function otherMaturityModule(text: string, names = canonicalItemNames) {
  const route = maturityModuleRoute(text, names);
  return route === "other" || route === "ambiguous";
}
function requestPart(text: string, names: string[] = []) {
  let part = withoutItemNames(text, names);
  // Preserve qualifications and withdrawals on lifecycle commands.
  if (
    /\b(?:notes?|comments?|actions?|answers?|questions?|score|rate)\b/i.test(
      part,
    )
  ) {
    part = part
      // Offered assessment labels contain a start time, not an answer delimiter.
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " [time] ")
      .replace(/[:=][\s\S]*$/, " ")
      .replace(/\b(?:titled|saying|called|reading|because)\b.*$/i, "");
  }
  return stripRequestLeadingCourtesy(normal(part)).replace(
    /and don'?t change anything else/g,
    "",
  );
}
export function maturityIntent(text: string, names = canonicalItemNames) {
  if (isWithdrawn(text, { allowBareNo: true })) return "refuse";
  const x = requestPart(text, names).replace(
    /^(?:please |could you (?:please )?|can you (?:please )?|would you (?:please )?)/,
    "",
  );
  if (
    /^(?:what if|suppose|imagine|should we|if|would it|would we|could we|hypothetically)\b/.test(
      x,
    )
  )
    return "refuse";
  if (
    /\b(?:delete|clear|erase|remove|reopen|publish|approve)\b/.test(x) &&
    !/^(?:how|did|what|which|show)\b/.test(x)
  )
    return "refuse";
  if (
    /^(?:how (?:do|can|should|would)|did |what |which |show |tell |list |when |who |compare |have |is |are |can i )/.test(
      x,
    )
  )
    return "read";
  if (
    /\b(?:don'?t|do not|not(?! applicable)|never|unless|if|suppose|imagine|hypothetically|would have|cancel|stop|avoid|without)\b/.test(
      x,
    )
  )
    return "refuse";
  if (
    /^(?:i |we )?(?:want to know|wonder|need to know|am wondering|was wondering)|^(?:explain|describe|check|give me|how many|how much|where|has|was|were|why)\b/.test(
      x,
    )
  )
    return "read";
  if (
    /^(?:i|we) (?:might|could|would|may|should|can|will|did|already|plan to|intend to|usually)\b/.test(
      x,
    )
  )
    return "refuse";
  const found: Operation[] = [];
  if (
    /\b(start|begin|do|launch)\b/.test(x) &&
    /\b(assessments?|maturity)\b/.test(x)
  )
    found.push(start);
  if (/\b(complete|finish)\b/.test(x)) found.push(complete);
  if (/\bsubmit\b/.test(x)) found.push(submit);
  if (/\b(raise|create|add|open)\b.*\bactions?\b/.test(x)) found.push(action);
  if (
    /\b(add|save|update|change|write|record|set)\b.*\b(notes?|comments?)\b/.test(
      x,
    )
  )
    found.push(note);
  if (
    /\b(score|rate|answer|mark)\b/.test(x) ||
    (!found.length &&
      /\b(set|change|update|save)\b/.test(x) &&
      /\b(question|answer|score|to)\b/.test(x))
  )
    found.push(answer);
  return found.length > 1 ||
    /\b(?:and|then)\s+(?:score|rate|answer|mark)\b|\bquestions?\s+\d+\s+and\s+\d+/.test(
      x,
    )
    ? "multiple"
    : (found[0] ?? null);
}
const bareNo = (v: string) => normal(v) === "no";
export const withdrawal = (v: string) => isWithdrawn(v);
const yesPrompt = "What is your Maturity answer (Yes or No)?";
const textPrompt = "What text should I save as your Maturity answer?";
const notePrompt = "What should the Maturity note say?";
export const cancelMessage = "Maturity request cancelled.";
export function currentMaturityCard(session: string, lastTurn: string) {
  const entry = pending.get(session);
  return entry?.turn === lastTurn && entry.until > Date.now()
    ? entry.prompt
    : null;
}
const pending = new Map<
  string,
  { prompt: string; until: number; turn: string }
>();
export function rememberMaturityCard(
  session: string,
  turn: string,
  prompt: string,
) {
  for (const [k, v] of pending) if (v.until < Date.now()) pending.delete(k);
  pending.set(session, { prompt, turn, until: Date.now() + 1800000 });
}
export function maturityWithdrawal(
  session: string,
  lastTurn: string,
  text: string,
) {
  const prompt = currentMaturityCard(session, lastTurn);
  const values = userAnswerTexts(text);
  const cancel = values.filter(withdrawal);
  if (!cancel.length) return null;
  if (cancel.some((x) => !bareNo(x)) || values.length > 1) return cancelMessage;
  if (prompt === yesPrompt) return null;
  if (prompt === textPrompt || prompt === notePrompt)
    return 'Save "No" as the text or cancel this request?';
  return cancelMessage;
}
export function cancelledSince(detail: unknown, turn: string) {
  const list = (
    detail as { messages?: { id: string; role: string; content: string }[] }
  )?.messages;
  if (!Array.isArray(list)) return false;
  const i = list.findIndex((m) => m.id === turn);
  return (
    i >= 0 &&
    list
      .slice(i + 1)
      .some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          (userAnswerTexts(m.content).some(withdrawal) ||
            maturityWithdrawal("", "", m.content) === cancelMessage),
      )
  );
}
const exact = (x: string, y: string) => {
  const n = normalizeStrictName(x);
  return Boolean(n) && n === normalizeStrictName(y);
};
// Keep punctuation that really occurs in the readable catalogue. Only a
// user's unmatched spelling may fall back to normalized request matching.
function distinctNames(names: string[]) {
  return [
    ...new Map(
      names.filter(Boolean).map((name) => [normalizeLiteralName(name), name]),
    ).entries(),
  ]
    .filter(([id]) => Boolean(id))
    .map(([id, name]) => ({ id, name }));
}
function proposedName(value: string | null | undefined, names: string[]) {
  if (!value) return null;
  const id = normalizeLiteralName(value);
  if (id && names.some((name) => normalizeLiteralName(name) === id)) return id;
  return resolveRequestName(value, null, distinctNames(names))?.id ?? null;
}
const literalRef = (reference: string, name: string) =>
  reference === normalizeLiteralName(name);
const aliases = (b: Catalog, v: Structure["v"]) =>
  [v.display_name || "", b.model(v.model_id).display_name]
    .filter(Boolean)
    .flatMap((n) => [
      n,
      n + " v" + v.version_number,
      n + " version " + v.version_number,
    ]);
// Maturity's reference grammar. Name placeholders are only legal in the
// complete slots of a command, or as standalone card values. This is not an
// allow-list of words after (or before) a known name.
const slot = "\uFFFC";
const assessment =
  '(?:(?:an?|the|this|my|our) )?(?:(?:"?(?:self|formal)"?)[ -])?(?:maturity )?assessments?';
const unitFramework = `(?:at|using|in|on|under|with)(?: (?:the )?(?:(?:site|area|department|framework) )?${slot}(?:, ${slot})?)?`;
const scopeClause = `(?:in|of|for|on) ${assessment}(?: ${slot})?(?: ${unitFramework})*(?: about (?:5s|gemba|skills?))?`;
const contentMarker = '(?:# *\\.?|["“] *# *\\.? *["”])';
const scoreValue = `(?:${contentMarker}(?: ${slot})?|(?:[+-]?\\d+(?:\\.\\d+)?|yes|no|n/a|not applicable)(?: ${slot})?|${slot})`;
const lead =
  "(?:(?:please|(?:could|can|would) you(?: please)?|i(?:\'d| would) like to|i want to|let\'s) )?";
const priorityClause = "(?:,? (?:low|normal|high|urgent) priority)?";
const syntax = [
  // Start with a location or framework first, or a comma-separated pair.
  `(?:at ${slot}, )?${lead}(?:start|begin|do|launch) ${assessment}(?:(?:[: ]+) ${slot}(?:, ${slot})?|(?: ${unitFramework}| now(?= at ))+)`,
  `${lead}(?:start|begin|do|launch) ${assessment}: ?${slot}(?:, ${slot})?`,
  // Assessment lifecycle and read requests.
  `${lead}(?:complete|finish|submit|show(?: me)?|tell me(?: about)?|list|compare) (?:the )?(?:(?:latest|last|in progress|published|completed|submitted|draft) )?${assessment}(?: ${slot})?(?: ${unitFramework})*(?: immediately| now)?`,
  // Scoped reads of a specific pillar, criterion or assessment activity.
  `${lead}(?:show(?: me)?|tell me(?: about)?|list|check) (?:the )?(?:(?:remaining|required|unanswered|saved) )*(?:questions?|progress|results?|scores?|notes?|actions?)(?: (?:for|on|of) (?:the )?(?:(?:pillar|criterion|question) )?${slot})?(?: ${scopeClause})?(?: (?:for|on|of) (?:the )?(?:(?:pillar|criterion|question) )?${slot})?`,
  // Answer syntax. Only an answer introducer may follow a question slot.
  `${lead}(?:set|score|rate|answer|mark|change|update|save|record) (?:the |a )?(?:${assessment}(?: ${slot})?(?: ${unitFramework})* )?(?:question |criterion )?${slot}(?: question| criterion)?(?: ${scopeClause})?(?: (?:to|as|with|answer|score|level|value) | *[:=] *)${scoreValue}(?: based on the 5s audit)?`,
  `${lead}(?:set|score|rate|answer|mark|change|update|save|record) (?:the |a )?(?:${assessment}(?: ${slot})?(?: ${unitFramework})* )?(?:question |criterion )?${slot}(?: question| criterion)?(?: ${scopeClause})?(?: (?:to|as|with|answer|score|level|value)| *[:=])?`,
  // Notes/actions take content after an explicit introducer; names finish
  // before the surrounding assessment clause, priority field or introducer.
  `${lead}(?:add|save|update|change|write|record|set|raise|create|open) (?:an? |the )?(?:(?:criterion|question) )?(?:note|comment|action)s?(?: ${scopeClause})? (?:for|on|to) (?:the )?(?:(?:question|criterion) )?${slot}(?: in (?:the )?pillar(?: ${slot})?)?${priorityClause}(?: ${scopeClause})?(?: *[:=] ?${contentMarker}| (?:saying|titled|called|reading|because) ${contentMarker})?(?: due (?:${contentMarker}|\\d{4}-\\d\\d-\\d\\d))?`,
  `(?:at|using) ${slot}`,
  `${slot}(?:, ${slot})+`,
].map((pattern) => new RegExp("^" + pattern + "[.!?]?$", "iu"));

function maturityNameResolver(names: string[]) {
  const catalogue = distinctNames(names)
    .sort((a, b) => b.name.length - a.name.length)
    .map((entry) => {
      const name = entry.name
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, " ");
      return { ...entry, lexicalName: name, lowerName: name.toLowerCase() };
    });
  const directEntries = new Map(catalogue.map((entry) => [entry.id, entry]));
  const cache = new Map<string, string[]>();
  const patterns = new Map<string, RegExp>();
  return (texts: string[], cardTexts = new Set<string>()) => {
    const found = new Set<string>();
    for (const raw of texts) {
      requireValid(!raw.includes(slot), "Confirm the exact reference.");
      const cacheKey = JSON.stringify([cardTexts.has(raw), raw]);
      const cached = cache.get(cacheKey);
      if (cached) {
        for (const id of cached) found.add(id);
        continue;
      }
      const literal = normalizeLiteralName(raw);
      const directEntry = directEntries.get(literal);
      const direct = directEntry
        ? resolveRequestName(raw, null, [directEntry])
        : normalizeStrictName(raw) !== literal ||
            trimRequestPoliteness(raw) !== raw.trim()
          ? resolveRequestName(raw, null, catalogue)
          : null;
      if (direct) {
        found.add(direct.id);
        cache.set(cacheKey, [direct.id]);
        continue;
      }
      let t = raw
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, " ")
        .trim();
      const matches = new Set<string>();
      let lowercase = t.toLowerCase();
      for (const entry of catalogue) {
        if (!lowercase.includes(entry.lowerName)) continue;
        const n = safeContent(entry.lexicalName).replace(/\s+/g, " +");
        const pattern =
          patterns.get(entry.id) ??
          new RegExp(
            `(?<![\\p{L}\\p{N}])(?:"${n}\\.?"|'${n}\\.?'|${n}\\.?)(?![\\p{L}\\p{N}])`,
            "giu",
          );
        patterns.set(entry.id, pattern);
        t = t.replace(pattern, (phrase) => {
          const resolved = resolveStrictName(phrase, null, [entry]);
          if (!resolved) return phrase;
          matches.add(entry.id);
          return slot;
        });
        lowercase = t.toLowerCase();
      }
      if (!matches.size) {
        cache.set(cacheKey, []);
        continue;
      }
      const grammatical = stripRequestLeadingCourtesy(trimRequestPoliteness(t));
      requireValid(
        cardTexts.has(raw)
          ? /^\uFFFC(?:, \uFFFC)+$/u.test(t)
          : syntax.some((pattern) => pattern.test(t)) ||
              syntax.some((pattern) => pattern.test(grammatical)),
        "Please confirm the full name. I won't use part of a longer name.",
      );
      for (const n of matches) found.add(n);
      cache.set(cacheKey, [...matches]);
    }
    return found;
  };
}
export function maturityNames(
  texts: string[],
  names: string[],
  cardTexts = new Set<string>(),
) {
  return maturityNameResolver(names)(texts, cardTexts);
}
const typeOfRequest = (texts: string[]) => {
  const t = normal(texts.join(" "));
  const self = /\bself\b/.test(t),
    formal = /\bformal\b/.test(t);
  return self && formal ? "both" : self ? "self" : formal ? "formal" : null;
};
function candidates(
  b: Catalog,
  texts: string[],
  names: string[],
  itemNames: string[] = [],
  cardTexts = new Set<string>(),
  resolveNames = maturityNameResolver(names),
) {
  const labels = texts.flatMap((t) => matches(b.assessments, t, b.label));
  const rest = texts.filter((t) => !matches(b.assessments, t, b.label).length);
  const parsed = rest.map((t) => resolveNames([t], cardTexts));
  const refs = new Set(parsed.flatMap((values) => [...values]));
  labels.push(
    ...b.assessments.filter((a) =>
      [b.label(a), shortLabel(b.label(a))].some((n) =>
        refs.has(normalizeLiteralName(n)),
      ),
    ),
  );
  const qualifiers = rest.map((t) => withoutItemNames(t, itemNames));
  // A lifecycle selector cannot fall back to an assessment type alone
  // when the request explicitly names an unknown framework or unit.
  for (const [i, raw] of rest.entries()) {
    if (parsed[i]?.size) continue;
    const t = stripRequestLeadingCourtesy(trimRequestPoliteness(raw));
    if (
      refs.size &&
      new RegExp(
        `^${lead}(?:complete|finish|submit) ${assessment} (?:at|using|for|in|on|with)$`,
        "i",
      ).test(t)
    )
      continue;
    requireValid(
      !/\b(?:at|using)\s+\S/i.test(t) &&
        !new RegExp(
          `^${lead}(?:complete|finish|submit|show(?: me)?|tell me(?: about)?|list) ${assessment} (?!immediately[.!?]?$|now[.!?]?$)\\S`,
          "i",
        ).test(t),
      "Confirm the full unit or framework name.",
    );
  }
  const units = [...refs].filter((n) =>
    b.unitNames.some((v) => literalRef(n, v)),
  );
  const frameworks = [...refs].filter((n) =>
    b.names.some((v) => literalRef(n, v)),
  );
  // A selected assessment label is authoritative; never re-interpret words
  // inside its title or the question as status or version filters.
  if (labels.length) return [...new Set(labels)];
  const t = normal(qualifiers.join(" "));
  const type = typeOfRequest(qualifiers);
  const statuses = [
    "in progress",
    "completed",
    "submitted",
    "published",
    "cancelled",
    "approved",
    "draft",
    "assessor review",
  ].filter((k) => contains(t, k));
  const versions = Array.from(t.matchAll(/\b(?:v|version\s*)(\d+)\b/g), (m) =>
    Number(m[1]),
  );
  const dates = t.match(/\b\d{4}-\d\d-\d\d\b/g) ?? [];
  return b.assessments.filter(
    (a) =>
      (!labels.length || labels.includes(a)) &&
      (!type || a.assessment_type === type) &&
      statuses.every((k) => a.status === k.replaceAll(" ", "_")) &&
      units.every((n) =>
        [b.unit(a.unit_id).name, b.unit(a.unit_id).code || ""].some((v) =>
          literalRef(n, v),
        ),
      ) &&
      frameworks.every((n) =>
        aliases(b, b.version(a.model_version_id)).some((v) => literalRef(n, v)),
      ) &&
      versions.every(
        (v) => v === b.version(a.model_version_id).version_number,
      ) &&
      dates.every((d) => a.started_at?.startsWith(d)),
  );
}
const options = (...vs: string[]) => vs.map((v) => ({ label: v, value: v }));
function scoreLabel(s: Structure, n: number) {
  return [String(n), s.levels.find((l) => l.level_number === n)?.name]
    .filter(Boolean)
    .join(" ");
}
function display(s: Structure, a: ReturnType<typeof answerValues>) {
  return a.target_is_not_applicable
    ? "N/A"
    : a.target_number_value !== null
      ? scoreLabel(s, a.target_number_value)
      : a.target_text_value || "Not answered";
}
export function maturityValue(
  s: Pick<Structure, "levels" | "links">,
  q: Structure["qs"][number],
  v: string | null,
  na: boolean,
) {
  const value = answerValues(undefined);
  const invalid = "Enter a valid answer for this question.";
  requireValid(
    ["score", "number", "yes_no", "short_text", "long_text"].includes(
      q.question_type,
    ),
    "Open the assessment page for this question type.",
  );
  if (na) {
    requireValid(
      q.allows_not_applicable && !v,
      "N/A isn't allowed here or conflicts with an answer.",
    );
    return { ...value, target_is_not_applicable: true };
  }
  requireValid(v && v.trim() && v.length <= 4000, invalid);
  if (q.question_type === "score") {
    const level = one(
      s.levels.filter((l) =>
        [
          String(l.level_number),
          "level " + l.level_number,
          l.name,
          l.level_number + " " + l.name,
          "level " + l.level_number + " " + l.name,
        ].some((n) => exact(n, v)),
      ),
      "Use one exact framework level or open the assessment page.",
    );
    return { ...value, target_number_value: level.level_number };
  }
  if (q.question_type === "number") {
    const n = Number(v);
    requireValid(
      /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(n),
      invalid,
    );
    for (const l of s.links.filter((l) => l.question_id === q.id)) {
      const m = l.scoring_metadata as { min?: number; max?: number } | null;
      requireValid(
        (m?.min == null || n >= m.min) && (m?.max == null || n <= m.max),
        invalid,
      );
    }
    return { ...value, target_number_value: n };
  }
  if (q.question_type === "yes_no") {
    requireValid(/^(yes|no)$/i.test(v), invalid);
    return { ...value, target_text_value: v.toLowerCase() };
  }
  return { ...value, target_text_value: v.trim() };
}

async function scores(
  c: Context,
  a: Assessment,
  s: Structure,
  completion = false,
) {
  if (a.status === "published") {
    const r = one(
      await rows(c, "maturity_official_results", {
        assessment_id: a.id,
        model_version_id: s.v.id,
      }),
    );
    requireValid(
      r.unit_id_snapshot === a.unit_id &&
        r.assessment_type_snapshot === a.assessment_type,
      unverifiable,
    );
    const [ps, ls] = await Promise.all([
      rows(c, "maturity_official_result_pillars", { official_result_id: r.id }),
      rows(c, "maturity_official_result_levels", { official_result_id: r.id }),
    ]);
    requireValid(
      ps.every((p) => s.ps.some((x) => x.id === p.pillar_id)),
      unverifiable,
    );
    return {
      text: [
        "Official result",
        r.overall_score ?? "No score has been saved yet.",
        ...ps.map((p) => p.pillar_name + ": " + (p.score ?? "unscored")),
        ...ls.map((l) => l.level_number + " " + l.name),
      ]
        .map((v) => visible(String(v)))
        .join("\n"),
      href: "/platform/maturity/results/" + r.id,
    };
  }
  const list = await rows(c, "maturity_assessment_scores", {
    assessment_id: a.id,
  });
  const overall = list.filter((x) => x.score_level === "overall");
  requireValid(
    overall.length <= 1 &&
      list.every((x) =>
        x.score_level === "overall"
          ? x.entity_id === null
          : x.score_level === "pillar"
            ? s.ps.some((p) => p.id === x.entity_id)
            : x.score_level === "criterion"
              ? s.cs.some((r) => r.id === x.entity_id)
              : x.score_level === "question" &&
                s.qs.some((q) => q.id === x.entity_id),
      ),
    unverifiable,
  );
  return {
    text: [
      a.assessment_type === "self"
        ? "Saved self-assessment score"
        : "Saved assessment score, not official",
      overall[0]?.score != null
        ? "Overall: " + overall[0].score
        : completion
          ? "No overall score was saved."
          : "No score has been saved yet.",
      ...list
        .filter((x) => x.score_level === "pillar")
        .map(
          (x) =>
            visible(one(s.ps.filter((p) => p.id === x.entity_id)).name) +
            ": " +
            (x.score ?? "unscored"),
        ),
    ].join("\n"),
    href: root + "/" + a.id,
  };
}
export async function readWorkspaceLeanMaturity(c: Context, text: string) {
  try {
    const b = await catalog(c);
    const structures = new Map<string, Structure>();
    for (const id of new Set(b.assessments.map((a) => a.model_version_id)))
      structures.set(id, await structure(c, b, id));
    const names = [...structures.values()]
      .flatMap((s) => s.names)
      .concat(
        b.assessments.flatMap((a) => [b.label(a), shortLabel(b.label(a))]),
      );
    const resolveNames = maturityNameResolver(names);
    const itemNames = [...structures.values()].flatMap((s) => s.itemNames);
    const compare = /\bcompare\b/i.test(text);
    const parts = compare
      ? text.split(/\s+(?:and|with|versus|vs\.?)\s+/i)
      : [text];
    const list: Assessment[] = [];
    for (const part of parts) {
      const found = candidates(
        b,
        [part],
        names,
        itemNames,
        new Set(),
        resolveNames,
      );
      if (/\b(latest|last)\b/i.test(part)) {
        const date = (a: Assessment) =>
          Date.parse(
            (a.status === "published" ? a.published_at : a.started_at) || "",
          );
        found.sort((a, b) => date(b) - date(a));
        if (found[0] && (!found[1] || date(found[0]) > date(found[1])))
          found.length = 1;
      }
      if (found.length !== 1)
        return {
          message: found.length
            ? [
                "Which assessment do you mean?",
                ...found.slice(0, 10).map((a) => visible(b.label(a))),
              ].join("\n")
            : "No matching assessment was found at this site.",
          href: root,
        };
      list.push(found[0]!);
    }
    requireValid(
      !compare || (list.length === 2 && list[0]!.id !== list[1]!.id),
      "Choose two distinct assessments to compare.",
    );
    const lines: string[] = [];
    if (compare) {
      const differences = (
        ["model_version_id", "unit_id", "assessment_type"] as const
      )
        .filter((k) => list[0]![k] !== list[1]![k])
        .map((k) =>
          k === "model_version_id"
            ? "framework or version"
            : k === "unit_id"
              ? "unit"
              : "assessment type",
        );
      if (differences.length)
        lines.push(
          "Not like-for-like. Different " + differences.join(", ") + ".",
        );
    }
    let href = root;
    for (const a of list) {
      await readable(c, a);
      const s = structures.get(a.model_version_id)!;
      lines.push(visible(b.label(a)));
      if (!compare) {
        const data = await submission(c, a, s);
        if (!data)
          lines.push(
            "Progress is unavailable to you because the submission is unreadable.",
          );
        else {
          const r = readiness(s, data.answers);
          const refs = resolveNames([text]);
          const ps = s.ps.filter((p) => refs.has(normalizeLiteralName(p.name)));
          const qs = r.required.filter(
            (q) =>
              !ps.length ||
              s
                .forQuestion(q.id)
                .some((r) => ps.some((p) => p.id === r.pillar_id)),
          );
          lines.push(
            r.progress,
            qs.length
              ? "Remaining required questions:\n" + remaining(qs)
              : "No required questions remaining.",
          );
        }
      }
      const result = await scores(c, a, s);
      lines.push(result.text);
      if (!compare) href = result.href;
    }
    return { message: lines.join("\n"), href };
  } catch (e) {
    return { message: exception(e).message, href: root };
  }
}
type Values = Record<string, string | boolean | number | null>;
export type LeanMaturityPlan = {
  operation: Operation;
  siteId: string;
  unitId: string;
  modelId: string;
  versionId: string;
  assessmentId: string | null;
  assessmentType: string;
  submissionId: string | null;
  preparedAt: number;
  values: Values;
  snapshotHash: string;
  existingIds: string[];
  original: { id: string; updated_at: string } | null;
  identity: string;
  label: string;
};
function identity(x: State) {
  const a = x.a;
  return snapshotHash([
    x.u,
    x.s.v,
    x.s.model,
    x.s.ps,
    x.s.cs,
    x.s.links,
    x.s.qs,
    x.s.levels,
    x.s.scopes,
    a && [
      a.id,
      a.assessment_type,
      a.unit_id,
      a.site_unit_id,
      a.assessment_scope_type,
      a.model_version_id,
      a.submission_id,
      a.created_by_membership_id,
      a.lead_assessor_membership_id,
    ],
  ]);
}
const title = {
  start_maturity_assessment: "Start Maturity assessment",
  upsert_maturity_assessment_answer: "Save Maturity answer",
  upsert_maturity_assessment_note: "Save Maturity note",
  create_maturity_action: "Create Maturity action",
  complete_self_assessment: "Complete self-assessment",
  submit_maturity_assessment: "Submit Maturity assessment",
};
const safeContent = (v: string) => v.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
const supplied = (texts: string[], v: string) =>
  texts.some((t) =>
    new RegExp(
      "(?<![\\p{L}\\p{N}])" + safeContent(v) + "(?![\\p{L}\\p{N}])",
      "u",
    ).test(t),
  );
// Courtesy belongs to the request grammar, not to explicitly supplied free
// text. Recover literal trailing words when the model abbreviated an
// unambiguous content slot, rather than stripping those words from the value
// that will be shown in the approval preview.
function retainExplicitContent(
  texts: string[],
  value: string | null | undefined,
  limit: number,
  otherValues: (string | null | undefined)[] = [],
) {
  if (!value) return value;
  for (const text of [...texts].reverse()) {
    const index = text.lastIndexOf(value);
    if (index < 0) continue;
    let before = text.slice(0, index).trimEnd();
    let actual = text.slice(index).trimEnd();
    const opener = before.at(-1);
    if (
      (opener === '"' || opener === "“" || opener === "'" || opener === "‘") &&
      actual.endsWith(opener === "“" ? "”" : opener === "‘" ? "’" : opener)
    ) {
      before = before.slice(0, -1).trimEnd();
      actual = actual.slice(0, -1);
    }
    if (
      before &&
      !/(?:[:=]|\b(?:saying|titled|called|reading|because|to|as|with|answer|value))$/i.test(
        before,
      )
    )
      continue;
    if (actual === value) return value;
    if (!requestPolitenessCandidates(actual).includes(value)) continue;
    requireValid(
      text.indexOf(value) === index &&
        !otherValues.some(
          (other) => other === actual || (other && other === value),
        ),
      "Please confirm the exact text for this change.",
    );
    requireValid(
      actual.length <= limit &&
        !/[<>]/u.test(actual) &&
        !/[\p{Cc}\p{Cf}]/u.test(actual.replace(/[\t\r\n]/g, "")) &&
        !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(actual),
      "Please confirm text within the allowed length.",
    );
    return actual;
  }
  return value;
}
export function maturityRequest(texts: string[], names = canonicalItemNames) {
  const values: string[] = [];
  for (const text of texts) {
    const current = userAnswerTexts(text);
    if (text.includes("\n\n[Attached:")) {
      values.length = 0;
      continue;
    }
    if (
      /^My answers:/i.test(text) &&
      current.length === 1 &&
      ["Submit formal assessment", "Complete self-assessment"].includes(
        current[0]!,
      )
    )
      values.length = 0;
    if (
      !/^My answers:/i.test(text) &&
      maturityIntent(text, names) &&
      !/^save ["“]/i.test(text)
    )
      values.length = 0;
    if (
      current.some(
        (v) =>
          withdrawal(v) &&
          (!bareNo(v) ||
            (maturityIntent(values[0] || "", names) !== answer &&
              maturityIntent(values[0] || "", names) !== note)),
      )
    )
      values.length = 0;
    else values.push(...current);
  }
  return values;
}

export async function prepareWorkspaceLeanMaturity(
  c: LeanMaturityContext & { userTexts: string[] },
) {
  let href = root;
  try {
    const op = operation(c),
      p = c.proposal;
    const last = c.userTexts.at(-1);
    if (
      last &&
      isWithdrawn(last, { allowBareNo: op === answer || op === note })
    )
      return fail(cancelMessage);
    const b = await catalog(c, op);
    const structures = new Map<string, Structure>();
    if (op !== start)
      for (const id of new Set(b.assessments.map((a) => a.model_version_id)))
        structures.set(id, await structure(c, b, id));
    const names = [...structures.values()]
      .flatMap((s) => s.names)
      .concat(
        b.assessments.flatMap((a) => [b.label(a), shortLabel(b.label(a))]),
      );
    const resolveNames = maturityNameResolver(names);
    const itemNames = [
      ...canonicalItemNames,
      ...b.assessments.flatMap((a) => [b.label(a), shortLabel(b.label(a))]),
      ...[...structures.values()].flatMap((s) => s.itemNames),
    ];
    const texts = maturityRequest(c.userTexts, itemNames);
    const request = texts[0] || "";
    const intent = maturityIntent(request, itemNames);
    const moduleRoute = maturityModuleRoute(request, itemNames);
    if (moduleRoute === "other")
      return fail("Continue with the requested module instead.");
    if (moduleRoute === "ambiguous") {
      const moduleChoice = texts
        .slice(1)
        .find((t) => moduleOptions.some((v) => exact(t, v)));
      if (moduleChoice && !exact(moduleChoice, "Maturity assessment"))
        return fail("Continue with the selected module instead.");
      if (!moduleChoice)
        return question(
          "maturity_action",
          modulePrompt,
          options(...moduleOptions),
        );
    }
    if (intent === "multiple")
      return question(
        "maturity_action",
        "Which single Maturity change should I prepare first?",
      );
    requireValid(intent === op, "Please make one explicit Maturity request.");
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [];
    const add = (label: string, value: string) =>
      changes.push({ label, value: visible(value) });
    const change = (label: string, before: string, after: string) =>
      changes.push({
        label,
        value: "Changed",
        before: visible(before),
        after: visible(after),
      });
    let values: Values = {};
    let x: State;
    let warning = "";
    let original: LeanMaturityPlan["original"] = null;
    const data = {
      ...(Object.entries(p).find(
        ([k, v]) => k.startsWith("maturity_") && v,
      )?.[1] as Record<string, string | null>),
    };
    for (const field of ["note", "title", "description"] as const) {
      if (data[field])
        data[field] =
          retainExplicitContent(
            texts,
            data[field],
            field === "title" ? 200 : 4000,
            ["note", "title", "description"]
              .filter((other) => other !== field)
              .map((other) => data[other]),
          ) ?? null;
    }
    const refs = texts.map((t) => {
      for (const k of ["title", "description", "note", "due_date", "answer"])
        if (data[k]) {
          const index = t.lastIndexOf(data[k]!);
          if (
            index >= 0 &&
            (k !== "answer" ||
              !/^\d+$/.test(data[k]!) ||
              index === 0 ||
              /(?:to|as|answer|score|level|with|[:=])\s*$/i.test(
                t.slice(0, index),
              ))
          )
            t = t.slice(0, index) + " # " + t.slice(index + data[k]!.length);
        }
      return t.replace(/\b(?:due|by)\s+\d{4}-\d\d-\d\d/gi, "");
    });
    const answerValuesFromCards = new Set(
      c.userTexts.flatMap(cardAnswerValues),
    );
    const cardTexts = new Set(
      refs.filter((_, i) => answerValuesFromCards.has(texts[i]!)),
    );
    if (p.type === "maturity.start_maturity_assessment") {
      const d = p.maturity_assessment_start;
      if (
        /\b(?:lead assessor|assessor is|led by|as lead)\b/i.test(request) &&
        !/\b(?:me as (?:the )?lead|i(?:'ll| will) (?:be )?(?:the )?lead|led by me)\b/i.test(
          request,
        )
      )
        return {
          ...fail("Choose another lead assessor on the new assessment page."),
          href: root + "/new",
        };
      const type = typeOfRequest(texts);
      if (
        !type ||
        type === "both" ||
        (d.assessment_type && type !== d.assessment_type)
      )
        return question(
          "maturity_assessment_type",
          "Which Maturity assessment type?",
          options("Self", "Formal"),
        );
      const names = maturityNames(
        refs,
        [...b.names, ...b.unitNames],
        cardTexts,
      );
      const us = [...names].filter((n) =>
        b.unitNames.some((m) => literalRef(n, m)),
      );
      const modelUnit = proposedName(d.unit, b.unitNames);
      const units = b.units.filter(
        (u) =>
          us.length &&
          us.every((n) =>
            [u.name, u.code || ""].some((m) => literalRef(n, m)),
          ) &&
          (!d.unit ||
            (!!modelUnit &&
              [u.name, u.code || ""].some((m) => literalRef(modelUnit, m)))),
      );
      if (units.length !== 1)
        return question(
          "maturity_unit",
          "Which active unit should I use?",
          choose(
            us.length
              ? b.units.filter((u) => u.status === "active")
              : [b.unit(b.site.id)],
            (u) => u.name,
          ),
        );
      const unit = units[0]!;
      const fs = [...names].filter((n) =>
        b.names.some((m) => literalRef(n, m)),
      );
      const modelFramework = proposedName(d.framework, b.names);
      const nums = Array.from(
        texts.join(" ").matchAll(/\b(?:v|version\s*)(\d+)\b/gi),
        (m) => Number(m[1]),
      );
      const eligible = b.versions.filter(
        (v) => v.status === "published" && !v.archived_at,
      );
      const selected = eligible
        .filter(
          (v) =>
            fs.length &&
            fs.every((n) => aliases(b, v).some((m) => literalRef(n, m))) &&
            nums.every((n) => n === v.version_number) &&
            (!d.framework ||
              (!!modelFramework &&
                aliases(b, v).some((m) => literalRef(modelFramework, m)))),
        )
        .sort((a, b) => b.version_number - a.version_number);
      if (
        !selected.length ||
        new Set(selected.map((v) => v.model_id)).size !== 1
      )
        return question(
          "maturity_framework",
          "Choose a published Maturity framework. Draft or archived versions cannot be started.",
          choose(eligible, (v) => b.framework(v.id)),
        );
      const version = selected[0]!;
      const latest = eligible
        .filter((v) => v.model_id === version.model_id)
        .sort((a, b) => b.version_number - a.version_number)[0]!;
      requireValid(
        nums.length || version.id === latest.id,
        "Confirm the exact version or select the latest published framework.",
      );
      x = await state(c, b, version.id, unit.id, type, null);
      const open = x.existing.filter((a) => a.status === "in_progress");
      if (open.length) {
        const chosen = matches(open, texts.at(-1) ?? "", b.label);
        if (chosen.length === 1)
          return {
            ...fail("Open the existing assessment to continue."),
            href: root + "/" + chosen[0]!.id,
          };
      }
      if (open.length && texts.at(-1) !== "Start a separate assessment") {
        if (open.length === 1) href = root + "/" + open[0]!.id;
        return {
          ...question(
            "maturity_confirmation",
            "An assessment is already in progress. Open it or start a separate assessment?",
            [
              ...choose(open, b.label).slice(0, 5),
              ...options("Start a separate assessment"),
            ],
          ),
          href,
        };
      }
      values = {
        target_model_version_id: version.id,
        target_unit_id: unit.id,
        target_assessment_type: type,
        target_assessment_scope_type: x.scopeType,
        target_lead_assessor_membership_id:
          type === "formal" ? c.membershipId : null,
      };
      add("Framework", b.framework(version.id));
      add("Assessment type", type);
      add("Unit", unit.name);
      add("Scope", x.scopeType!);
      add("Site", b.site.name);
      add("Lead assessor", type === "formal" ? "You" : "Not applicable");
      add("Result", "In progress");
      warning = x.warning;
    } else {
      const found = candidates(
        b,
        refs,
        names,
        itemNames,
        cardTexts,
        resolveNames,
      );
      if (found.length !== 1) {
        const choices = choose(found.length ? found : b.assessments, b.label);
        if (!choices.length)
          return {
            ...fail("Open Maturity assessments to select a record."),
            href,
          };
        return question(
          "maturity_target",
          "Which Maturity assessment should I use?",
          choices,
        );
      }
      const a = found[0]!;
      href = root + "/" + a.id;
      const label = b.label(a);
      const target = data.target;
      const allRefs = resolveNames(refs, cardTexts);
      const pickedAssessment =
        texts.some((t) => exact(t, label) || exact(t, shortLabel(label))) ||
        [label, shortLabel(label)].some((n) =>
          allRefs.has(normalizeLiteralName(n)),
        );
      if (
        target &&
        !pickedAssessment &&
        !exact(target, label) &&
        !exact(target, shortLabel(label))
      ) {
        const byTarget = candidates(
          b,
          [target],
          names,
          itemNames,
          new Set(),
          resolveNames,
        );
        requireValid(
          byTarget.includes(a) &&
            ((typeOfRequest([target]) &&
              /^(?:self|formal)(?:[ -](?:maturity )?assessment)?$/i.test(
                target.trim(),
              )) ||
              resolveNames([target]).size),
          "Confirm the assessment name.",
        );
      }
      requireValid(
        pickedAssessment ||
          typeOfRequest(refs.map((t) => withoutItemNames(t, itemNames))) ||
          refs.some((t) => exact(t, label) || exact(t, shortLabel(label))) ||
          [...allRefs].some((n) =>
            [...b.names, ...b.unitNames].some((m) => literalRef(n, m)),
          ),
        "Specify the assessment type, framework or unit.",
      );
      if (a.status !== "in_progress")
        return {
          ...fail(
            "This assessment is " +
              visible(a.status.replaceAll("_", " ")) +
              ". Open the assessment page.",
          ),
          href,
        };
      if (op === complete && a.assessment_type === "formal")
        return question(
          "maturity_action",
          "A formal assessment must be submitted for review. Submit the formal assessment?",
          options("Submit formal assessment", "Cancel"),
        );
      if (op === submit && a.assessment_type === "self")
        return question(
          "maturity_action",
          "Complete the self-assessment instead?",
          options("Complete self-assessment", "Cancel"),
        );
      x = await state(
        c,
        b,
        a.model_version_id,
        a.unit_id,
        a.assessment_type,
        a.id,
      );
      gate(x, op);
      add("Assessment", label);
      values = { target_assessment_id: a.id };
      const s = x.s;
      const selectedLabels = refs.filter(
        (t) => matches(b.assessments, t, b.label).length,
      );
      const mentioned = resolveNames(
        refs.filter((t) => !selectedLabels.includes(t)),
        cardTexts,
      );
      const named = (n: string) =>
        mentioned.has(normalizeLiteralName(n)) ||
        texts.some(
          (t) =>
            !!normalizeLiteralName(t) &&
            normalizeLiteralName(t) === normalizeLiteralName(shortLabel(n)),
        );
      const criteria = s.cs.filter((r) => named(r.name));
      const pillars = s.ps.filter((r) => named(r.name));
      const byLabel = s.qs.filter(
        (q) =>
          texts.some((t) =>
            [s.qLabel(q), shortLabel(s.qLabel(q))].some(
              (label) =>
                !!normalizeLiteralName(t) &&
                normalizeLiteralName(t) === normalizeLiteralName(label),
            ),
          ) ||
          named(s.qLabel(q)) ||
          named(shortLabel(s.qLabel(q))),
      );
      const qs = byLabel.length ? byLabel : s.qs.filter((q) => named(q.prompt));
      if (op === answer || op === note || op === action) {
        const kind =
          op !== note
            ? null
            : /\bcriterion\s+(note|comment)|(?:note|comment).*criterion\b/i.test(
                  request,
                ) || texts.some((t) => exact(t, "criterion"))
              ? "criterion"
              : /\bquestion\s+(note|comment)|(?:note|comment).*question\b/i.test(
                    request,
                  ) || texts.some((t) => exact(t, "question"))
                ? "question"
                : null;
        if (
          op === note &&
          (!kind || (data.note_kind && data.note_kind !== kind))
        )
          return question(
            "maturity_note_kind",
            "Which kind of Maturity note?",
            options("Criterion", "Question"),
          );
        const qname =
          op === note
            ? kind === "question"
              ? data.item
              : null
            : data.question;
        const cname =
          op === note
            ? kind === "criterion"
              ? data.item
              : null
            : data.criterion;
        const criterionNames = s.cs.flatMap((r) => [
          r.name,
          shortLabel(r.name),
        ]);
        const modelCriterion = proposedName(cname, criterionNames);
        const questionNames = [
          ...s.names,
          ...s.qs.map((q) => shortLabel(q.prompt)),
          ...criterionNames,
        ];
        const modelQuestion = proposedName(qname, questionNames);
        const modelPillar = proposedName(
          data.pillar ?? null,
          s.ps.map((r) => r.name),
        );
        const cs = criteria.filter(
          (r) =>
            !cname ||
            (!!modelCriterion &&
              [r.name, shortLabel(r.name)].some((n) =>
                literalRef(modelCriterion, n),
              )),
        );
        const selectedQuestions = qs.length
          ? qs
          : cs.length === 1 && (op === answer || kind === "question")
            ? s.qs.filter((q) => s.forQuestion(q.id).includes(cs[0]!))
            : [];
        const matching = selectedQuestions.filter(
          (q) =>
            !qname ||
            [
              q.prompt,
              s.qLabel(q),
              ...s.forQuestion(q.id).map((r) => r.name),
            ].some(
              (n) =>
                !!modelQuestion &&
                [n, shortLabel(n)].some((v) => literalRef(modelQuestion, v)),
            ),
        );
        const needsQ =
          op === answer ||
          kind === "question" ||
          (op === action && (!!qname || qs.length > 0));
        if (
          needsQ &&
          (matching.length !== 1 ||
            qs.length > 1 ||
            (selectedQuestions.length > 1 && !qs.length))
        )
          return question(
            op === note ? "maturity_note_item" : "maturity_question",
            "Which Maturity question?",
            choose(
              selectedQuestions.length ? selectedQuestions : s.qs,
              s.qLabel,
            ),
          );
        const q = needsQ ? matching[0] : undefined;
        const linked = q ? s.forQuestion(q.id) : s.cs;
        const possible = linked.filter(
          (r) =>
            (criteria.length || cname ? cs.includes(r) : !!q) &&
            (!pillars.length || pillars.includes(s.pillar(r.id))) &&
            (!data.pillar ||
              (!!modelPillar &&
                literalRef(modelPillar, s.pillar(r.id).name) &&
                named(data.pillar))),
        );
        if (
          !possible.length ||
          criteria.length > 1 ||
          pillars.length > 1 ||
          (op === action && possible.length !== 1)
        )
          return question(
            op === action ? "maturity_action_link" : "maturity_note_item",
            "Choose a linked Maturity criterion.",
            choose(linked, (r) => r.name),
          );
        const r = possible[0]!,
          pillar = s.pillar(r.id);
        add("Pillar", pillar.name);
        add("Criterion", r.name);
        if (q) add("Question", q.prompt);
        if (p.type === "maturity.upsert_maturity_assessment_answer" && q) {
          const d = p.maturity_answer_upsert;
          const na = !!d.not_applicable;
          let v =
            na && /^(?:n\/a|not applicable)$/i.test(d.answer ?? "")
              ? null
              : d.answer;
          if (q.question_type.endsWith("_text"))
            v = retainExplicitContent(texts, v, 4000) ?? null;
          const prompt =
            q.question_type === "yes_no"
              ? yesPrompt
              : /_text$/.test(q.question_type)
                ? textPrompt
                : "Which Maturity value should I save?";
          const content = texts.map((t) => {
            let body = t;
            for (const n of [
              label,
              s.qLabel(q),
              shortLabel(s.qLabel(q)),
              q.prompt,
              r.name,
              pillar.name,
              ...aliases(b, s.v),
              x.u.name,
            ].sort((a, b) => b.length - a.length)) {
              body = body.replace(new RegExp(safeContent(n), "i"), " ");
            }
            return body.trim();
          });
          if (
            v &&
            ["number", "score"].includes(q.question_type) &&
            /^[+-]?[\d.]+$/.test(v)
          ) {
            const explicit = content.some((t) =>
              new RegExp(
                "(?:^|(?:\\b(?:to|with|as|score|answer|level|value)\\s*|[:=])\\s*)" +
                  safeContent(v!) +
                  "(?![\\d.]|\\w)",
                "i",
              ).test(trimRequestPoliteness(t)),
            );
            if (!explicit) return question("maturity_answer", prompt);
          }
          if (
            content.some(bareNo) &&
            !["yes_no", "short_text", "long_text"].includes(q.question_type)
          )
            return fail(cancelMessage);
          if (
            q.question_type.endsWith("_text") &&
            content.some(bareNo) &&
            !content.some((t) => /save ["“]no["”]/i.test(t))
          )
            return question(
              "maturity_confirmation",
              'Save "No" as the text or cancel this request?',
              options('Save "No"', "Cancel"),
            );
          const hasNa = content.some((t) =>
            /\b(?:n\/a|not applicable)\b/i.test(t),
          );
          if (
            na !== hasNa ||
            (!na &&
              (!v ||
                !(q.question_type.endsWith("_text")
                  ? supplied(content, v)
                  : content.some(
                      (t) =>
                        contains(t, v!) ||
                        exact(t, v!) ||
                        contains(trimRequestPoliteness(t), v!),
                    ))))
          )
            return question(
              "maturity_answer",
              prompt,
              q.question_type === "yes_no"
                ? options("Yes", "No")
                : q.question_type === "score"
                  ? choose(s.levels, (l) => scoreLabel(s, l.level_number))
                  : [],
            );
          if (q.question_type === "score" && !na) {
            const levels = s.levels.map((l) => ({
              id: String(l.level_number),
              name: l.name,
              aliases: [
                String(l.level_number),
                "level " + l.level_number,
                l.level_number + " " + l.name,
                "level " + l.level_number + " " + l.name,
              ],
            }));
            const suppliedSlots = [
              ...content.slice(1),
              ...Array.from(
                (content[0] || "").matchAll(
                  /(?:\b(?:to|as|with|answer|score|value)\s+|[:=]\s*)(?=\S)/gi,
                ),
                (m) =>
                  (content[0] || "")
                    .slice(m.index + m[0].length)
                    .replace(/\s+based on the 5s audit$/i, ""),
              ),
            ];
            const level = resolveRequestName(v, null, levels);
            requireValid(
              level &&
                suppliedSlots.some(
                  (slot) =>
                    resolveRequestName(slot, v, levels)?.id === level.id,
                ),
              "Use one exact framework level.",
            );
            v = level!.id;
          }
          const next = maturityValue(s, q, v, na);
          const old = x.answers.find((y) => y.question_id === q.id);
          requireValid(
            !old || !same(answerValues(old), next),
            "This answer is already saved.",
          );
          original = old ? { id: old.id, updated_at: old.updated_at } : null;
          change("Answer", display(s, answerValues(old)), display(s, next));
          values = {
            ...values,
            target_question_id: q.id,
            ...next,
            target_json_value: null,
          };
        } else if (p.type === "maturity.upsert_maturity_assessment_note") {
          if (
            texts.some(bareNo) &&
            !texts.some((t) => /save ["“]no["”]/i.test(t))
          )
            return question(
              "maturity_confirmation",
              'Save "No" as the text or cancel this request?',
              options('Save "No"', "Cancel"),
            );
          const v = data.note ?? null;
          if (!v || !supplied(texts, v))
            return question("maturity_note_text", notePrompt);
          const old = q
            ? x.qn.find((n) => n.question_id === q.id)
            : x.cn.find((n) => n.criterion_id === r.id);
          requireValid(old?.comment_text !== v, "This note is already saved.");
          original = old ? { id: old.id, updated_at: old.updated_at } : null;
          add("Note kind", kind!);
          change("Note", old?.comment_text || "No note", v);
          if (old) warning = "This replaces the existing note.";
          values = {
            ...values,
            ...(q
              ? { target_question_id: q.id }
              : { target_criterion_id: r.id }),
            target_comment_text: v,
          };
        } else if (p.type === "maturity.create_maturity_action") {
          const d = {
            ...p.maturity_action_create,
            title: data.title ?? null,
            description: data.description ?? null,
          };
          const priorities = ["low", "normal", "high", "urgent"].filter(
            (priority) => refs.some((t) => contains(t, priority)),
          );
          if (
            priorities.some((priority) => priority !== (d.priority ?? "normal"))
          )
            return question(
              "maturity_confirmation",
              "Confirm the priority for this action.",
              options("Low", "Normal", "High", "Urgent"),
            );
          if (
            /\b(assign\w*|owned by|owner)\b/i.test(request) &&
            texts.at(-1) !== "Create unassigned"
          )
            return {
              ...question(
                "maturity_confirmation",
                "Maturity actions are unassigned. Create unassigned or open the assessment?",
                options("Create unassigned", "Cancel"),
              ),
              href,
            };
          if (
            !d.title ||
            !supplied(texts, d.title) ||
            [r.name, q?.prompt].some(
              (n) => n === d.title && !texts.some((t) => exact(t, d.title!)),
            )
          )
            return question(
              "maturity_action_title",
              "What is the Maturity action title?",
            );
          if (
            (d.description && !supplied(texts, d.description)) ||
            (d.priority &&
              d.priority !== "normal" &&
              !refs.some((t) => contains(t, d.priority!)))
          )
            return question(
              "maturity_confirmation",
              "Please confirm the action description and priority or leave them blank.",
            );
          if (
            (d.due_date &&
              (!validDate(d.due_date) || !suppliedDate(d.due_date, texts))) ||
            (!d.due_date && /\bdue\b/i.test(request))
          )
            return question(
              "maturity_action_due_date",
              "What date should I use, or leave it blank?",
            );
          const due = d.due_date ? londonNoon(d.due_date) : null;
          if (
            due &&
            due.slice(0, 10) <
              new Date().toLocaleDateString("sv-SE", {
                timeZone: "Europe/London",
              })
          )
            warning = "This due date is in the past.";
          const dup = x.actions.find(
            (y) =>
              exact(y.title, d.title!) &&
              x.contexts.some(
                (z) =>
                  z.action_id === y.id &&
                  z.criterion_id === r.id &&
                  z.question_id === (q?.id ?? null),
              ),
          );
          if (dup)
            return {
              ...fail("This action already exists."),
              href: "/platform/actions/" + dup.id,
            };
          values = {
            ...values,
            target_title: d.title,
            target_description: d.description,
            target_priority: d.priority || "normal",
            target_due_at: due,
            target_pillar_id: pillar.id,
            target_criterion_id: r.id,
            target_question_id: q?.id ?? null,
          };
          add("Title", d.title);
          add("Description", d.description || "None");
          add("Priority", d.priority || "normal");
          add("Due date", d.due_date || "No due date");
          if (!q) add("Question", "Whole criterion");
          add("Assignee", "Unassigned");
        } else throw new ScheduleRefusal(unverifiable);
      } else {
        const ready = readiness(s, x.answers);
        change(
          "Status",
          "In progress",
          op === complete ? "Completed" : "Submitted",
        );
        add(
          "Answered",
          s.qs.length - ready.missing.length + " of " + s.qs.length,
        );
        add("N/A", String(x.answers.filter((y) => y.is_not_applicable).length));
        add("Unanswered optional", String(ready.missing.length));
        add("Notes", String(x.cn.length + x.qn.length));
        add("Actions", String(x.contexts.length));
        if (op === submit)
          add(
            "Lead assessor",
            a.lead_assessor_membership_id === c.membershipId
              ? "You"
              : "See assessment",
          );
        warning =
          op === complete
            ? "This will complete the self-assessment and calculate its scores. Completed self-assessments cannot be edited. This does not publish an official result." +
              (!ready.scored ? " No overall score will be saved." : "")
            : "This will submit the formal assessment for review. You will not be able to edit it unless a reviewer returns it for correction. Submitting does not approve or publish the result.";
      }
    }
    const plan: LeanMaturityPlan = {
      operation: op,
      siteId: b.site.id,
      unitId: x.u.id,
      modelId: x.s.model.id,
      versionId: x.s.v.id,
      assessmentId: x.a?.id ?? null,
      assessmentType:
        x.a?.assessment_type ?? String(values.target_assessment_type),
      submissionId: x.a?.submission_id ?? null,
      preparedAt: Date.now(),
      values,
      snapshotHash: x.hash,
      identity: identity(x),
      original,
      existingIds:
        op === start
          ? x.existing.map((a) => a.id)
          : op === action
            ? x.contexts.map((y) => y.action_id)
            : x.transitions.map((t) => t.id),
      label: visible(x.a ? b.label(x.a) : b.framework(x.s.v.id)),
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This assessment is too large to approve in chat. Open the assessment page.",
    );
    return {
      ok: true as const,
      leanMaturityPlan: plan,
      preview: {
        title: title[op],
        target: "Lean Maturity",
        changes,
        ...(warning ? { note: warning } : {}),
      },
    };
  } catch (e) {
    return { ...exception(e), href };
  }
}

const uncertain =
  "I couldn't verify the change. Check the assessment before trying again.";
const locks = new Set<string>();
const attempts = new Map<
  string,
  { expires: number; invalid: boolean; expected?: string }
>();
function mapError(e: unknown) {
  const { code, message } = e as { code?: string; message?: string };
  if (/trial|read.only/i.test(message || "")) return "This trial is read-only.";
  if (code === "42501") return denied;
  if (code === "55000") {
    if (/required/i.test(message || ""))
      return "Answer every required question first.";
    if (/scope/i.test(message || ""))
      return "The assessment scope is disabled or inapplicable.";
    if (/published|archived/i.test(message || ""))
      return "Choose a published, non-archived framework.";
    return "The assessment is no longer in progress or editable.";
  }
  if (code === "P0002" || code === "23503") return unverifiable;
  if (code === "23505")
    return "This record already exists. Check the assessment.";
  if (["23502", "23514", "22023"].includes(code || ""))
    return "Check the answer, note or action values on the assessment page.";
  return uncertain;
}
function rpcWrite(c: LeanMaturityContext, p: LeanMaturityPlan) {
  const rpc =
    p.operation !== note
      ? p.operation
      : p.values.target_question_id
        ? "upsert_maturity_assessment_question_note"
        : "upsert_maturity_assessment_criterion_note";
  return c.supabase.rpc(
    rpc,
    p.values as Database["public"]["Functions"][typeof rpc]["Args"],
  );
}
function recover(c: Context, p: LeanMaturityPlan, x: State) {
  const v = p.values;
  const fresh = (t: string | null) => !!t && Date.parse(t) >= p.preparedAt;
  const changed = (y: {
    id: string;
    updated_at: string;
    created_at: string;
  }) =>
    p.original
      ? y.id === p.original.id &&
        y.updated_at !== p.original.updated_at &&
        fresh(y.updated_at)
      : fresh(y.created_at);
  const mine = (y: { created_by_membership_id: string }) =>
    y.created_by_membership_id === c.membershipId;
  const isNew = (id: string) => !p.existingIds.includes(id);
  switch (p.operation) {
    case start:
      return one(
        x.existing.filter(
          (a) =>
            isNew(a.id) &&
            a.model_version_id === p.versionId &&
            a.site_unit_id === p.siteId &&
            a.assessment_scope_type === v.target_assessment_scope_type &&
            a.lead_assessor_membership_id ===
              v.target_lead_assessor_membership_id &&
            mine(a) &&
            fresh(a.started_at),
        ),
        uncertain,
      ).id;
    case answer:
      return one(
        x.answers.filter(
          (a) =>
            changed(a) &&
            a.question_id === v.target_question_id &&
            Object.entries(answerValues(a)).every(
              ([k, value]) => value === v[k],
            ),
        ),
        uncertain,
      ).id;
    case note:
      return one(
        [...x.qn, ...x.cn].filter(
          (n) =>
            changed(n) &&
            (p.original || mine(n)) &&
            n.comment_text === v.target_comment_text &&
            ("question_id" in n
              ? n.question_id === v.target_question_id
              : n.criterion_id === v.target_criterion_id),
        ),
        uncertain,
      ).id;
    case action:
      return one(
        x.actions.filter(
          (a) =>
            isNew(a.id) &&
            mine(a) &&
            fresh(a.created_at) &&
            a.site_unit_id === p.siteId &&
            a.title === v.target_title &&
            a.description === v.target_description &&
            a.priority === v.target_priority &&
            (a.due_at === v.target_due_at ||
              (!!a.due_at &&
                typeof v.target_due_at === "string" &&
                Date.parse(a.due_at) === Date.parse(v.target_due_at))) &&
            x.contexts.some(
              (y) =>
                y.action_id === a.id &&
                y.pillar_id === v.target_pillar_id &&
                y.criterion_id === v.target_criterion_id &&
                y.question_id === v.target_question_id,
            ),
        ),
        uncertain,
      ).id;
    default: {
      const a = x.a;
      const self = p.operation === complete;
      requireValid(
        a &&
          a.assessment_type === (self ? "self" : "formal") &&
          a.status === (self ? "completed" : "submitted") &&
          fresh(self ? a.completed_at : a.submitted_at) &&
          x.data?.sub.status === (self ? "completed" : "draft"),
        uncertain,
      );
      one(
        x.transitions.filter(
          (t) =>
            isNew(t.id) &&
            t.from_status === "in_progress" &&
            t.to_status === a.status &&
            t.actor_membership_id === c.membershipId &&
            fresh(t.created_at),
        ),
        uncertain,
      );
      return a.id;
    }
  }
}
async function reread(
  c: LeanMaturityContext,
  p: LeanMaturityPlan,
  loaded?: Catalog,
) {
  const b = loaded ?? (await catalog(c, p.operation));
  requireValid(b.site.id === p.siteId && operation(c) === p.operation, stale);
  const x = await state(
    c,
    b,
    p.versionId,
    p.unitId,
    p.assessmentType,
    p.assessmentId,
  );
  requireValid(identity(x) === p.identity, stale);
  return { b, x };
}
async function displayResult(
  c: Context,
  p: LeanMaturityPlan,
  { b, x }: Awaited<ReturnType<typeof reread>>,
  id: string,
) {
  const a = x.a ?? one(x.existing.filter((y) => y.id === id));
  await readable(c, a);
  const completionSummary =
    p.operation === complete ? (await scores(c, a, x.s, true)).text : null;
  return {
    ok: true as const,
    id,
    label: visible(b.label(a)) || "Maturity assessment",
    completionSummary,
    href: root + "/" + a.id,
  };
}
export async function validateLeanMaturityReceipt(
  c: LeanMaturityContext,
  p: LeanMaturityPlan,
  id: string,
) {
  try {
    const b = await catalog(c, p.operation);
    requireValid(b.site.id === p.siteId && operation(c) === p.operation, stale);
    const assessmentId = p.assessmentId ?? id;
    if (!b.assessments.some((a) => a.id === assessmentId)) {
      requireValid(
        await unitOrSelf(
          c,
          "maturity.assess." + p.assessmentType,
          b.unit(p.unitId).id,
        ),
        denied,
      );
      if (p.operation === action)
        requireValid(
          (await scoped("actions.create", p.unitId)) &&
            (await unitOrSelf(c, "actions.read", p.unitId)),
          denied,
        );
      if (needsAnswers(p.operation)) {
        const sub = one(
          await rows(c, "template_submissions", { id: p.submissionId! }),
          hidden,
        );
        requireValid(
          await scoped("submissions.read", null, sub.created_by_membership_id),
          hidden,
        );
      }
      return {
        ok: true as const,
        id,
        label: "Maturity assessment",
        href: root,
        completionSummary: null,
        warning: "Open Maturity assessments to check the saved record.",
      };
    }
    const snapshot = await reread(c, p, b);
    return await displayResult(c, p, snapshot, id);
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceLeanMaturity(
  c: LeanMaturityContext,
  p: LeanMaturityPlan,
  token: string,
) {
  const lock = JSON.stringify([
    c.organisationId,
    p.assessmentId ?? [p.modelId, p.unitId, p.assessmentType],
  ]);
  if (locks.has(lock)) return fail("This assessment is being saved.");
  locks.add(lock);
  try {
    for (const [key, v] of attempts)
      if (v.expires < Date.now()) attempts.delete(key);
    const key = snapshotHash(token);
    const previous = attempts.get(key);
    let snapshot = await reread(c, p);
    if (previous) {
      requireValid(!previous.invalid, uncertain);
      const id = recover(c, p, snapshot.x);
      requireValid(!previous.expected || id === previous.expected, uncertain);
      return {
        ...(await displayResult(c, p, snapshot, id)),
        alreadyCreated: true as const,
      };
    }
    gate(snapshot.x, p.operation);
    requireValid(snapshot.x.hash === p.snapshotHash, stale);
    const attempt: { expires: number; invalid: boolean; expected?: string } = {
      expires: Date.now() + 31 * 60000,
      invalid: false,
    };
    attempts.set(key, attempt);
    let error: unknown;
    try {
      const r = await rpcWrite(c, p);
      error = r.error;
      if (!error) {
        const lifecycle = p.operation === complete || p.operation === submit;
        if (
          lifecycle
            ? r.data !== true
            : !z.string().uuid().safeParse(r.data).success
        ) {
          attempt.invalid = true;
          return fail(uncertain);
        }
        attempt.expected = lifecycle ? p.assessmentId! : String(r.data);
      }
    } catch (e) {
      error = e;
    }
    if (error && mapError(error) !== uncertain) {
      attempt.invalid = true;
      return fail(mapError(error));
    }
    try {
      snapshot = await reread(c, p);
      const id = recover(c, p, snapshot.x);
      requireValid(!attempt.expected || attempt.expected === id, uncertain);
      return await displayResult(c, p, snapshot, id);
    } catch {
      return fail(uncertain);
    }
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}

export async function checkMaturityAccess(c: Context) {
  try {
    await scope(c);
    return null;
  } catch (e) {
    return exception(e).message;
  }
}
