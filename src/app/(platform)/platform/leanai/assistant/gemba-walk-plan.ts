import "server-only";
import { createHash, randomUUID } from "node:crypto";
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
  GEMBA_OBSERVATION_TYPES,
  formatGembaObservationType,
  countGembaObservationsByType,
} from "@/modules/operational/gemba-display";
import {
  countUnansweredRequiredGembaPrompts,
  hasUsableGembaPromptAnswer,
} from "@/modules/operational/gemba-walk-completion";
import type {
  WorkspaceGembaWalkProposal,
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

export type GembaWalkContext = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceGembaWalkProposal;
};
type Context = GembaWalkContext;
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
type Walk = Row<"gemba_walks">;
type Definition = Row<"gemba_definitions">;
type Version = Row<"gemba_definition_versions">;
type Unit = Row<"organisation_units">;
type Occurrence = Row<"schedule_occurrences">;
type ScheduleDefinition = Row<"schedule_definitions">;
type Submission = Row<"template_submissions">;
type TemplateVersion = Row<"template_versions">;
type Section = Row<"template_sections">;
type Question = Row<"template_questions">;
type Answer = Row<"template_answers">;
type Observation = Row<"gemba_walk_observations">;
type ActionContext = Row<"gemba_action_context">;
type Evidence = Row<"gemba_evidence_links">;
type Operation =
  | "start_gemba_walk"
  | "upsert_gemba_walk_answer"
  | "create_gemba_observation"
  | "create_gemba_action"
  | "complete_gemba_walk";
type Values = Record<string, string | number | boolean | null>;
type Snapshot = {
  walk: Walk | null;
  definition: Definition;
  version: Version;
  unit: Unit;
  applicable: string[];
  occurrence: Occurrence | null;
  scheduleDefinition: ScheduleDefinition | null;
  submission: Submission | null;
  templateVersion: TemplateVersion | null;
  sections: Section[];
  questions: Question[];
  answers: Answer[];
  observations: Observation[];
  contexts: ActionContext[];
  evidence: Evidence[];
  existingWalks: Walk[];
};
export type GembaWalkPlan = {
  operation: Operation;
  siteId: string;
  walkId: string | null;
  definitionId: string;
  unitId: string;
  preparedAt: number;
  values: Values;
  snapshot: Omit<Snapshot, "existingWalks" | "observations" | "contexts"> & {
    existingWalks: { id: string }[];
    observations: { id: string }[];
    contexts: { id: string }[];
  };
  snapshotHash: string;
};
const operation = (c: Context) =>
  c.proposal.type.slice("gemba.".length) as Operation;
const unverifiable =
  "The Gemba walk could not be verified safely. Open the walk page before trying again.";
const denied = "You do not have permission for this Gemba walk operation.";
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
function snapshotHash(s: Snapshot) {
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
          id: "gemba_walk_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
// Use the same normalised, collision-safe labels for display and selection.
function namedCatalogue<T>(
  all: T[],
  label: (r: T) => string,
  aliases: (r: T) => string[] = () => [],
) {
  return all.map((item, index) => ({
    id: String(index),
    name: label(item),
    label: shortLabel(label(item)),
    aliases: aliases(item),
    item,
  }));
}
const choose = <T>(all: T[], label: (r: T) => string) =>
  strictNameOptions(namedCatalogue(all, label))
    .slice(0, 6)
    .map(({ label }) => ({ label, value: label }));
function strictSelection<T>(
  slots: string[],
  proposed: string | null | undefined,
  all: T[],
  label: (r: T) => string,
  aliases: (r: T) => string[] = () => [],
  alternatives: string[] = [],
) {
  if (!proposed || !slots.length) return [];
  const catalogue = namedCatalogue(all, label, aliases);
  const selected = resolveRequestName(
    slots[0],
    proposed,
    catalogue,
    alternatives[0],
  );
  return selected &&
    slots.every(
      (slot, index) =>
        resolveRequestName(slot, proposed, catalogue, alternatives[index])
          ?.id === selected.id,
    )
    ? [selected.item]
    : [];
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
    "Choose a specific site before working on a Gemba walk in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. Gemba walks cannot be changed.",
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
  const entitlement = await assertPlanModuleWrite("gemba");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  if (operation(c) === "create_gemba_action") {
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
const scopedWalk = (a: Walk, units: string[]) =>
  a.site_unit_id !== null &&
  units.includes(a.site_unit_id) &&
  units.includes(a.unit_id);
async function walkRows(c: Context, units: string[]) {
  return (await rows(c, "gemba_walks", { site_unit_id: units })).filter((a) =>
    scopedWalk(a, units),
  );
}
async function occurrenceFor(
  c: Context,
  id: string | null,
  definitionId: string,
  unitId: string,
  units: string[],
) {
  if (!id) return { occurrence: null, scheduleDefinition: null };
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
      definition.activity_resource_id === definitionId,
    "The schedule does not belong to this definition and area.",
  );
  return { occurrence, scheduleDefinition: definition };
}
async function snapshotStart(
  c: Context,
  units: string[],
  definitionId: string,
  unitId: string,
  occurrenceId: string | null,
): Promise<Snapshot> {
  const definition = one(
    await rows(c, "gemba_definitions", { id: definitionId }),
  );
  const versions = await rows(c, "gemba_definition_versions", {
    definition_id: definitionId,
  });
  const published = versions
    .filter((v) => v.status === "published")
    .sort((a, b) => b.version_number - a.version_number);
  const version = published[0];
  requireValid(version, "This Gemba definition has no published version.");
  const unit = one(await rows(c, "organisation_units", { id: unitId }));
  requireValid(units.includes(unitId), unverifiable);
  const applicable = (
    await rows(c, "gemba_definition_applicable_units", {
      definition_id: definitionId,
    })
  )
    .map((x) => x.unit_id)
    .sort();
  const existingWalks = (await walkRows(c, units)).filter(
    (a) =>
      (a.unit_id === unitId &&
        versions.some((v) => v.id === a.definition_version_id)) ||
      (!!occurrenceId && a.schedule_occurrence_id === occurrenceId),
  );
  return {
    walk: null,
    definition,
    version,
    unit,
    applicable,
    ...(await occurrenceFor(c, occurrenceId, definitionId, unitId, units)),
    submission: null,
    templateVersion: null,
    sections: [],
    questions: [],
    answers: [],
    observations: [],
    contexts: [],
    evidence: [],
    existingWalks,
  };
}
async function snapshotWalk(
  c: Context,
  units: string[],
  walkId: string,
  op: Operation,
): Promise<Snapshot> {
  const walk = one(await rows(c, "gemba_walks", { id: walkId }));
  requireValid(scopedWalk(walk, units), unverifiable);
  const version = one(
    await rows(c, "gemba_definition_versions", {
      id: walk.definition_version_id,
    }),
  );
  const definition = one(
    await rows(c, "gemba_definitions", { id: version.definition_id }),
  );
  const unit = one(await rows(c, "organisation_units", { id: walk.unit_id }));
  const readSubmission =
    op === "upsert_gemba_walk_answer" || op === "complete_gemba_walk";
  const submission = readSubmission
    ? one(
        await rows(c, "template_submissions", { id: walk.submission_id }),
        "The submission is unreadable. Open the Gemba walk page.",
      )
    : null;
  requireValid(
    !submission ||
      submission.template_version_id === version.template_version_id,
    unverifiable,
  );
  const templateVersion = readSubmission
    ? one(
        await rows(c, "template_versions", { id: version.template_version_id }),
        "The walk template is unreadable. Open the Gemba walk page.",
      )
    : null;
  if (submission)
    requireValid(
      (await currentMemberHasOrganisationScopedPermission(
        "submissions.read",
      )) ||
        (submission.created_by_membership_id === c.membershipId &&
          (await currentMemberHasScopedPermission(
            "submissions.read",
            null,
            c.membershipId,
          ))),
      "The submission answers are unreadable. Open the Gemba walk page.",
    );
  const sections =
    op === "start_gemba_walk"
      ? []
      : await rows(c, "template_sections", {
          template_version_id: version.template_version_id,
        });
  const questions =
    op === "start_gemba_walk"
      ? []
      : await rows(c, "template_questions", {
          template_version_id: version.template_version_id,
        });
  requireValid(
    questions.every((q) => sections.some((s) => s.id === q.section_id)),
    unverifiable,
  );
  const answers = readSubmission
    ? await rows(c, "template_answers", { submission_id: walk.submission_id })
    : [];
  requireValid(
    answers.every((a) => questions.some((q) => q.id === a.question_id)) &&
      new Set(answers.map((a) => a.question_id)).size === answers.length,
    unverifiable,
  );
  const observations =
    op === "upsert_gemba_walk_answer" ||
    op === "create_gemba_observation" ||
    op === "create_gemba_action" ||
    op === "complete_gemba_walk"
      ? await rows(c, "gemba_walk_observations", { walk_id: walkId })
      : [];
  const contexts =
    op === "create_gemba_action" || op === "complete_gemba_walk"
      ? await rows(c, "gemba_action_context", { walk_id: walkId })
      : [];
  const evidence =
    op === "complete_gemba_walk"
      ? await rows(c, "gemba_evidence_links", { walk_id: walkId })
      : [];
  const validLink = (link: {
    section_id: string | null;
    question_id: string | null;
    observation_id?: string | null;
  }) => {
    const q = questions.find((x) => x.id === link.question_id);
    const f = observations.find((x) => x.id === link.observation_id);
    return (
      (!link.section_id || sections.some((x) => x.id === link.section_id)) &&
      (!link.question_id ||
        (!!q && (!link.section_id || q.section_id === link.section_id))) &&
      (!link.observation_id ||
        (!!f &&
          (!link.section_id || link.section_id === f.section_id) &&
          (!link.question_id || link.question_id === f.question_id)))
    );
  };
  requireValid(
    observations.every(validLink) &&
      contexts.every(validLink) &&
      evidence.every(validLink),
    unverifiable,
  );
  const occurrence = await occurrenceFor(
    c,
    walk.schedule_occurrence_id,
    definition.id,
    unit.id,
    units,
  );
  return {
    walk,
    version,
    definition,
    unit,
    applicable: [],
    ...occurrence,
    submission,
    templateVersion,
    sections,
    questions,
    answers,
    observations,
    contexts,
    evidence,
    existingWalks: [],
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
  const leader = s.walk?.leader_membership_id ?? c.membershipId;
  const self = leader === c.membershipId;
  requireValid(
    (await currentMemberHasScopedPermission("gemba.read", s.unit.id)) ||
      (self &&
        (await currentMemberHasScopedPermission(
          "gemba.read",
          null,
          c.membershipId,
        ))) ||
      (await currentMemberHasScopedPermission("gemba.walk.review", s.unit.id)),
    denied,
  );
  requireValid(
    (await currentMemberHasScopedPermission("gemba.walk.perform", s.unit.id)) ||
      (self &&
        (await currentMemberHasScopedPermission(
          "gemba.walk.perform",
          null,
          c.membershipId,
        ))),
    denied,
  );
  if (op !== "start_gemba_walk")
    requireValid(
      await currentMemberHasPermission("gemba.walk.perform"),
      denied,
    );
  if (op === "create_gemba_action") {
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
  if (op === "complete_gemba_walk" || op === "upsert_gemba_walk_answer")
    requireValid(
      await currentMemberHasOrganisationScopedPermission("submissions.create"),
      "Saving or completing a Gemba walk requires organisation-wide submissions.create permission.",
    );
}
function gate(c: Context, s: Snapshot, op: Operation) {
  if (op === "start_gemba_walk") {
    requireValid(s.unit.status === "active", "Choose an active area.");
    requireValid(
      s.definition.archived_at === null,
      "Choose a definition that is not archived.",
    );
    requireValid(
      s.version.status === "published",
      "Choose a published Gemba definition.",
    );
    requireValid(
      standardExecutionIds(
        s.definition.visibility_scope,
        new Set(s.applicable),
        [s.unit.id],
      ).has(s.unit.id),
      "The definition is not applicable to this area.",
    );
    if (s.occurrence)
      requireValid(
        s.occurrence.lifecycle_status === "open" &&
          !s.existingWalks.some(
            (a) => a.schedule_occurrence_id === s.occurrence?.id,
          ),
        "The scheduled occurrence is unavailable or already has an walk.",
      );
  } else {
    requireValid(
      s.walk?.status === "in_progress",
      "Only in-progress Gemba walks can be changed.",
    );
    if (op === "upsert_gemba_walk_answer" || op === "complete_gemba_walk")
      requireValid(
        s.submission?.status === "draft",
        "The walk submission is not a readable draft.",
      );
    if (op === "complete_gemba_walk")
      requireValid(
        countUnansweredRequiredGembaPrompts(s.questions, (id) =>
          s.answers.find((a) => a.question_id === id),
        ) === 0,
        "Answer required prompts before completion: " +
          s.questions
            .filter(
              (q) =>
                q.is_required &&
                !hasUsableGembaPromptAnswer(
                  q,
                  s.answers.find((a) => a.question_id === q.id),
                ),
            )
            .map((q) => visible(q.prompt))
            .join("; "),
      );
    if (op === "complete_gemba_walk" && s.occurrence)
      requireValid(
        s.occurrence.lifecycle_status === "open",
        "The linked scheduled occurrence is unavailable.",
      );
  }
}
const labels = {
  start_gemba_walk: "Start Gemba walk",
  upsert_gemba_walk_answer: "Save Gemba answer",
  create_gemba_observation: "Record Gemba observation",
  create_gemba_action: "Create Gemba action",
  complete_gemba_walk: "Complete Gemba walk",
};
const opOptions = Object.entries(labels).map(([value, label]) => ({
  label,
  value,
}));
type Payload = NonNullable<
  | WorkspaceGembaWalkProposal["gemba_walk_start"]
  | WorkspaceGembaWalkProposal["gemba_answer_upsert"]
  | WorkspaceGembaWalkProposal["gemba_observation_create"]
  | WorkspaceGembaWalkProposal["gemba_action_create"]
  | WorkspaceGembaWalkProposal["gemba_walk_complete"]
>;
function payload(c: Context): Payload {
  const p = c.proposal;
  switch (p.type) {
    case "gemba.start_gemba_walk":
      return p.gemba_walk_start;
    case "gemba.upsert_gemba_walk_answer":
      return p.gemba_answer_upsert;
    case "gemba.create_gemba_observation":
      return p.gemba_observation_create;
    case "gemba.create_gemba_action":
      return p.gemba_action_create;
    case "gemba.complete_gemba_walk":
      return p.gemba_walk_complete;
  }
}
function questionCardAnswers(text: string) {
  return text.startsWith("My answers: ")
    ? text
        .slice(12)
        .split(/; (?=\d+\) )/u)
        .flatMap((p) => {
          const arrow = p.indexOf(" → ");
          return arrow >= 0
            ? [
                {
                  prompt: p.slice(0, arrow).replace(/^\d+\) /u, ""),
                  value: p.slice(arrow + 3),
                },
              ]
            : [];
        })
    : [];
}
function userAnswerTexts(texts: readonly string[]) {
  return texts.flatMap((text) =>
    text.startsWith("My answers: ") ? cardAnswerValues(text) : [text],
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
type NamedIdentifier = {
  id: string;
  name: string;
  definitionIds: Set<string>;
  areaIds: Set<string>;
  walkIds: Set<string>;
};
function identifierCatalogue(
  definitions: Definition[],
  areas: Unit[],
  walks: WalkChoice[] = [],
) {
  const names = new Map<string, NamedIdentifier>();
  const register = (
    label: string,
    kind: "definitionIds" | "areaIds" | "walkIds",
    id: string,
  ) => {
    const k = normalizeStrictName(label);
    if (!k) return;
    let ref = names.get(k);
    if (!ref) {
      ref = {
        id: k,
        name: label,
        definitionIds: new Set(),
        areaIds: new Set(),
        walkIds: new Set(),
      };
      names.set(k, ref);
    }
    ref[kind].add(id);
  };
  for (const definition of definitions) {
    for (const label of [
      definition.display_name,
      shortLabel(definition.display_name),
    ])
      register(label, "definitionIds", definition.id);
  }
  for (const area of areas) {
    for (const label of [area.name, area.code ?? "", shortLabel(area.name)])
      register(label, "areaIds", area.id);
  }
  for (const walk of walks)
    for (const label of walk.aliases) register(label, "walkIds", walk.walk.id);
  return [...names.values()];
}
type Slot =
  | "target"
  | "definition"
  | "area"
  | "schedule"
  | "section"
  | "question"
  | "observation"
  | "assignee";
type Slots = Partial<Record<Slot, string[]>>;

// A colon delimits supplied content only when the rest of that clause is
// that content. Colons inside a catalogue name are still part of the name.
function contentClause(
  text: string,
  content: string | null | undefined,
  separator = ":\\s*",
) {
  if (!content?.trim()) return text;
  const value = escape(content.trim().replace(/\s+/g, " "));
  const expression = new RegExp(
    `(?:${separator})(?:["“]${value}["”]|['‘]${value}['’]|${value})\\.?$`,
    "i",
  );
  const match = expression.exec(text);
  if (match) return text.slice(0, match.index).trimEnd();
  const courteous = trimRequestPoliteness(text);
  const alternate = expression.exec(courteous);
  return alternate ? courteous.slice(0, alternate.index).trimEnd() : text;
}

// Operation grammar captures entire noun slots. Punctuation inside a slot
// belongs to the name, not to a permissive continuation heuristic.
function extractSlots(
  c: Context,
  messages: readonly string[],
  moduleNoun = false,
): Slots {
  const slots: Slots = {};
  const add = (field: Slot, value: string | undefined) => {
    if (value?.trim()) (slots[field] ??= []).push(value.trim());
  };
  const raw = stripRequestLeadingCourtesy(messages[0] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const d = payload(c);
  const op = operation(c);
  if (op === "start_gemba_walk") {
    const areaFirst = matchStrictSlots(
      /\b(?:start|begin|open|do)\b.*?\bwalk\s+(?:in|at)\s+(.*?)\s+(?:using|with)\s+(.*)$/i,
      raw,
    );
    const m =
      matchStrictSlots(/\b(?:using|with)\s+(.*?)\s+(?:in|at)\s+(.*)$/i, raw) ??
      matchStrictSlots(
        /\b(?:start|begin|open|do)\s+(?:(?:a|the|scheduled)\s+)*(.*?)\s+walk\s+(?:in|at)\s+(.*)$/i,
        raw,
      );
    if (areaFirst) {
      add("area", areaFirst[1]);
      add("definition", areaFirst[2]);
    } else if (m) {
      if (!/^(?:gemba|genba)$/i.test(m[1] ?? "")) add("definition", m[1]);
      // A colon is a schedule separator only in an explicitly scheduled start.
      const areaAndSchedule = /\bscheduled\b/i.test(raw)
        ? matchStrictSlots(/^(.*?):(?:\s+(.+))?$/s, m[2] ?? "")
        : null;
      add("area", areaAndSchedule?.[1] ?? m[2]);
      add("schedule", areaAndSchedule?.[2]);
    } else {
      add(
        "definition",
        matchStrictSlots(
          /\b(?:using|with)\s+(.*?)\s+(?:in|at)\s*$/i,
          raw,
        )?.[1] ?? matchStrictSlots(/\b(?:using|with)\s+(.*)$/i, raw)?.[1],
      );
      add("area", matchStrictSlots(/\b(?:in|at)\s+(.*)$/i, raw)?.[1]);
    }
    // A blank definition on a card continuation leaves the preposition alone.
    if (!m && /\b(?:using|with)\s+(?:in|at)\s+/i.test(raw)) {
      delete slots.definition;
    }
  } else {
    const head =
      op === "create_gemba_observation" && "observation" in d
        ? contentClause(raw, d.observation)
        : op === "complete_gemba_walk" && "summary" in d
          ? contentClause(raw, d.summary, ":\\s*|\\s+with summary\\s+")
          : raw;
    const walk =
      (op === "upsert_gemba_walk_answer"
        ? matchStrictSlots(
            /\bquestion\s+(?:in|on)\s+(?:the\s+)?(.*?)\s+(?:gemba\s+|genba\s+)?walks?\b/i,
            raw,
          )
        : null) ??
      matchStrictSlots(
        /\b(?:in|on)\s+(?:the\s+)?(.*?)\s+(?:gemba\s+|genba\s+)?walks?\b/i,
        raw,
      );
    const completion = matchStrictSlots(
      moduleNoun
        ? /\b(?:complete|finish|submit|finalise|finalize)\s+(?:the\s+)?(.*?)\s+(?:(?:gemba|genba)\s+)?(?:walks?|one)(?=\s+(?:in|at|for)\s+|[.!?]?$)/i
        : /\b(?:complete|finish|submit|finalise|finalize)\s+(?:the\s+)?(.*?)\s+(?:walks?|one)(?=\s+(?:in|at|for)\s+|[.!?]?$)/i,
      head,
    );
    // Preserve the literal name first, with a separate grammar for the compound module noun.
    const completionArea = matchStrictSlots(
      /\b(?:complete|finish|submit|finalise|finalize)\s+(?:the\s+)?(?:gemba|genba)\s+walk\s+(?:in|at|for)\s+(.*)$/i,
      head,
    );
    const match = op === "complete_gemba_walk" ? completion : walk;
    if (completionArea && op === "complete_gemba_walk")
      add("target", completionArea[1]);
    else if (match) {
      if (!(
        op === "complete_gemba_walk" &&
        /^the$/i.test(match[1] ?? "") &&
        /\b(?:complete|finish|submit|finalise|finalize) the walk\b/i.test(raw)
      ))
        add("target", match[1]);
      const after = head.slice(match.index + match[0].length);
      if (op === "complete_gemba_walk")
        add(
          "target",
          matchStrictSlots(/^\s+(?:in|at|for)\s+(.*)$/i, after)?.[1],
        );
      if (op === "upsert_gemba_walk_answer")
        add("question", matchStrictSlots(/^\s+(.+?)\s+with\s+/i, after)?.[1]);
      add(
        "section",
        matchStrictSlots(
          op === "create_gemba_observation"
            ? /^\s+under\s+(.*?)(?=\s+for\s+|$)/i
            : /^\s+under\s+(.*?)(?=\s+for\s+|:\s|$)/i,
          after,
        )?.[1],
      );
      add(
        "question",
        matchStrictSlots(
          op === "create_gemba_observation"
            ? /^\s+(?:under\s+.+?\s+)?for\s+(.*)$/i
            : /^\s+(?:under\s+.+?\s+)?for\s+(.*?)(?=:\s|$)/i,
          after,
        )?.[1],
      );
      add(
        "observation",
        matchStrictSlots(
          /^\s+linked to\s+(?:the observation\s+)?(.*?)(?=,\s+assigned to\s+|:\s|$)/i,
          after,
        )?.[1],
      );
    } else if (op === "complete_gemba_walk") {
      const noun = matchStrictSlots(
        /\b(?:complete|finish|submit|finalise|finalize)\s+(?:the\s+)?(.*)$/i,
        head,
      )?.[1];
      if (noun && !/^(?:gemba\s+)?(?:walks?|one)(?:\s+(?:in|at))?$/i.test(noun))
        add("target", noun);
    }
    if (op === "upsert_gemba_walk_answer") {
      const before = (matchStrictSlots(
        /\b(?:answer|score|mark|set|change|update|record|save)\s+(?:(?:the\s+)?answer\s+for\s+)?(?:the\s+)?(.*?)\s+question\s+in\s+/i,
        raw,
      ) ??
        matchStrictSlots(
          /\b(?:answer|score|mark|set|change|update|record|save)\s+(?:(?:the\s+)?answer\s+for\s+)?(?:the\s+)?(.*?)\s+in\s+/i,
          raw,
        ))?.[1];
      if (before && !slots.question?.length && !/^question$/i.test(before))
        add("question", before);
    }
    if (op === "create_gemba_action") {
      const assigned = matchStrictSlots(
        /\bassigned to\s+(.*?)(?=\s+and due\s+|,\s+titled\s+|$)/i,
        raw,
      )?.[1];
      add("assignee", assigned);
      if (!assigned && "title" in d && d.title) {
        // The compact action grammar is "…: title; owner; due date".
        const payloadFields = raw.split(/:\s+/).at(-1)?.split(/;\s*/);
        if (
          payloadFields &&
          payloadFields.length >= 3 &&
          normalizeStrictName(payloadFields[0] ?? "") ===
            normalizeStrictName(d.title)
        )
          add("assignee", payloadFields.slice(1, -1).join("; "));
      }
    }
  }
  // Card selections are whole answer values. Generated prompt wording can
  // identify the slot but cannot itself ground any selected name.
  for (const message of messages.slice(1)) {
    const cardSlots: Slots = {};
    for (const { prompt, value } of questionCardAnswers(message)) {
      const field = /(?:gemba_walk_definition|which .*definition)/i.test(prompt)
        ? "definition"
        : /(?:gemba_walk_area|which .*area)/i.test(prompt)
          ? "area"
          : /(?:gemba_walk_schedule|which .*scheduled occurrence)/i.test(prompt)
            ? "schedule"
            : /(?:gemba_walk_target|which .*walk\?)/i.test(prompt)
              ? "target"
              : /(?:which category|which section)/i.test(prompt)
                ? "section"
                : /(?:gemba_walk_question|which .*question)/i.test(prompt)
                  ? "question"
                  : /(?:gemba_action_assignee|who should own)/i.test(prompt)
                    ? "assignee"
                    : /(?:gemba_action_link|which observation)/i.test(prompt)
                      ? "observation"
                      : undefined;
      if (field && value.trim()) (cardSlots[field] ??= []).push(value.trim());
    }
    // An explicit card selection is a correction to the earlier reference.
    // Multiple conflicting answers in the same card remain ambiguous.
    Object.assign(slots, cardSlots);
  }
  // A typed reply can exactly identify a slot when there is no matching
  // card field (or a generic card prompt was used).
  for (const field of [
    "target",
    "definition",
    "area",
    "schedule",
    "section",
    "question",
    "observation",
    "assignee",
  ] as const) {
    if (slots[field]?.length || !(field in d)) continue;
    const proposed = (d as Record<string, unknown>)[field];
    if (typeof proposed !== "string") continue;
    const replies = userAnswerTexts(messages.slice(1));
    const exact = replies.filter(
      (reply) =>
        !!resolveRequestName(reply, proposed, [{ id: "name", name: proposed }]),
    );
    if (exact.length) slots[field] = exact;
  }
  return slots;
}
const normalizeContent = (s: string) =>
  normal(s).replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
function contents(c: Context) {
  return Object.entries(payload(c))
    .filter(
      ([k]) =>
        ![
          "target",
          "definition",
          "area",
          "schedule",
          "section",
          "question",
          ...(operation(c) === "create_gemba_action" ? ["observation"] : []),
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
  let value = stripRequestLeadingCourtesy(text)
    .split(/\r?\n/u)
    .map(normal)
    .join("\n");
  for (const content of contents(c).sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(
      "(\\b(?:to|with summary|with|as|saying|because|since|titled|called|summary)\\s+|:\\s*|[\u0022“])" +
        escape(normal(content)) +
        "(?=$|[\\s.,;!?\u0022”])",
      "gu",
    );
    value = value.replace(pattern, "$1[content]");
  }
  value = value.replace(
    /["“]([^"”]*)["”]|(?<![\p{L}\p{N}])'([^'\n]*)'(?![\p{L}\p{N}])/gu,
    "[content]",
  );
  return value
    .split(/(?<=[.!?])\s+|\n+/u)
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
type WalkChoice = {
  walk: Walk;
  definition: Definition;
  version: Version;
  unit: Unit;
  label: string;
  aliases: string[];
};
function classify(
  c: Context,
  text: string,
  existing: WalkChoice[],
): Operation[] | null {
  const ops = new Set<Operation>();
  const slots = extractSlots(c, [text]);
  const selectorText = Object.values(slots)
    .flat()
    .sort((a, b) => b.length - a.length)
    .reduce(
      (request, slot) => request.replace(slot, "[selector]"),
      text.replace(/[^\S\r\n]+/g, " "),
    );
  for (const request of requestingParts(c, selectorText)) {
    if (isWithdrawn(request) || negated.test(request)) return null;
    if (!requestStart.test(request)) continue;
    if (
      /\b(?:5s|5\s+s|five\s+s)\b|\b(?:schedule|publish|cancel)\s+(?:a|the)?\s*(?:gemba|genba)?\s*(?:definition|walk)\b/i.test(
        request,
      )
    )
      return [];
    const context =
      /\b(?:gemba|genba|walks?)\b/i.test(request) ||
      /\b(?:gemba|genba)\s+walks?\b/i.test(text) ||
      !!resolveRequestName(
        slots.target?.[0] ??
          extractSlots(c, [trimRequestPoliteness(text)]).target?.[0],
        null,
        namedCatalogue(
          existing,
          (a) => a.label,
          (a) => a.aliases,
        ),
        extractSlots(c, [trimRequestPoliteness(text)]).target?.[0],
      );
    if (!context) continue;
    if (
      /\b(?:start|begin|open|do)\b/i.test(request) &&
      /\b(?:walks?|gemba|genba)\b/i.test(request)
    )
      ops.add("start_gemba_walk");
    if (
      /\b(?:answer|score)\b/i.test(request) ||
      (/\b(?:set|change|update|record|save|mark)\b/i.test(request) &&
        /\b(?:question|answer|score|n\/a|not applicable)\b/i.test(request) &&
        !/\b(?:record|add|log|capture|create|raise)\s+(?:(?:a|an|the|this|new|gemba|genba|corrective|issue|positive|practice|improvement|opportunity)\s+)*(?:observations?|actions?)\b/i.test(
          request,
        ))
    )
      ops.add("upsert_gemba_walk_answer");
    if (
      /\b(?:record|add|log|capture|create)\s+(?:(?:a|an|the|this|new|gemba|genba|issue|positive|practice|improvement|opportunity)\s+)*observations?\b/i.test(
        request,
      )
    )
      ops.add("create_gemba_observation");
    if (
      /\b(?:raise|create|add)\s+(?:(?:a|an|the|this|new|gemba|genba|corrective)\s+)*actions?\b/i.test(
        request,
      )
    )
      ops.add("create_gemba_action");
    if (/\b(?:complete|finish|submit|finalise|finalize)\b/i.test(request))
      ops.add("complete_gemba_walk");
  }
  return [...ops];
}
function followUp(
  c: Context,
  msg: string,
  index: number,
  existing: WalkChoice[],
) {
  if (index === 0) return false;
  const s = normalizeContent(msg);
  if (operation(c) === "start_gemba_walk" && s === "start a separate walk")
    return true;
  if (
    operation(c) === "upsert_gemba_walk_answer" &&
    ["yes", "no", "n/a", "not applicable"].includes(s) &&
    (contents(c).some((v) => normalizeContent(v) === s) ||
      ("not_applicable" in payload(c) && ["n/a", "not applicable"].includes(s)))
  )
    return true;
  if (
    isWithdrawn(msg) ||
    /^(?:actually|instead|rather|can you|could you|would you|please|don't|do not|never|what if|how|should|if|when|suppose|did|is)\b/i.test(
      s,
    )
  )
    return false;
  const classification = classify(c, msg, existing);
  if (
    classification === null &&
    (/^(?:i|we)\s+(?:don't|do not|shouldn't|should not|never)\b.*\b(?:start|complete|finish|submit|record|save|answer|raise|create)\b/i.test(
      s,
    ) ||
      requestStart.test(s))
  )
    return false;
  if (
    classification?.length &&
    requestStart.test(s) &&
    !!resolveStrictName(
      extractSlots(c, [msg]).target?.[0],
      null,
      namedCatalogue(
        existing,
        (a) => a.label,
        (a) => a.aliases,
      ),
    )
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
function intent(
  c: Context & { userTexts: readonly string[] },
  op: Operation,
  existing: WalkChoice[],
) {
  for (let index = c.userTexts.length - 1; index >= 0; index--) {
    const t = c.userTexts[index]!;
    if (t.startsWith("My answers: ")) {
      // Only the submitted values represent user intent, not the generated prompts.
      for (const answer of questionCardAnswers(t)) {
        const value = normalizeContent(answer.value);
        const isAnswerNo =
          value === "no" &&
          op === "upsert_gemba_walk_answer" &&
          c.proposal.type === "gemba.upsert_gemba_walk_answer" &&
          normalizeContent(c.proposal.gemba_answer_upsert.answer ?? "") ===
            "no" &&
          (/^(?:what answer should be saved|choose one answer or confirm n\/a|gemba_walk_answer)$/i.test(
            normalizeContent(answer.prompt),
          ) ||
            normalizeContent(answer.prompt) ===
              normalizeContent(c.proposal.gemba_answer_upsert.question ?? ""));
        if (isWithdrawn(answer.value, { allowBareNo: isAnswerNo }))
          return { accepted: false, index, withdrawn: true };
      }
      continue;
    }
    const isAnswerNo =
      op === "upsert_gemba_walk_answer" &&
      c.proposal.type === "gemba.upsert_gemba_walk_answer" &&
      normalizeContent(c.proposal.gemba_answer_upsert.answer ?? "") === "no" &&
      normalizeContent(t) === "no" &&
      index > 0;
    if (isWithdrawn(t, { allowBareNo: isAnswerNo }))
      return { accepted: false, index, withdrawn: true };
    if (followUp(c, t, index, existing)) continue;
    const found = classify(c, t, existing);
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
async function walkChoices(c: Context, units: string[]): Promise<WalkChoice[]> {
  const all = await walkRows(c, units);
  if (!all.length) return [];
  const versions = await rows(c, "gemba_definition_versions", {
    id: [...new Set(all.map((a) => a.definition_version_id))],
  });
  const definitions = await rows(c, "gemba_definitions", {
    id: [...new Set(versions.map((v) => v.definition_id))],
  });
  const areas = await rows(c, "organisation_units", {
    id: [...new Set(all.map((a) => a.unit_id))],
  });
  const choices = all.map((a) => {
    const version = one(
        versions.filter((v) => v.id === a.definition_version_id),
      ),
      definition = one(
        definitions.filter((s) => s.id === version.definition_id),
      ),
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
      definition.display_name + " · " + unit.name + " · started " + formatted;
    const aliases = [
      label,
      shortLabel(label),
      definition.display_name,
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
      definition.display_name + " · " + unit.name,
    ];
    return { walk: a, version, definition, unit, label, aliases };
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
      const leader = directory.find(
        (p) => p.membership_id === a.walk.leader_membership_id,
      );
      if (!leader) continue;
      const person = personLabel(leader);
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
const walkMatches = (a: WalkChoice[], v: string) =>
  a.filter((x) =>
    x.aliases.some((t) => normalizeStrictName(t) === normalizeStrictName(v)),
  );
const walkOptions = (a: WalkChoice[], all: WalkChoice[]) =>
  choose(a, (x) => x.label).filter(
    (x) => walkMatches(all, x.value).length === 1,
  );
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
function answerDisplay(a: ReturnType<typeof answerValues>) {
  return a.target_is_not_applicable
    ? "N/A"
    : (a.target_text_value ??
        (a.target_number_value == null
          ? "Not answered"
          : String(a.target_number_value)));
}
export async function prepareWorkspaceGembaWalk(
  c: Context & { userTexts: readonly string[] },
) {
  let verifiedHref: string | undefined;
  try {
    const { site, unitIds } = await scope(c),
      op = operation(c),
      d = payload(c);
    const existing = await walkChoices(c, unitIds);
    if (
      op === "upsert_gemba_walk_answer" &&
      requestingParts(c, c.userTexts.at(-1) ?? "").some((t) =>
        /^(?:please\s+)?(?:clear|delete|erase|remove|unset)\b.*\b(?:answer|question|score)\b/i.test(
          t,
        ),
      )
    )
      return fail(
        "A saved Gemba answer cannot be cleared through chat. Open the walk page.",
      );
    const i = intent(c, op, existing);
    if ("withdrawn" in i && i.withdrawn)
      return fail("OK, I won't make that change.");
    if (i.accepted === "ambiguous")
      return question(
        "gemba_walk_action",
        "Which single Gemba walk operation should be prepared first?",
        opOptions,
      );
    requireValid(
      i.accepted,
      "Ask explicitly which Gemba walk operation you want.",
    );
    const current = c.userTexts.slice(i.index),
      texts = userAnswerTexts(current);
    const allAreas = await rows(c, "organisation_units", { id: unitIds });
    const allDefinitions = await rows(c, "gemba_definitions");
    const slots = extractSlots(c, current);
    const courteous = trimRequestPoliteness(current[0] ?? "");
    const alternatives = extractSlots(
      c,
      [courteous, ...current.slice(1)],
      true,
    );
    const identifiers = identifierCatalogue(allDefinitions, allAreas, existing);
    const refsFor = (field: Slot) => {
      const primary = slots[field] ?? alternatives[field] ?? [];
      return primary.map((slot, index) =>
        resolveRequestName(
          slot,
          null,
          identifiers,
          alternatives[field]?.[index],
        ),
      );
    };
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
    if (op === "start_gemba_walk" && "definition" in d) {
      const areas = allAreas.filter((u) => u.status === "active");
      const mappings = await rows(c, "gemba_definition_applicable_units");
      const visibleStandards = allDefinitions.filter(
        (s) =>
          s.archived_at === null &&
          standardVisibleAtSite(
            s.visibility_scope,
            mappings
              .filter((x) => x.definition_id === s.id)
              .map((x) => x.unit_id),
            unitIds,
          ),
      );
      const definitionRefs = refsFor("definition");
      requireValid(
        !definitionRefs.some(
          (r) =>
            r &&
            allDefinitions.some(
              (s) => r.definitionIds.has(s.id) && s.archived_at !== null,
            ),
        ),
        "Choose a definition that is not archived.",
      );
      const definition = strictSelection(
        slots.definition ?? [],
        d.definition,
        allDefinitions,
        (s) => s.display_name,
      );
      if (
        definition.length !== 1 ||
        !visibleStandards.some((s) => s.id === definition[0]!.id)
      )
        return question(
          "gemba_walk_definition",
          "Which Gemba definition?",
          choose(visibleStandards, (s) => s.display_name),
        );
      const std = definition[0]!;
      const applicable = standardExecutionIds(
        std.visibility_scope,
        new Set(
          mappings
            .filter((x) => x.definition_id === std.id)
            .map((x) => x.unit_id),
        ),
        areas.map((a) => a.id),
      );
      const choices = areas.filter((a) => applicable.has(a.id));
      const selected = strictSelection(
        slots.area ?? [],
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
          "gemba_walk_area",
          "Which active applicable area?",
          choose(choices, (a) => a.name),
        );
      const area = selected[0]!;
      let occurrenceId: string | null = null;
      const scheduling = requestingParts(c, current[0] ?? "").join(" ");
      if (/\bschedul(?:ed|e)\b/i.test(scheduling) || d.schedule) {
        requireValid(
          /\bschedul(?:ed|e)\b/i.test(scheduling),
          "Ask explicitly to start a scheduled walk.",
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
            !existing.some((a) => a.walk.schedule_occurrence_id === o.id),
        );
        const label = (o: Occurrence) =>
          defs.find((x) => x.id === o.schedule_definition_id)!.title +
          " · " +
          o.planned_local_date;
        const found = strictSelection(
          slots.schedule ?? [],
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
            "gemba_walk_schedule",
            "Which open scheduled occurrence?",
            choose(occurrences, label),
          );
        occurrenceId = found[0]!.id;
      }
      snapshot = await snapshotStart(c, unitIds, std.id, area.id, occurrenceId);
      await permitted(c, snapshot, op);
      gate(c, snapshot, op);
      if (
        snapshot.existingWalks.some(
          (a) => a.status === "in_progress" && a.unit_id === snapshot.unit.id,
        ) &&
        !texts.slice(1).some((t) => key(t) === "start a separate walk")
      )
        return {
          ...question(
            "gemba_walk_action",
            "An in-progress walk already exists. Start a separate walk?",
            [
              {
                label: "Start a separate walk",
                value: "Start a separate walk",
              },
            ],
          ),
          href:
            "/platform/gemba/walks/" +
            snapshot.existingWalks.find(
              (a) =>
                a.status === "in_progress" && a.unit_id === snapshot.unit.id,
            )!.id,
        };
      values = {
        target_definition_id: std.id,
        target_unit_id: area.id,
        target_schedule_occurrence_id: occurrenceId,
      };
      add("Definition", std.display_name);
      add("Published version", String(snapshot.version.version_number));
      add("Area", area.name);
      add("Site", site.name);
      add("Leader", "Me");
      add(
        "Scheduled occurrence",
        snapshot.occurrence
          ? snapshot.scheduleDefinition!.title +
              " · " +
              snapshot.occurrence.planned_local_date
          : "Not scheduled",
      );
      add("Result", "In progress");
      if (
        !(await currentMemberHasOrganisationScopedPermission(
          "submissions.create",
        )) ||
        !(await currentMemberHasScopedPermission(
          "submissions.read",
          null,
          c.membershipId,
        ))
      )
        note =
          "LeanAI will not be able to save answers or complete this walk for you. Open the walk page.";
    } else if ("target" in d) {
      const refs = refsFor("target");
      const matchesReferences = (a: WalkChoice) =>
        refs.every(
          (r) =>
            !!r &&
            (r.walkIds.has(a.walk.id) ||
              r.definitionIds.has(a.definition.id) ||
              r.areaIds.has(a.unit.id)),
        );
      const candidates = refs.length ? existing.filter(matchesReferences) : [];
      const found = d.target
        ? resolveRequestName(
            d.target,
            null,
            namedCatalogue(
              candidates,
              (a) => a.label,
              (a) => a.aliases,
            ),
          )
        : null;
      if (!found || candidates.length !== 1) {
        const opts = walkOptions(
          existing.filter((a) => a.walk.status === "in_progress"),
          existing,
        );
        return opts.length
          ? question("gemba_walk_target", "Which Gemba walk?", opts)
          : fail("No unique readable walk is available. Open the Gemba page.");
      }
      const a = found.item;
      verifiedHref = "/platform/gemba/walks/" + a.walk.id;
      snapshot = await snapshotWalk(c, unitIds, a.walk.id, op);
      await permitted(c, snapshot, op);
      gate(c, snapshot, op);
      add("Walk", a.label);
      const questionFromRequest =
        !!extractSlots(c, current.slice(0, 1)).question?.length &&
        !current
          .slice(1)
          .some((message) =>
            questionCardAnswers(message).some(({ prompt }) =>
              /(?:gemba_walk_question|which .*question)/i.test(prompt),
            ),
          );
      const selectQuestion = (v: string | null) =>
        strictSelection(
          slots.question ?? [],
          v,
          snapshot.questions,
          (q) => q.prompt,
          undefined,
          questionFromRequest
            ? (slots.question ?? []).map((slot) =>
                slot.replace(/^question\s+/i, ""),
              )
            : [],
        );
      const selectSection = (v: string | null) =>
        strictSelection(
          slots.section ?? [],
          v,
          snapshot.sections,
          (s) => s.title,
        );
      const questionChoices = () => choose(snapshot.questions, (q) => q.prompt);
      if (op === "upsert_gemba_walk_answer" && "not_applicable" in d) {
        const qs = selectQuestion(d.question);
        if (qs.length !== 1)
          return question(
            "gemba_walk_question",
            "Which question?",
            questionChoices(),
          );
        const q = qs[0]!;
        const section = one(
          snapshot.sections.filter((s) => s.id === q.section_id),
        );
        requireValid(
          ["short_text", "long_text"].includes(q.question_type),
          "This question type must be answered on the walk page.",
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
          requireValid(
            q.allows_not_applicable,
            "This question does not allow N/A.",
          );
          if (
            (d.answer && !["n/a", "not applicable"].includes(key(d.answer))) ||
            !texts.some((t) => /\b(?:n\/a|not applicable)\b/i.test(t)) ||
            texts.some((t) => /\b(?:not|no|never)\s+n\/a\b/i.test(t))
          )
            return ask(
              "gemba_walk_answer",
              "Choose one answer or confirm N/A.",
            );
        } else {
          if (!d.answer || !supplied(d.answer))
            return ask("gemba_walk_answer", "What answer should be saved?");
          const answer = d.answer;
          const selector = [q.prompt, section.title, ...a.aliases].some(
            (l) => key(l) === key(answer),
          );
          if (
            selector &&
            !texts.some(
              (t, index) =>
                (index > 0 && key(t) === key(answer)) ||
                key(
                  t
                    .split(/:|\s+(?:with|as)\b/i)
                    .slice(1)
                    .join(" "),
                ).includes(key(answer)),
            )
          )
            return ask("gemba_walk_answer", "What answer should be saved?");
          next.target_text_value = trim(answer);
        }
        requireValid(
          !old || !same(answerValues(old), next),
          "This answer is unchanged.",
        );
        if (snapshot.observations.some((o) => o.client_request_id === q.id))
          note =
            "Only the answer changes. The existing linked observation is left untouched.";
        values = {
          target_walk_id: a.walk.id,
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
      } else if (op === "create_gemba_observation" && "observation_type" in d) {
        if (
          !d.observation ||
          !supplied(d.observation) ||
          ([d.question, d.section, d.target].some(
            (v) => v && key(v) === key(d.observation!),
          ) &&
            !texts.some(
              (t, index) =>
                (index > 0 && key(t) === key(d.observation!)) ||
                key(t.split(/:/).slice(1).join(" ")).includes(
                  key(d.observation!),
                ),
            ))
        )
          return ask("gemba_observation_text", "What was observed?");
        const qs = selectQuestion(d.question),
          ss = selectSection(d.section);
        if ((d.question || slots.question?.length) && qs.length !== 1)
          return question(
            "gemba_walk_question",
            "Which question?",
            questionChoices(),
          );
        if ((d.section || slots.section?.length) && ss.length !== 1)
          return question(
            "gemba_walk_question",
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
          const issue = optional(v, "gemba_observation_text");
          if (issue) return issue;
        }
        const observationType = GEMBA_OBSERVATION_TYPES.find(
          (t) =>
            key(t) === key(d.observation_type ?? "") ||
            key(formatGembaObservationType(t)) ===
              key(d.observation_type ?? ""),
        );
        if (
          !observationType ||
          !current.some((t, index) => {
            const answers = userAnswerTexts([t]);
            if (
              index > 0 &&
              answers.some((answer) =>
                [
                  observationType,
                  formatGembaObservationType(observationType),
                ].some((v) => key(v) === key(answer)),
              )
            )
              return true;
            return requestingParts(c, t).some((request) =>
              [
                observationType,
                formatGembaObservationType(observationType),
              ].some((v) => contains(request, v)),
            );
          })
        )
          return question(
            "gemba_observation_type",
            "Which observation type?",
            GEMBA_OBSERVATION_TYPES.map((value) => ({
              label: formatGembaObservationType(value),
              value,
            })),
          );
        let clientRequestId = randomUUID();
        while (snapshot.questions.some((q) => q.id === clientRequestId))
          clientRequestId = randomUUID();
        const observation = d.observation.trim();
        requireValid(
          !snapshot.observations.some(
            (f) =>
              f.observation_text === observation &&
              f.observation_type === observationType &&
              f.section_id === (section?.id ?? null) &&
              f.question_id === (q?.id ?? null),
          ),
          "An identical observation already exists. Open the walk page.",
        );
        values = {
          target_walk_id: a.walk.id,
          target_observation_text: observation,
          target_observation_type: observationType,
          target_client_request_id: clientRequestId,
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
        };
        add("Observation", observation);
        add("Category", section?.title ?? "Whole walk");
        add("Question", q?.prompt ?? "None");
        add("Severity", String(values.target_severity ?? "None"));
        add("Priority", String(values.target_priority ?? "None"));
        add("Observation type", formatGembaObservationType(observationType));
      } else if (op === "create_gemba_action" && "assignee" in d) {
        if (
          !d.title ||
          !supplied(d.title) ||
          ([d.observation, d.question, d.section, d.target].some(
            (v) => v && key(v) === key(d.title!),
          ) &&
            !texts.some(
              (t, index) =>
                (index > 0 && key(t) === key(d.title!)) ||
                key(
                  t
                    .split(/:|\b(?:titled|called)\b/i)
                    .slice(1)
                    .join(" "),
                ).includes(key(d.title!)),
            ))
        )
          return ask("gemba_action_title", "What is the action title?");
        const issue = optional(d.description, "gemba_action_title");
        if (issue) return issue;
        const eligible = await assignable(c);
        const selected = strictSelection(
          slots.assignee ?? [],
          d.assignee,
          eligible,
          personLabel,
          (p) => (p.membership_id === c.membershipId ? ["me"] : []),
        );
        if (selected.length !== 1)
          return question(
            "gemba_action_assignee",
            "Who should own the action?",
            choose(eligible, personLabel),
          );
        const person = selected[0]!;
        await permitted(c, snapshot, op, person.membership_id);
        if (!validDate(d.due_date) || !suppliedDate(d.due_date!, texts))
          return ask("gemba_action_due_date", "What due date (YYYY-MM-DD)?");
        const date = londonNoon(d.due_date!);
        if (d.priority && !supplied(d.priority))
          return ask(
            "gemba_action_title",
            "What priority should this action use?",
          );
        const observations = strictSelection(
          slots.observation ?? [],
          d.observation,
          snapshot.observations,
          (f) => f.observation_text,
        );
        if (
          (d.observation || slots.observation?.length) &&
          observations.length !== 1
        )
          return question(
            "gemba_action_link",
            "Which observation?",
            choose(snapshot.observations, (f) => f.observation_text),
          );
        const observation = observations[0],
          qs = selectQuestion(d.question),
          ss = selectSection(d.section);
        if ((d.question || slots.question?.length) && qs.length !== 1)
          return question(
            "gemba_walk_question",
            "Which question?",
            questionChoices(),
          );
        if ((d.section || slots.section?.length) && ss.length !== 1)
          return question(
            "gemba_action_link",
            "Which category?",
            choose(snapshot.sections, (s) => s.title),
          );
        const q =
          qs[0] ??
          snapshot.questions.find((q) => q.id === observation?.question_id);
        const section =
          ss[0] ??
          snapshot.sections.find(
            (s) => s.id === (observation?.section_id ?? q?.section_id),
          );
        requireValid(
          !observation ||
            ((!observation.question_id || q?.id === observation.question_id) &&
              (!observation.section_id ||
                section?.id === observation.section_id) &&
              (!d.question || q?.id === observation.question_id) &&
              (!d.section || section?.id === observation.section_id)),
          "The observation does not match the selected question or category.",
        );
        requireValid(
          !q || q.section_id === section?.id,
          "The question does not match the selected category.",
        );
        values = {
          target_title: d.title.trim(),
          target_walk_id: a.walk.id,
          target_assignee_membership_id: person.membership_id,
          target_due_at: date,
          target_idempotency_key: randomUUID(),
          target_section_id: section?.id ?? null,
          target_question_id: q?.id ?? null,
          target_observation_id: observation?.id ?? null,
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
        add("Observation", observation?.observation_text ?? "None");
        if (Date.parse(date) < Date.now())
          note = "The due date is in the past.";
      } else if (op === "complete_gemba_walk") {
        const summary = "summary" in d ? d.summary : null;
        const issue = optional(summary, "gemba_walk_summary");
        if (issue) return issue;
        if (
          summary &&
          a.aliases.some((label) => key(label) === key(summary)) &&
          !texts.some(
            (t, index) =>
              (index > 0 && key(t) === key(summary)) ||
              key(
                t
                  .split(/:|\bsummary\b/i)
                  .slice(1)
                  .join(" "),
              ).includes(key(summary)),
          )
        )
          return ask(
            "gemba_walk_summary",
            "What summary would you like saved?",
          );

        const unanswered = snapshot.questions.filter(
          (q) =>
            !hasUsableGembaPromptAnswer(
              q,
              snapshot.answers.find((a) => a.question_id === q.id),
            ),
        );
        requireValid(
          countUnansweredRequiredGembaPrompts(snapshot.questions, (id) =>
            snapshot.answers.find((a) => a.question_id === id),
          ) === 0,
          "Answer all required prompts before completion.",
        );
        values = {
          target_walk_id: a.walk.id,
          target_summary_notes:
            summary && key(summary) !== "leave blank" && supplied(summary)
              ? trim(summary)
              : null,
        };
        add("Status", "In progress → Completed");
        add(
          "Answered",
          String(snapshot.questions.length - unanswered.length) +
            " / " +
            snapshot.questions.length,
        );
        add(
          "Unanswered optional",
          unanswered.map((q) => q.prompt).join("; ") || "None",
        );
        const counts = countGembaObservationsByType(snapshot.observations);
        for (const type of GEMBA_OBSERVATION_TYPES)
          add(formatGembaObservationType(type), String(counts[type]));
        add("Linked actions", String(snapshot.contexts.length));
        add("Summary", String(values.target_summary_notes ?? "No summary"));
        note =
          "This will complete the Gemba walk. Completed walks cannot be edited.";
        if (snapshot.occurrence)
          note += " This will also complete the linked scheduled occurrence.";
      } else return fail(unverifiable);
    } else return fail(unverifiable);
    const plan: GembaWalkPlan = {
      operation: op,
      siteId: site.id,
      walkId: snapshot.walk?.id ?? null,
      definitionId: snapshot.definition.id,
      unitId: snapshot.unit.id,
      preparedAt: Date.now(),
      values,
      snapshotHash: snapshotHash(snapshot),
      snapshot: {
        ...snapshot,
        applicable: [],
        sections: [],
        questions: [],
        answers: snapshot.answers.filter(
          (a) => a.question_id === values.target_question_id,
        ),
        observations: snapshot.observations.map((x) => ({ id: x.id })),
        contexts: snapshot.contexts.map((x) => ({ id: x.id })),
        evidence: [],
        existingWalks: snapshot.existingWalks.map((x) => ({ id: x.id })),
      },
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan), "utf8") <= 36000,
      "This walk is too large to approve safely in chat. Open the walk page.",
    );
    return {
      ok: true as const,
      gembaWalkPlan: structuredClone(plan),
      preview: {
        title: labels[op] + " for " + visible(site.name),
        target: "Gemba",
        changes,
        ...(note ? { note } : {}),
      },
    };
  } catch (e) {
    return { ...exception(e), ...(verifiedHref ? { href: verifiedHref } : {}) };
  }
}
const gembaWalkPending = new Set<string>();
const gembaWalkAttempts = new Map<string, number>();
const gembaWalkInvalidResults = new Set<string>();
const applyStale =
  "This walk or its related records changed since the proposal was prepared. Request a new proposal before approving.";
const applyUncertain =
  "The walk change could not be verified safely. Check the Gemba walk before trying again.";

function applyFresh(value: string | null, p: GembaWalkPlan) {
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
function applyFinalAnswer(p: GembaWalkPlan) {
  return {
    target_is_not_applicable: p.values.target_is_not_applicable,
    target_text_value: p.values.target_text_value,
    target_number_value: p.values.target_number_value,
    target_date_value: p.values.target_date_value,
    target_json_value: p.values.target_json_value,
  };
}
function applyObservationMatches(f: Observation, p: GembaWalkPlan) {
  return (
    f.walk_id === p.walkId &&
    f.observation_text === p.values.target_observation_text &&
    f.observation_type === p.values.target_observation_type &&
    f.client_request_id === p.values.target_client_request_id &&
    f.section_id === p.values.target_section_id &&
    f.question_id === p.values.target_question_id &&
    f.severity === p.values.target_severity &&
    f.priority === p.values.target_priority
  );
}
function applyContextMatches(x: ActionContext, p: GembaWalkPlan) {
  return (
    x.walk_id === p.walkId &&
    x.section_id === p.values.target_section_id &&
    x.question_id === p.values.target_question_id &&
    x.observation_id === p.values.target_observation_id
  );
}

async function applyStartSnapshot(
  c: GembaWalkContext,
  unitIds: string[],
  p: GembaWalkPlan,
): Promise<Snapshot> {
  const definition = one(
    await rows(c, "gemba_definitions", { id: p.definitionId }),
  );
  const version = one(
    await rows(c, "gemba_definition_versions", { id: p.snapshot.version.id }),
  );
  requireValid(version.definition_id === definition.id, applyStale);
  const unit = one(await rows(c, "organisation_units", { id: p.unitId }));
  const existingWalks = (await walkRows(c, unitIds)).filter(
    (a) => a.unit_id === unit.id && a.definition_version_id === version.id,
  );
  return {
    ...p.snapshot,
    walk: null,
    submission: null,
    sections: [],
    questions: [],
    answers: [],
    observations: [],
    contexts: [],
    evidence: [],
    definition,
    version,
    unit,
    existingWalks,
    ...(await occurrenceFor(
      c,
      p.values.target_schedule_occurrence_id as string | null,
      definition.id,
      unit.id,
      unitIds,
    )),
  };
}
async function applyReread(
  c: GembaWalkContext,
  p: GembaWalkPlan,
  recovering = false,
) {
  const { site, unitIds } = await scope(c);
  requireValid(
    site.id === p.siteId &&
      c.proposal.type === "gemba." + p.operation &&
      unitIds.includes(p.unitId),
    applyStale,
  );
  const s =
    p.operation === "start_gemba_walk"
      ? recovering
        ? await applyStartSnapshot(c, unitIds, p)
        : await snapshotStart(
            c,
            unitIds,
            p.definitionId,
            p.unitId,
            p.values.target_schedule_occurrence_id as string | null,
          )
      : await snapshotWalk(c, unitIds, p.walkId!, p.operation);
  requireValid(
    s.definition.id === p.definitionId &&
      s.unit.id === p.unitId &&
      (!s.walk ||
        (s.walk.id === p.walkId &&
          s.walk.site_unit_id === p.snapshot.walk?.site_unit_id &&
          s.walk.definition_version_id ===
            p.snapshot.walk?.definition_version_id &&
          s.walk.submission_id === p.snapshot.walk?.submission_id &&
          s.walk.leader_membership_id ===
            p.snapshot.walk?.leader_membership_id &&
          s.walk.schedule_occurrence_id ===
            p.snapshot.walk?.schedule_occurrence_id)),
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
  c: GembaWalkContext,
  p: GembaWalkPlan,
  s: Snapshot,
): Promise<string | null> {
  const v = p.values;
  switch (p.operation) {
    case "start_gemba_walk": {
      const matches = s.existingWalks.filter(
        (a) =>
          !p.snapshot.existingWalks.some((old) => old.id === a.id) &&
          a.organisation_id === c.organisationId &&
          a.definition_version_id === p.snapshot.version.id &&
          a.unit_id === p.unitId &&
          a.site_unit_id === p.siteId &&
          a.schedule_occurrence_id === v.target_schedule_occurrence_id &&
          a.created_by_membership_id === c.membershipId &&
          a.leader_membership_id === c.membershipId &&
          applyFresh(a.started_at, p),
      );
      return matches.length === 1 ? matches[0]!.id : null;
    }
    case "upsert_gemba_walk_answer": {
      const old = p.snapshot.answers.find(
        (a) => a.question_id === v.target_question_id,
      );
      const matches = s.answers.filter(
        (a) =>
          a.question_id === v.target_question_id &&
          a.submission_id === s.walk?.submission_id &&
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
    case "create_gemba_observation": {
      const matches = s.observations.filter(
        (f) =>
          !p.snapshot.observations.some((old) => old.id === f.id) &&
          f.organisation_id === c.organisationId &&
          f.created_by_membership_id === c.membershipId &&
          applyFresh(f.created_at, p) &&
          applyObservationMatches(f, p),
      );
      return matches.length === 1 ? matches[0]!.id : null;
    }
    case "create_gemba_action": {
      const namespace =
        "gemba:" + c.membershipId + ":" + v.target_idempotency_key;
      const actions = await rows(c, "actions", { idempotency_key: namespace });
      const matches = actions.filter(
        (a) =>
          a.organisation_id === c.organisationId &&
          a.idempotency_key === namespace &&
          a.created_by_membership_id === c.membershipId &&
          a.source_resource_id === p.walkId &&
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
    case "complete_gemba_walk":
      return p.snapshot.walk?.status === "in_progress" &&
        s.walk?.status === "completed" &&
        applyFresh(s.walk.completed_at, p) &&
        s.walk.updated_at !== p.snapshot.walk.updated_at &&
        s.walk.summary_notes === v.target_summary_notes &&
        s.submission?.status === "completed" &&
        (!p.snapshot.walk.schedule_occurrence_id ||
          (s.occurrence?.id === p.snapshot.walk.schedule_occurrence_id &&
            s.occurrence.lifecycle_status === "completed" &&
            s.occurrence.completion_resource_id === s.walk.id))
        ? s.walk.id
        : null;
  }
}

async function applyValidateWrite(
  c: GembaWalkContext,
  p: GembaWalkPlan,
  s: Snapshot,
) {
  requireValid(snapshotHash(s) === p.snapshotHash, applyStale);
  gate(c, s, p.operation);
  if (p.operation === "upsert_gemba_walk_answer") {
    const old = s.answers.find(
      (a) => a.question_id === p.values.target_question_id,
    );
    requireValid(
      !old || !same(applyAnswerValues(old), applyFinalAnswer(p)),
      "The requested answer is already saved.",
    );
  }
  if (p.operation === "create_gemba_observation") {
    requireValid(
      z.string().uuid().safeParse(p.values.target_client_request_id).success &&
        !s.questions.some((q) => q.id === p.values.target_client_request_id) &&
        !s.observations.some(
          (f) => f.client_request_id === p.values.target_client_request_id,
        ),
      "The observation request no longer matches. Request a new proposal.",
    );
    requireValid(
      !s.observations.some(
        (f) =>
          f.observation_text.trim() === p.values.target_observation_text &&
          f.observation_type === p.values.target_observation_type &&
          f.section_id === p.values.target_section_id &&
          f.question_id === p.values.target_question_id,
      ),
      "An identical observation already exists. Open the walk to review it.",
    );
  }
}
function applyMapError(error: unknown) {
  const e = error as { code?: string; message?: string } | null;
  const m = e?.message ?? "";
  if (e?.code === "42501")
    return /trial|read.only/i.test(m)
      ? "This trial is read-only."
      : "You do not have permission to make this Gemba walk change.";
  if (/schedule|occurrence/i.test(m))
    return "The linked schedule occurrence is unavailable. Check the walk or schedule.";
  if (/required|unanswered/i.test(m))
    return "Answer the required Gemba questions before completing the walk.";
  if (/publish|applicab|definition/i.test(m))
    return "The Gemba definition or area is no longer published or applicable.";
  if (/completed|immutable|in.progress/i.test(m))
    return "This walk is no longer in progress.";
  if (["P0002", "23503"].includes(e?.code ?? ""))
    return "The Gemba walk or related record could not be found.";
  if (["22023", "23502", "23505", "23514", "55000"].includes(e?.code ?? ""))
    return "The walk or requested values are no longer eligible. Open the walk and request a new proposal.";
  return applyUncertain;
}
function applyWrite(c: GembaWalkContext, p: GembaWalkPlan) {
  const v = p.values;
  switch (p.operation) {
    case "start_gemba_walk":
      return c.supabase.rpc(p.operation, {
        target_definition_id: p.definitionId,
        target_unit_id: p.unitId,
        target_schedule_occurrence_id:
          v.target_schedule_occurrence_id as string,
      });
    case "upsert_gemba_walk_answer":
      return c.supabase.rpc(p.operation, {
        target_walk_id: p.walkId!,
        target_question_id: v.target_question_id as string,
        target_is_not_applicable: v.target_is_not_applicable as boolean,
        target_text_value: v.target_text_value as string,
        target_number_value: v.target_number_value as number,
        target_date_value: v.target_date_value as string,
        target_json_value: null,
      });
    case "create_gemba_observation":
      return c.supabase.rpc(p.operation, {
        target_walk_id: p.walkId!,
        target_observation_text: v.target_observation_text as string,
        target_observation_type: v.target_observation_type as string,
        target_client_request_id: v.target_client_request_id as string,
        target_section_id: v.target_section_id as string,
        target_question_id: v.target_question_id as string,
        target_severity: v.target_severity as string,
        target_priority: v.target_priority as string,
      });
    case "create_gemba_action":
      return c.supabase.rpc(p.operation, {
        target_walk_id: p.walkId!,
        target_title: v.target_title as string,
        target_assignee_membership_id:
          v.target_assignee_membership_id as string,
        target_due_at: v.target_due_at as string,
        target_idempotency_key: v.target_idempotency_key as string,
        target_section_id: v.target_section_id as string,
        target_question_id: v.target_question_id as string,
        target_observation_id: v.target_observation_id as string,
        target_description: v.target_description as string,
        target_priority: v.target_priority as string,
      });
    case "complete_gemba_walk":
      return c.supabase.rpc(p.operation, {
        target_walk_id: p.walkId!,
        target_summary_notes: v.target_summary_notes as string,
      });
  }
}
function applyDisplay(p: GembaWalkPlan, walk: Walk) {
  const complete = p.operation === "complete_gemba_walk";
  const label = visible(
    [
      walk.definition_name_snapshot ?? p.snapshot.definition.display_name,
      walk.unit_name_snapshot ?? p.snapshot.unit.name,
    ].join(" · "),
  );
  return {
    label,
    completionSummary:
      complete && walk.summary_notes?.trim()
        ? visible(walk.summary_notes)
        : null,
  };
}
export async function validateGembaWalkReceipt(
  c: GembaWalkContext,
  p: GembaWalkPlan,
  receiptId?: string,
) {
  try {
    if (p.operation === "start_gemba_walk") {
      const { site, unitIds } = await scope(c);
      requireValid(
        receiptId &&
          site.id === p.siteId &&
          c.proposal.type === "gemba.start_gemba_walk" &&
          unitIds.includes(p.unitId),
        applyStale,
      );
      const walk = await snapshotWalk(c, unitIds, receiptId, p.operation);
      requireValid(
        walk.walk &&
          walk.walk.id === receiptId &&
          walk.walk.site_unit_id === p.siteId &&
          walk.definition.id === p.definitionId &&
          walk.walk.definition_version_id === p.snapshot.version.id &&
          walk.walk.unit_id === p.unitId &&
          walk.walk.schedule_occurrence_id ===
            p.values.target_schedule_occurrence_id &&
          walk.walk.leader_membership_id === c.membershipId &&
          walk.walk.created_by_membership_id === c.membershipId &&
          !p.snapshot.existingWalks.some((old) => old.id === receiptId) &&
          applyFresh(walk.walk.started_at, p),
        applyStale,
      );
      await permitted(c, walk, p.operation);
      return { ok: true as const, ...applyDisplay(p, walk.walk) };
    }
    const { s } = await applyReread(c, p);
    requireValid(
      receiptId && s.walk && (await applyRecover(c, p, s)) === receiptId,
      applyStale,
    );
    return { ok: true as const, ...applyDisplay(p, s.walk) };
  } catch (e) {
    return fail(e instanceof ScheduleRefusal ? e.message : applyUncertain);
  }
}
export async function applyWorkspaceGembaWalk(
  c: GembaWalkContext,
  p: GembaWalkPlan,
) {
  const lock = JSON.stringify([
    c.organisationId,
    p.walkId ?? [p.definitionId, p.unitId],
  ]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (Date.now() >= p.preparedAt + 30 * 60 * 1000)
    return fail("This approval has expired. Request a new proposal.");
  if (gembaWalkPending.has(lock))
    return fail("A walk change is already being saved.");
  gembaWalkPending.add(lock);
  for (const [k, expiry] of gembaWalkAttempts)
    if (expiry <= Date.now()) {
      gembaWalkAttempts.delete(k);
      gembaWalkInvalidResults.delete(k);
    }
  try {
    const { s } = await applyReread(c, p, gembaWalkAttempts.has(attemptKey));
    const success = async (id: string, replay = false, current?: Snapshot) => {
      const walkId = p.walkId ?? id;
      const walk =
        current?.walk ?? one(await rows(c, "gemba_walks", { id: walkId }));
      requireValid(
        walk.id === walkId &&
          walk.organisation_id === c.organisationId &&
          walk.unit_id === p.unitId &&
          walk.site_unit_id === p.siteId,
        applyStale,
      );
      return {
        ok: true as const,
        id,
        walkId,
        ...applyDisplay(p, walk),
        href: "/platform/gemba/walks/" + walkId,
        ...(replay ? { alreadyCreated: true as const } : {}),
      };
    };
    if (gembaWalkAttempts.has(attemptKey)) {
      if (gembaWalkInvalidResults.has(attemptKey)) return fail(applyUncertain);
      const recovered = await applyRecover(c, p, s);
      return recovered ? success(recovered, true, s) : fail(applyUncertain);
    }
    await applyValidateWrite(c, p, s);
    gembaWalkAttempts.set(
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

    if (
      result !== null &&
      ((p.operation === "complete_gemba_walk" && result !== true) ||
        (p.operation !== "complete_gemba_walk" &&
          !z.string().uuid().safeParse(result).success))
    ) {
      gembaWalkInvalidResults.add(attemptKey);
      return fail(applyUncertain);
    }
    // Confirm the returned resource, or recover an ambiguous write strictly by reading.
    try {
      const { s: current } = await applyReread(c, p, true);
      const recovered = await applyRecover(c, p, current);
      if (recovered) {
        if (p.operation === "complete_gemba_walk")
          return result === false
            ? fail(applyUncertain)
            : success(recovered, result !== true, current);
        if (z.string().uuid().safeParse(result).success) {
          if (recovered === result) return success(recovered, false, current);
          gembaWalkInvalidResults.add(attemptKey);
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
    gembaWalkPending.delete(lock);
  }
}
