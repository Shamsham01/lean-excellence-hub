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
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";
import {
  cardAnswerValues,
  normalizeStrictName as normal,
  resolveStrictName,
  strictNameOptions,
  type StrictNameEntry,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";

export type CiProjectAccessContext = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
};
type Context = CiProjectAccessContext & {
  proposal: WorkspaceCiProjectBenefitProposal;
};
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
type Project = Row<"ci_projects">;
type Team = Row<"ci_project_team_assignments">;
type Phase = Row<"ci_project_phases">;
type Operation = "assign_team_member" | "complete_phase";
export type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
  job_title?: string | null;
  primary_unit_name?: string | null;
  joined_at?: string | null;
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
export const visible = (v: string) =>
  v
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
export const label = (p: Project) =>
  visible([p.project_number, p.title].filter(Boolean).join(" · "));
const same = (a: unknown, b: unknown) => hash(a) === hash(b);
export function hash(x: unknown) {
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
export function question(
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
export function choices(list: StrictNameEntry[]) {
  return strictNameOptions(list)
    .slice(0, 6)
    .map(({ label }) => ({ label, value: label }));
}
export async function workspaceWriteSite(
  c: CiProjectAccessContext,
  siteMessage: string,
  trialMessage: string,
) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(site, siteMessage);
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active)
    requireValid(
      !trial.readOnly &&
        trial.status === "provisioned" &&
        Date.parse(trial.expiresAt) > Date.now(),
      trialMessage,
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
  return site;
}
export async function scope(c: CiProjectAccessContext, charterEdit = false) {
  const site = await workspaceWriteSite(
    c,
    "Choose a specific site before changing a CI Project in chat.",
    "This trial is read-only. CI Projects cannot be changed.",
  );
  const e = await assertPlanModuleWrite("projects");
  requireValid(e.ok, e.ok ? "" : e.error);
  if (!charterEdit)
    requireValid(await currentMemberHasPermission("projects.manage"), denied);
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(resolved.unitIds?.includes(site.id), unverifiable);
  return { site, unitIds: resolved.unitIds! };
}
export async function rows<T extends Table>(
  c: CiProjectAccessContext,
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
export async function permitted(
  c: CiProjectAccessContext,
  p: Project,
  units: string[],
  charterEdit = false,
) {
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
    manage || (charterEdit && p.created_by_membership_id === c.membershipId),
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
export async function people(c: CiProjectAccessContext, withLabels = false) {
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
          ...(withLabels
            ? {
                job_title: p.job_title ?? null,
                primary_unit_name: p.primary_unit_name ?? null,
                joined_at: p.joined_at ?? null,
              }
            : {}),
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
type Slots = {
  operation: Operation;
  target?: string | undefined;
  person?: string | undefined;
  role?: string | undefined;
  phase?: string | undefined;
};
function parseRequest(text: string): Slots | null {
  const r = text
    .trim()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[.!?]$/, "")
    .replace(
      /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:i'd like to\s+|let's\s+)?/i,
      "",
    );
  // A complete slot is captured before resolving any catalogue entry.
  // Delimiters are the operation's grammatical syntax, not name keywords.
  const team = r.match(
    /^(?:add|assign|put|appoint|make)\s+(.+?)\s+(?:to|on|onto)\s+(?:the\s+)?team\s+(?:of|for|on)\s+(.+?)\s+as\s+(?:(?:a|an|the)\s+)?(owner|sponsor|facilitator|member)$/i,
  );
  if (team)
    return {
      operation: "assign_team_member",
      person: team[1],
      target: team[2],
      role: team[3],
    };
  const teamAfter = r.match(
    /^(?:add|assign|put|appoint|make)\s+(.+?)\s+(?:to|on|onto)\s+(?:the\s+)?(.+?)\s+as\s+(?:(?:a|an|the)\s+)?(owner|sponsor|facilitator|member)$/i,
  );
  if (teamAfter)
    return {
      operation: "assign_team_member",
      person: teamAfter[1],
      target: teamAfter[2]!.replace(/\s+team$/i, ""),
      role: teamAfter[3],
    };
  const teamWithoutRole = r.match(
    /^(?:add|assign|put|appoint|make)\s+(.+?)\s+(?:to|on|onto)\s+(?:the\s+)?team\s+(?:of|for|on)\s+(.+)$/i,
  );
  if (teamWithoutRole)
    return {
      operation: "assign_team_member",
      person: teamWithoutRole[1],
      target: teamWithoutRole[2],
    };
  const roleFirst = r.match(
    /^(?:add|assign|put|appoint|make)\s+(.+?)\s+as\s+(?:(?:a|an|the)\s+)?(owner|sponsor|facilitator|member)\s+(?:of|to|on|for)\s+(.+)$/i,
  );
  if (roleFirst)
    return {
      operation: "assign_team_member",
      person: roleFirst[1],
      role: roleFirst[2],
      target: roleFirst[3],
    };
  const next = r.match(/^move\s+(.+?)\s+to\s+the\s+next\s+phase$/i);
  if (next) return { operation: "complete_phase", target: next[1] };
  const phase = r.match(
    /^(?:complete|finish|close)\s+(?:the\s+)?(.+?)\s+(?:of|on|for)\s+(.+)$/i,
  );
  if (phase && (/\bphase\b/i.test(phase[1]!) || /^PROJ-/i.test(phase[2]!))) {
    const named = phase[1]!.replace(/\s+phase$/i, "");
    return {
      operation: "complete_phase",
      target: phase[2],
      phase: /^(?:current(?: in.progress)?|phase|project phase)$/i.test(named)
        ? undefined
        : named,
    };
  }
  const current = r.match(
    /^(?:complete|finish|close)\s+(?:the\s+)?(?:current\s+)?phase\s+(?:of|on|for)\s+(.+)$/i,
  );
  if (current) return { operation: "complete_phase", target: current[1] };
  // Incomplete requests may ask a question, but supply no inferred selectors.
  if (
    /^(?:complete|finish|close)\s+(?:the\s+)?(?:current\s+)?(?:project\s+)?phase(?:\s+[^.]+)?$/i.test(
      r,
    )
  )
    return { operation: "complete_phase" };
  if (
    /^(?:add|assign|put|appoint|make)\s+.+\b(?:ci project team|project team|team of|team for|team on)\b/i.test(
      r,
    )
  )
    return { operation: "assign_team_member" };
  return null;
}
export function ciProjectWithdrawalRequest(text: string): boolean {
  if (!isWithdrawn(text) || /^my answers:/i.test(text)) return false;
  const clauses = text.split(
    /[.!?;\n]+\s*|,\s*(?=(?:actually|no\b|cancel\b|scratch\b|never mind\b|forget\b|don't bother\b|stop\b|leave it\b))/i,
  );
  return clauses
    .slice(0, -1)
    .some((part) => ciProjectWriteIntent(part) !== null);
}
export function ciProjectWriteIntent(text: string): Operation | null {
  if (isWithdrawn(text)) return null;
  const r = text.replace(/[‘’]/g, "'").replace(/["“][^"”]*["”]/g, " ");
  if (
    /\b(?:don't|do not|shouldn't|should not|never|no need|if|when|unless|suppose|imagine|skip|remove|delete)\b/i.test(
      r,
    ) ||
    /^(?:what|how|did|is|should|would it|could we)\b/i.test(r) ||
    /\b(?:add|assign|create|raise|make)\s+(?:(?:an?|the|new|linked|ci|project)\s+)*(?:action|benefit)\b/i.test(
      r,
    ) ||
    /\b(?:add|create|make)\s+(?:(?:an?|the|new|ci|standalone)\s+)*project\b/i.test(
      r,
    ) ||
    /\b(?:complete|finish)\s+(?:(?:an?|the|ci)\s+)*project\b(?!\s+(?:current\s+)?phase\b)/i.test(
      r,
    ) ||
    /\b(?:complete|finish|close)\s+(?:an? |the )?(?:action|gemba walk|5s audit|maturity assessment|skills assessment)\b/i.test(
      r,
    )
  )
    return null;
  return parseRequest(text)?.operation ?? null;
}
type SlotName = "target" | "person" | "role" | "phase";
function cardSlot(prompt: string): SlotName | undefined {
  if (/which ci project/i.test(prompt)) return "target";
  if (/who should join/i.test(prompt)) return "person";
  if (/which team role/i.test(prompt)) return "role";
  if (/which (?:current )?phase|confirm the current phase/i.test(prompt))
    return "phase";
}
function userRequest(c: Context, all: readonly string[]) {
  let request: Slots | null = null;
  let withdrawn = false;
  let bare: string[] = [];
  for (const t of all) {
    if (t.includes("\n\n[Attached:")) {
      request = null;
      bare = [];
      continue;
    }
    if (isWithdrawn(t)) {
      request = null;
      bare = [];
      withdrawn = true;
      continue;
    }
    if (/^my answers:/i.test(t)) {
      if (request) {
        const prompts = t.split(/;\s*\d+\)\s*/);
        const answers = cardAnswerValues(t);
        for (const [i, prompt] of prompts.entries()) {
          const slot = cardSlot(prompt.split(" → ")[0]!);
          const value = answers[i];
          if (slot && value) request[slot] = value;
          else if (value) bare.push(value);
        }
      }
      continue;
    }
    const parsed = ciProjectWriteIntent(t) && parseRequest(t);
    if (parsed) {
      request = parsed;
      bare = [];
      withdrawn = false;
    } else if (
      /^(?:(?:please|actually)[, ]+)?(?:add|assign|put|appoint|make|complete|finish|close|move|skip|how|did|what if|should|if|when|suppose|don't|do not)\b/i.test(
        t,
      )
    ) {
      request = null;
      bare = [];
    } else {
      bare.push(t);
    }
  }
  requireValid(!withdrawn || request, "OK, I won't make that change.");
  requireValid(
    request && request.operation === operation(c),
    "Make one explicit CI Project team assignment or phase completion request.",
  );
  return { request, bare };
}
function resolveSlot<T extends StrictNameEntry>(
  catalogue: T[],
  value: string | null | undefined,
  slot: string | undefined,
  bare: string[],
) {
  // An explicit slot must match exactly. Follow-ups can supply missing slots;
  // they cannot silently shorten a slot already specified by the requester.
  if (slot) return resolveStrictName(slot, value, catalogue);
  const matches = bare.flatMap((text) => {
    const candidate = resolveStrictName(text, value, catalogue);
    return candidate ? [candidate] : [];
  });
  return matches.length && matches.every((x) => x.id === matches[0]!.id)
    ? matches[0]!
    : null;
}
function phaseGate(project: Project, phases: Phase[]) {
  requireValid(
    project.status !== "on_hold",
    "The project is on hold. Resume it on the project page first.",
  );
  requireValid(
    project.status === "active",
    isPreActiveProjectStatus(project.status)
      ? "The project has not started. Start it on the project page first."
      : "Only active CI Projects can complete phases.",
  );
  requireValid(
    phases.length > 0,
    "Phases appear after the project is started.",
  );
  requireValid(
    !phases.every((p) => p.status === "completed" || p.status === "skipped"),
    "All project phases are completed or skipped.",
  );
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
    phaseGate(x.project, x.phases);
    requireValid(
      x.phases.filter((p) => p.status === "in_progress").length === 1 &&
        x.phases.some(
          (p) => p.id === values.target_phase_id && p.status === "in_progress",
        ),
      "Choose the current in-progress phase.",
    );
  }
}
export async function loadCiProjectCatalogue(
  c: CiProjectAccessContext,
  unitIds: string[],
) {
  const projects = await rows(c, "ci_projects", { site_unit_id: unitIds });
  requireValid(
    projects.every((p) => unitIds.includes(p.unit_id)),
    unverifiable,
  );
  const units = await rows(c, "organisation_units", { id: unitIds });
  return projects.map((p) => ({
    id: p.id,
    name: p.title,
    aliases: [p.project_number ?? "", label(p)].filter(Boolean),
    label: visible(
      [
        p.title,
        p.project_number,
        projectStatusLabel(p.status),
        units.find((u) => u.id === p.unit_id)?.name,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    disambiguator: p.created_at,
    project: p,
  }));
}
export async function prepareWorkspaceCiProjectBenefit(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { request, bare } = userRequest(c, c.userTexts);
    const { site, unitIds } = await scope(c);
    const d =
      c.proposal.type === "project.assign_team_member"
        ? c.proposal.project_team_member_assign
        : c.proposal.project_phase_complete;
    const projectCatalogue = await loadCiProjectCatalogue(c, unitIds);
    const found = resolveSlot(projectCatalogue, d.target, request.target, bare);
    if (!found)
      return question(
        "project_reference",
        "Which CI Project? The project name wasn't found exactly.",
        choices(projectCatalogue),
      );
    const project = found.project;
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
      const directoryCatalogue = directory.map((p) => ({
        id: p.membership_id,
        name: p.display_name ?? "",
        aliases: p.membership_id === c.membershipId ? ["Me"] : [],
        person: p,
      }));
      const selectedPerson = resolveSlot(
        directoryCatalogue,
        d.person,
        request.person,
        bare,
      );
      if (!selectedPerson)
        return question(
          "project_team_person",
          "Who should join the CI Project team? The name wasn't found exactly.",
          choices(directoryCatalogue),
        );
      person = selectedPerson.person;
      const role = d.role && normal(d.role);
      const roleCatalogue = roles.map((r) => ({ id: r, name: r }));
      if (
        !role ||
        !roles.includes(role) ||
        !resolveSlot(roleCatalogue, role, request.role, bare)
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
      ) {
        const owners = x.team.filter(
          (t) => t.team_role === "owner" && t.valid_to === null,
        );
        const missing = owners.filter(
          (t) =>
            !directory.some(
              (p) => p.membership_id === t.membership_id && p.display_name,
            ),
        );
        const memberships = missing.length
          ? await rows(c, "organisation_memberships", {
              id: [...new Set(missing.map((t) => t.membership_id))],
            })
          : [];
        const names = [
          ...new Set(
            owners.map(
              (t) =>
                directory.find((p) => p.membership_id === t.membership_id)
                  ?.display_name ??
                memberships.find((p) => p.id === t.membership_id)?.display_name,
            ),
          ),
        ];
        requireValid(
          names.every(Boolean),
          "The current project owner could not be verified. Open the CI Project to check.",
        );
        warning =
          "This replaces " +
          names.map((n) => visible(n!)).join(", ") +
          " as project owner. Existing owner assignments will be ended.";
      }
    } else {
      phaseGate(project, x.phases);
      const current = x.phases.filter((p) => p.status === "in_progress");
      requireValid(
        current.length === 1,
        "There is no unique current in-progress phase.",
      );
      const p = current[0]!;
      const d = c.proposal.project_phase_complete;
      const phaseCatalogue = x.phases.map((p) => ({
        id: p.id,
        name: p.title_snapshot,
        aliases: [p.phase_key_snapshot],
        label: visible(
          [p.title_snapshot, phaseStatusLabel(p.status)].join(" · "),
        ),
        disambiguator: String(p.display_order),
        phase: p,
      }));
      const phaseReplies = bare.filter(
        (t) => !resolveStrictName(t, null, projectCatalogue),
      );
      if (request.phase || phaseReplies.length) {
        const selected = resolveSlot(
          phaseCatalogue,
          d.phase,
          request.phase,
          phaseReplies,
        );
        if (!selected)
          return question(
            "project_phase_reference",
            "Which current phase should be completed? The phase name wasn't found exactly.",
            choices(phaseCatalogue),
          );
        requireValid(
          selected.id === p.id,
          visible(selected.phase.title_snapshot) +
            " is " +
            phaseStatusLabel(selected.phase.status) +
            ". The current phase is " +
            visible(p.title_snapshot) +
            ".",
        );
      } else if (d.phase && !/^(?:current|current phase)$/i.test(d.phase)) {
        // The user asked for the current phase implicitly. A model may repeat
        // the current phase, but must not select any other one.
        requireValid(
          resolveStrictName(p.title_snapshot, d.phase, phaseCatalogue)?.id ===
            p.id,
          "The current phase is " +
            visible(p.title_snapshot) +
            ". Confirm it before completing.",
        );
      }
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
export const locks = new Set<string>();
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
