import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { isPlanCode } from "@/modules/billing/billing-state";
import { billingStateAllowsPlatformAccess } from "@/modules/billing/entitlements";
import type { BillingState } from "@/modules/billing/types";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  isPreActiveProjectStatus,
  phaseStatusLabel,
  projectStatusLabel,
  teamRoleLabel,
} from "@/lib/projects/status";
import type {
  WorkspaceCiProjectBenefitProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceCiProjectBenefitProposal;
};
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
type Project = Row<"ci_projects">;
type Team = Row<"ci_project_team_assignments">;
type Phase = Row<"ci_project_phases">;
type Operation = "assign_team_member" | "complete_phase";
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
type Values = Record<string, string | boolean>;
export type CiProjectBenefitPlan = {
  operation: Operation;
  siteId: string;
  projectId: string;
  unitId: string;
  preparedAt: number;
  values: Values;
  snapshotHash: string;
  project: Project;
  team: Team[];
  phases: Phase[];
  person?: Person;
};
const root = "/platform/projects";
const denied = "You do not have permission to manage this CI Project.";
const unverifiable =
  "The CI Project could not be verified safely. Open the CI Project to check.";
const stale =
  "This CI Project changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the change. Check the CI Project before trying again.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const operation = (c: Context): Operation =>
  c.proposal.type === "project.assign_team_member"
    ? "assign_team_member"
    : "complete_phase";
const visible = (v: string) =>
  v
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
const label = (p: Project) =>
  visible([p.project_number, p.title].filter(Boolean).join(" · "));
const shortLabel = (v: string) =>
  visible(v).length > 160
    ? visible(v).slice(0, 159).trimEnd() + "…"
    : visible(v);
const literal = (v: string) => v.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
const normal = (v: string) => key(v.replace(/[‘’]/g, "'"));
const contains = (t: string, v: string) =>
  !!v &&
  new RegExp(
    "(?<![\\p{L}\\p{N}])" + literal(normal(v)) + "(?![\\p{L}\\p{N}])",
    "u",
  ).test(normal(t));
const same = (a: unknown, b: unknown) => hash(a) === hash(b);
function hash(x: unknown) {
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v
          .map(stable)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, w]) => [k, stable(w)]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(stable(x)))
    .digest("hex");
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
          id: "project_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
function choices<T>(list: T[], get: (v: T) => string) {
  return list
    .flatMap((v) => {
      const text = shortLabel(get(v));
      return text &&
        list.filter((x) => normal(shortLabel(get(x))) === normal(text))
          .length === 1
        ? [{ label: text, value: text }]
        : [];
    })
    .slice(0, 6);
}
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before changing a CI Project in chat.",
  );
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active)
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      "This trial is read-only. CI Projects cannot be changed.",
    );
  else {
    const billing = await c.supabase.rpc("get_current_organisation_billing");
    const r = billing.data?.[0];
    requireValid(
      !billing.error &&
        r &&
        r.organisation_id === c.organisationId &&
        r.organisation_status === "active" &&
        isPlanCode(r.plan_code) &&
        billingStateAllowsPlatformAccess(r.billing_state as BillingState) &&
        (r.billing_state !== "past_due" ||
          !r.grace_expires_at ||
          Date.parse(r.grace_expires_at) > Date.now()),
      "LeanAI requires an active trial or subscription.",
    );
  }
  const e = await assertPlanModuleWrite("projects");
  requireValid(e.ok, e.ok ? "" : e.error);
  requireValid(await currentMemberHasPermission("projects.manage"), denied);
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
  filters: Record<string, string | readonly string[]>,
): Promise<Row<T>[]> {
  type Q = {
    eq: (k: string, v: string) => Q;
    in: (k: string, v: readonly string[]) => Q;
    order: (k: string) => Q;
    range: (
      a: number,
      b: number,
    ) => PromiseLike<{ data: unknown[] | null; error: unknown }>;
  };
  for (const [k, ids] of Object.entries(filters)) {
    if (typeof ids === "string" || ids.length <= 80) continue;
    const all: Row<T>[] = [];
    for (let i = 0; i < ids.length; i += 80)
      all.push(
        ...(await rows(c, table, { ...filters, [k]: ids.slice(i, i + 80) })),
      );
    return all;
  }
  const all: Row<T>[] = [];
  for (let off = 0; ; off += 500) {
    let q = (c.supabase.from(table).select("*") as unknown as Q).eq(
      "organisation_id",
      c.organisationId,
    );
    for (const [k, v] of Object.entries(filters))
      q = typeof v === "string" ? q.eq(k, v) : q.in(k, v);
    const r = await q.order("id").range(off, off + 499);
    requireValid(!r.error && r.data, unverifiable);
    for (const item of r.data) {
      const row = item as Record<string, unknown>;
      requireValid(
        row.organisation_id === c.organisationId &&
          Object.entries(filters).every(([k, v]) =>
            typeof v === "string" ? row[k] === v : v.includes(String(row[k])),
          ),
        unverifiable,
      );
      all.push(item as Row<T>);
    }
    if (r.data.length < 500) return all;
  }
}
async function permitted(c: Context, p: Project, units: string[]) {
  requireValid(
    p.site_unit_id &&
      units.includes(p.site_unit_id) &&
      units.includes(p.unit_id),
    unverifiable,
  );
  const manage =
    (await currentMemberHasScopedPermission("projects.manage")) ||
    (await currentMemberHasScopedPermission("projects.manage", p.unit_id));
  requireValid(
    manage ||
      (operation(c) === "assign_team_member" &&
        isPreActiveProjectStatus(p.status) &&
        p.created_by_membership_id === c.membershipId),
    denied,
  );
}
async function state(c: Context, project: Project, units: string[]) {
  await permitted(c, project, units);
  const [team, phases] = await Promise.all([
    rows(c, "ci_project_team_assignments", { project_id: project.id }),
    rows(c, "ci_project_phases", { project_id: project.id }),
  ]);
  return { project, team, phases };
}
async function people(c: Context) {
  const found = new Map<string, Person>();
  for (let page = 1; ; page++) {
    const r = await c.supabase.rpc(
      "get_people_directory",
      withActiveSiteRpcArgs(
        {
          target_page: page,
          target_page_size: 100,
          target_status: "active",
          target_include_inactive: false,
        },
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
        p.display_name &&
        z.string().uuid().safeParse(p.membership_id).success
      )
        found.set(p.membership_id, {
          membership_id: p.membership_id,
          display_name: p.display_name,
          status: p.status,
        });
    if (
      page * (data.page_size ?? 100) >= data.total_count ||
      !data.people.length
    )
      break;
  }
  return [...found.values()];
}
const roles = ["owner", "sponsor", "facilitator", "member"];
function projectAliases(p: Project) {
  return [
    p.project_number ?? "",
    p.title,
    label(p),
    shortLabel(label(p)),
  ].filter(Boolean);
}
function phaseAliases(p: Phase) {
  return [
    p.title_snapshot,
    p.phase_key_snapshot,
    shortLabel(p.title_snapshot),
  ].filter(Boolean);
}
function resolve<T>(
  list: T[],
  name: string | null,
  texts: string[],
  aliases: (x: T) => string[],
) {
  if (!name) return [];
  const exact = list.filter((x) =>
    aliases(x).some((a) => normal(a) === normal(name)),
  );
  const refs = new Set<T>();
  for (const t of texts) {
    // Suppress a shorter name when it appears inside a longer catalogue name.
    const hits = list.flatMap((x) =>
      aliases(x).flatMap((a) =>
        Array.from(
          normal(t).matchAll(
            new RegExp(
              "(?<![\\p{L}\\p{N}])" + literal(normal(a)) + "(?![\\p{L}\\p{N}])",
              "gu",
            ),
          ),
          (m) => ({ x, start: m.index!, end: m.index! + m[0].length }),
        ),
      ),
    );
    const longest = hits.filter(
      (h) =>
        !hits.some(
          (o) =>
            o.start <= h.start &&
            o.end >= h.end &&
            (o.start < h.start || o.end > h.end),
        ),
    );
    for (const h of longest) {
      const prefix = normal(t).slice(0, h.start);
      const before = prefix.replace(/[\s\p{P}\p{S}]+$/u, "");
      const prior = longest.some(
        (o) =>
          o.end <= h.start &&
          !normal(t)
            .slice(o.end, h.start)
            .replace(/[\s,·]/g, ""),
      );
      if (
        !prior &&
        /[\p{L}\p{N}]$/u.test(before) &&
        !/(?:^|\s)(?:the|a|an|at|to|for|in|on|of|as|with|from|project|team|role|member|owner|sponsor|facilitator|phase|assign|add|appoint|make|complete|finish|please|and|then|named|called|question)\b$/i.test(
          before,
        )
      )
        return [];
      const suffix = normal(t).slice(h.end);
      const tail = suffix.replace(/^[\s\p{P}\p{S}]+/u, "");
      const separated =
        /^\s*,/.test(suffix) &&
        longest.some(
          (o) =>
            o.start >= h.end &&
            !normal(t).slice(h.end, o.start).replace(/[\s,]/g, ""),
        );
      // An unknown extension to an otherwise recognisable selector is not
      // evidence for the shorter name. A normal command clause may follow it.
      if (
        !separated &&
        /^[\p{L}\p{N}]/u.test(tail) &&
        !/^(?:as|to|for|in|on|of|at|with|from|please|thanks|now|immediately|phase|project|ci project|team|role|owner|member|sponsor|facilitator|and|then|before|after)\b/i.test(
          tail,
        )
      ) {
        return [];
      }
      refs.add(h.x);
    }
  }
  const selectedRefs = texts
    .slice(1)
    .flatMap((t) =>
      list.filter((x) => aliases(x).some((a) => normal(a) === normal(t))),
    );
  const selected = selectedRefs.length ? new Set(selectedRefs) : refs;
  return exact.filter(
    (x) =>
      selected.size === 1 &&
      selected.has(x) &&
      (!selectedRefs.length || refs.size !== 1 || refs.has(x)),
  );
}
export function ciProjectWriteIntent(text: string): Operation | null {
  const r = normal(text).replace(/"[^"]*"|“[^”]*”/g, " ");
  if (
    /\b(?:don't|do not|shouldn't|should not|never|no need|if|when|unless|suppose|imagine|skip|remove|delete)\b/.test(
      r,
    ) ||
    /^(?:what|how|did|is|should|would it|could we)\b/.test(r) ||
    /\b(?:add|assign|create|raise|make)\s+(?:(?:an?|the|new|linked|ci|project)\s+)*(?:action|benefit)\b/.test(
      r,
    ) ||
    /\b(?:add|create|make)\s+(?:(?:an?|the|new|ci|standalone)\s+)*project\b/.test(
      r,
    ) ||
    /\b(?:complete|finish)\s+(?:(?:an?|the|ci)\s+)*project\b(?!\s+(?:current\s+)?phase\b)/.test(
      r,
    )
  )
    return null;
  const team =
    /\b(?:assign|add|appoint|make)\b/.test(r) &&
    /\b(?:team|owner|sponsor|facilitator|member)\b/.test(r) &&
    !/\b(?:add|assign|create) (?:an? )?(?:action|benefit)\b/.test(r);
  const phase =
    /\b(?:complete|finish)\b/.test(r) &&
    /\bphase\b/.test(r) &&
    !/\b(?:complete|finish) (?:an? |the )?action\b/.test(r);
  return team === phase ? null : team ? "assign_team_member" : "complete_phase";
}
function userRequest(c: Context, all: readonly string[]) {
  let request = "";
  let texts: string[] = [];
  for (const t of all) {
    if (t.includes("\n\n[Attached:")) {
      request = "";
      texts = [];
      continue;
    }
    if (/^my answers:/i.test(t)) {
      const vs = t
        .split(/;\s*\d+\)\s*/)
        .flatMap((v) =>
          v.includes(" → ") ? [v.slice(v.indexOf(" → ") + 3).trim()] : [],
        );
      if (
        vs.some((v) =>
          /^(?:cancel|stop|never mind|actually[, ]+leave it|no)$/i.test(
            v.trim(),
          ),
        )
      ) {
        request = "";
        texts = [];
      } else texts.push(...vs);
      continue;
    }
    const s = normal(t);
    if (/^(?:stop|cancel|never mind|no|actually[, ]+leave it)[.!]?$/.test(s)) {
      request = "";
      texts = [];
      continue;
    }
    if (
      /\b(?:add|assign|appoint|make|complete|finish|skip)\b/i.test(t) ||
      /^(?:how|did|what if|should|if|when|suppose|don't|do not)\b/i.test(s)
    ) {
      request = t;
      texts = [t];
    } else texts.push(t);
  }
  requireValid(
    !!request && ciProjectWriteIntent(request) === operation(c),
    "Make one explicit CI Project team assignment or phase completion request.",
  );
  return { request, texts };
}
function gate(
  c: Context,
  x: Awaited<ReturnType<typeof state>>,
  values: Values,
) {
  if (operation(c) === "assign_team_member") {
    requireValid(
      isPreActiveProjectStatus(x.project.status),
      "Team assignments are only available on draft, submitted or approved CI Projects.",
    );
    requireValid(
      !x.team.some(
        (t) =>
          t.valid_to === null &&
          t.membership_id === values.target_membership_id &&
          t.team_role === values.target_team_role,
      ),
      "This person already has an active assignment in that role.",
    );
  } else {
    requireValid(
      x.project.status === "active",
      "Only active CI Projects can complete phases.",
    );
    requireValid(
      x.phases.filter((p) => p.status === "in_progress").length === 1 &&
        x.phases.some(
          (p) => p.id === values.target_phase_id && p.status === "in_progress",
        ),
      "Choose the current in-progress phase.",
    );
  }
}
export async function prepareWorkspaceCiProjectBenefit(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { request, texts } = userRequest(c, c.userTexts);
    const { site, unitIds } = await scope(c);
    const projects = await rows(c, "ci_projects", { site_unit_id: unitIds });
    requireValid(
      projects.every((p) => unitIds.includes(p.unit_id)),
      unverifiable,
    );
    const d =
      c.proposal.type === "project.assign_team_member"
        ? c.proposal.project_team_member_assign
        : c.proposal.project_phase_complete;
    const found = resolve(projects, d.target, texts, projectAliases);
    if (found.length !== 1)
      return question(
        "project_reference",
        "Which CI Project?",
        choices(projects, label),
      );
    const project = found[0]!;
    const x = await state(c, project, unitIds);
    const changes: {
      label: string;
      value: string;
      before?: string;
      after?: string;
    }[] = [
      { label: "CI Project", value: label(project) },
      { label: "Status", value: projectStatusLabel(project.status) },
    ];
    const values: Values = { target_project_id: project.id };
    let warning = "";
    let person: Person | undefined;
    if (c.proposal.type === "project.assign_team_member") {
      requireValid(
        isPreActiveProjectStatus(project.status),
        "Team assignments are only available on draft, submitted or approved CI Projects.",
      );
      const d = c.proposal.project_team_member_assign;
      const directory = await people(c);
      const personAliases = (p: Person) => [
        p.display_name ?? "",
        ...(p.membership_id === c.membershipId ? ["Me"] : []),
      ];
      const persons = resolve(directory, d.person, texts, personAliases);
      if (persons.length !== 1)
        return question(
          "project_team_person",
          "Who should join the CI Project team?",
          choices(directory, (p) =>
            p.membership_id === c.membershipId ? "Me" : (p.display_name ?? ""),
          ),
        );
      person = persons[0]!;
      const role = d.role && normal(d.role);
      const roleNamed = roles.filter((r) => texts.some((t) => contains(t, r)));
      // "team member" can be the object rather than the requested role.
      const explicitRole = roleNamed.filter(
        (r) => r !== "member" || roleNamed.length === 1,
      );
      if (
        !role ||
        !roles.includes(role) ||
        explicitRole.length !== 1 ||
        explicitRole[0] !== role ||
        (role === "member" &&
          !texts.some(
            (t) =>
              /\b(?:as|role(?: of)?)\s+(?:a )?member\b/i.test(t) ||
              /^member$/i.test(t.trim()),
          ))
      )
        return question(
          "project_team_role",
          "Which team role should this person have?",
          roles.map((r) => ({
            label: teamRoleLabel(r),
            value: teamRoleLabel(r),
          })),
        );
      values.target_membership_id = person.membership_id;
      values.target_team_role = role;
      gate(c, x, values);
      changes.push(
        { label: "Person", value: visible(person.display_name ?? "") },
        { label: "Role", value: teamRoleLabel(role) },
      );
      if (
        role === "owner" &&
        x.team.some((t) => t.team_role === "owner" && t.valid_to === null)
      )
        warning =
          "This replaces the current project owner assignment(s). Existing owner assignments will be ended.";
    } else {
      requireValid(
        project.status === "active",
        "Only active CI Projects can complete phases.",
      );
      const current = x.phases.filter((p) => p.status === "in_progress");
      requireValid(
        current.length === 1,
        "There is no unique current in-progress phase.",
      );
      const p = current[0]!;
      const d = c.proposal.project_phase_complete;
      const explicitCurrent = texts.some((t) =>
        /\bcurrent(?: in.progress)? phase\b/i.test(t),
      );
      const selected = resolve(x.phases, d.phase, texts, phaseAliases);
      if (
        d.phase &&
        !/^(?:current|current phase)$/i.test(d.phase) &&
        (selected.length !== 1 || selected[0]?.id !== p.id)
      )
        return question(
          "project_phase_reference",
          "Which current phase should be completed?",
          choices(current, (p) => p.title_snapshot),
        );
      if (
        (!d.phase && !explicitCurrent) ||
        (d.phase &&
          /^(?:current|current phase)$/i.test(d.phase) &&
          !explicitCurrent)
      )
        return question(
          "project_phase_reference",
          "Which current phase should be completed?",
          choices(current, (p) => p.title_snapshot),
        );
      if (
        explicitCurrent &&
        x.phases.some(
          (q) =>
            q.id !== p.id && phaseAliases(q).some((n) => contains(request, n)),
        )
      )
        return question(
          "project_phase_reference",
          "Confirm the current phase only.",
          choices(current, (p) => p.title_snapshot),
        );
      values.target_phase_id = p.id;
      values.target_mark_skipped = false;
      gate(c, x, values);
      changes.push(
        { label: "Phase", value: visible(p.title_snapshot) },
        {
          label: "Phase status",
          value: "Changed",
          before: phaseStatusLabel(p.status),
          after: "Completed",
        },
      );
      const next = x.phases
        .filter(
          (q) =>
            q.display_order > p.display_order && q.status === "not_started",
        )
        .sort((a, b) => a.display_order - b.display_order)[0];
      warning =
        "Completing this phase cannot be undone in chat. " +
        (next
          ? "The next phase, " + visible(next.title_snapshot) + ", will start."
          : "There is no next phase.") +
        " This does not complete the CI Project.";
    }
    const plan: CiProjectBenefitPlan = {
      operation: operation(c),
      siteId: site.id,
      projectId: project.id,
      unitId: project.unit_id,
      preparedAt: Date.now(),
      values,
      snapshotHash: hash(x),
      ...x,
      ...(person ? { person } : {}),
    };
    requireValid(
      Buffer.byteLength(JSON.stringify(plan)) <= 36000,
      "This CI Project is too large to approve in chat. Open the Project page.",
    );
    return {
      ok: true as const,
      ciProjectBenefitPlan: plan,
      preview: {
        title:
          operation(c) === "assign_team_member"
            ? "Assign CI Project team member"
            : "Complete CI Project phase",
        target: "CI Projects",
        changes,
        ...(warning ? { note: warning } : {}),
      },
    };
  } catch (e) {
    return exception(e);
  }
}
const locks = new Set<string>();
const attempts = new Map<
  string,
  { expires: number; invalid: boolean; expected?: string }
>();
async function reread(c: Context, p: CiProjectBenefitPlan) {
  requireValid(operation(c) === p.operation, stale);
  const { site, unitIds } = await scope(c);
  requireValid(site.id === p.siteId, stale);
  const list = await rows(c, "ci_projects", {
    id: p.projectId,
    site_unit_id: unitIds,
  });
  requireValid(list.length === 1 && list[0]!.unit_id === p.unitId, stale);
  const x = await state(c, list[0]!, unitIds);
  if (p.operation === "assign_team_member") {
    const found = (await people(c)).filter(
      (y) => y.membership_id === p.values.target_membership_id,
    );
    requireValid(
      found.length === 1 && same(found[0], p.person),
      "The selected person changed or is no longer active at this site.",
    );
  }
  return x;
}
function recovered(
  c: Context,
  p: CiProjectBenefitPlan,
  x: Awaited<ReturnType<typeof state>>,
  expected?: string,
) {
  requireValid(same(x.project, p.project), uncertain);
  if (p.operation === "assign_team_member") {
    requireValid(same(x.phases, p.phases), uncertain);
    const fresh = x.team.filter((t) => !p.team.some((y) => y.id === t.id));
    requireValid(fresh.length === 1, uncertain);
    const t = fresh[0]!;
    requireValid(
      (!expected || t.id === expected) &&
        t.assigned_by_membership_id === c.membershipId &&
        t.membership_id === p.values.target_membership_id &&
        t.team_role === p.values.target_team_role &&
        t.valid_to === null &&
        Date.parse(t.created_at) >= p.preparedAt,
      uncertain,
    );
    const old = x.team.filter((t) => t.id !== fresh[0]!.id);
    const prior = p.team.map((y) =>
      p.values.target_team_role === "owner" &&
      y.valid_to === null &&
      y.team_role === "owner"
        ? { ...y, valid_to: t.valid_from }
        : y,
    );
    requireValid(same(old, prior), uncertain);
    return t.id;
  }
  requireValid(same(x.team, p.team), uncertain);
  const prior = p.phases.find((y) => y.id === p.values.target_phase_id);
  const now = x.phases.find((y) => y.id === p.values.target_phase_id);
  requireValid(
    prior?.status === "in_progress" &&
      now?.status === "completed" &&
      now.completed_at &&
      Date.parse(now.completed_at) >= p.preparedAt,
    uncertain,
  );
  const next = p.phases
    .filter(
      (y) =>
        y.display_order > prior.display_order && y.status === "not_started",
    )
    .sort((a, b) => a.display_order - b.display_order)[0];
  const projected = p.phases.map((y) =>
    y.id === prior.id
      ? {
          ...y,
          status: "completed",
          started_at: y.started_at ?? now.completed_at,
          completed_at: now.completed_at,
        }
      : y.id === next?.id
        ? { ...y, status: "in_progress", started_at: now.completed_at }
        : y,
  );
  requireValid(same(projected, x.phases), uncertain);
  return now.id;
}
function result(p: CiProjectBenefitPlan, x: Awaited<ReturnType<typeof state>>) {
  return {
    ok: true as const,
    id: p.projectId,
    label: label(x.project),
    href: root + "/" + p.projectId,
  };
}
export async function validateCiProjectBenefitReceipt(
  c: Context,
  p: CiProjectBenefitPlan,
  id: string,
) {
  try {
    requireValid(id === p.projectId, stale);
    const x = await reread(c, p);
    recovered(c, p, x);
    return result(p, x);
  } catch (e) {
    return exception(e);
  }
}
function mapError(e: unknown) {
  const code = (e as { code?: string } | null)?.code;
  if (code === "42501") return denied;
  if (
    code === "55000" ||
    code === "P0002" ||
    code === "22023" ||
    code === "23503" ||
    code === "23505" ||
    code === "23514"
  )
    return stale;
  return uncertain;
}
export async function applyWorkspaceCiProjectBenefit(
  c: Context,
  p: CiProjectBenefitPlan,
  token: string,
) {
  const lock = c.organisationId + ":" + p.projectId;
  if (locks.has(lock)) return fail("This CI Project is being saved.");
  locks.add(lock);
  try {
    for (const [k, v] of attempts)
      if (v.expires < Date.now()) attempts.delete(k);
    const k = hash(token),
      previous = attempts.get(k);
    let x = await reread(c, p);
    if (previous) {
      requireValid(!previous.invalid, uncertain);
      recovered(c, p, x, previous.expected);
      return { ...result(p, x), alreadyCreated: true as const };
    }
    gate(c, x, p.values);
    requireValid(hash(x) === p.snapshotHash, stale);
    const attempt: { expires: number; invalid: boolean; expected?: string } = {
      expires: Date.now() + 31 * 60000,
      invalid: false,
    };
    attempts.set(k, attempt);
    let error: unknown;
    try {
      const r =
        p.operation === "assign_team_member"
          ? await c.supabase.rpc("assign_ci_project_team_member", {
              target_project_id: p.projectId,
              target_membership_id: String(p.values.target_membership_id),
              target_team_role: String(p.values.target_team_role),
            })
          : await c.supabase.rpc("complete_project_phase", {
              target_project_id: p.projectId,
              target_phase_id: String(p.values.target_phase_id),
              target_mark_skipped: false,
            });
      error = r.error;
      if (!error) {
        if (
          p.operation === "assign_team_member"
            ? !z.string().uuid().safeParse(r.data).success
            : r.data !== true
        ) {
          attempt.invalid = true;
          return fail(uncertain);
        }
        if (p.operation === "assign_team_member")
          attempt.expected = String(r.data);
      }
    } catch (e) {
      error = e;
    }
    try {
      x = await reread(c, p);
      recovered(c, p, x, attempt.expected);
      return result(p, x);
    } catch {
      return fail(error ? mapError(error) : uncertain);
    }
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}
