import "server-only";
import { z } from "zod";
import {
  isActionProjectStatus,
  projectStatusLabel,
} from "@/lib/projects/status";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { formatActionReference, dateInputToDueAt } from "@/lib/actions/status";
import type {
  WorkspaceProjectActionProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceProjectActionProposal;
};
type Row = Pick<
  Database["public"]["Tables"]["ci_projects"]["Row"],
  "id" | "project_number" | "title" | "status"
>;
export type ProjectActionPlan = {
  siteId: string;
  projectId: string;
  label: string;
  status: string;
  updatedAt: string;
  unitId: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  readableActionIds: string[];
  linkedActionIds: string[];
  preparedAt: number;
};
const unverifiable =
  "The Action could not be verified safely. Check the CI Project before trying again.";
const linksUnverifiable =
  "The linked Actions could not be verified safely. Check the CI Project before trying again.";
const closed =
  "That CI Project is completed or cancelled, so it cannot take new Actions.";
const stale =
  "This CI Project changed since the proposal was prepared. Request a new proposal before approving.";
const denied = "You do not have permission to create Actions for CI Projects.";
const fail = (message: string, href?: string) => ({
  ok: false as const,
  message,
  ...(href ? { href } : {}),
});
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const label = (r: Row) =>
  [r.project_number, r.title].filter(Boolean).join(" · ");
function choices(rows: Row[]) {
  return rows
    .filter(
      (r) =>
        r.project_number &&
        rows.filter(
          (o) => key(o.project_number ?? "") === key(r.project_number!),
        ).length === 1,
    )
    .slice(0, 6)
    .map((r) => ({
      label: label(r)
        .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
        .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
        .trim()
        .slice(0, 160),
      value: r.project_number!,
    }));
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
          id: "project_action_q",
          field_key: field,
          prompt,
          options,
          allow_custom: true,
        },
      ],
    },
  };
}
async function scope(c: Context) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before creating an Action for a CI Project in chat.",
  );
  for (const moduleCode of ["projects", "actions"] as const) {
    const entitlement = await assertPlanModuleWrite(moduleCode);
    requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  }
  requireValid(await currentMemberHasPermission("projects.manage"), denied);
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
async function rows(c: Context, unitIds: string[]) {
  const result: Row[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await c.supabase
      .from("ci_projects")
      .select("id,project_number,title,status")
      .eq("organisation_id", c.organisationId)
      .in("site_unit_id", unitIds)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!error && data, unverifiable);
    result.push(...data);
    if (data.length < 500) return result;
  }
}
async function readState(c: Context, id: string, unitIds: string[]) {
  const { data, error } = await c.supabase
    .from("ci_projects")
    .select(
      "id,project_number,title,status,updated_at,unit_id,site_unit_id,created_by_membership_id",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", unitIds)
    .maybeSingle();
  requireValid(!error && data, unverifiable);
  return data;
}
async function permitted(unitId: string, unitIds: string[]) {
  requireValid(
    unitIds.includes(unitId),
    "That CI Project belongs to another site's unit, so its Action would be outside this site. Use the Project page instead.",
  );
  requireValid(
    (await currentMemberHasScopedPermission("projects.manage")) ||
      (await currentMemberHasScopedPermission("projects.manage", unitId)),
    denied,
  );
  requireValid(
    (await currentMemberHasScopedPermission("actions.create")) ||
      (await currentMemberHasScopedPermission("actions.create", unitId)),
    "You do not have permission to create Actions in this CI Project's unit.",
  );
}
type Action = Pick<
  Database["public"]["Tables"]["actions"]["Row"],
  | "id"
  | "action_number"
  | "title"
  | "description"
  | "due_at"
  | "priority"
  | "unit_id"
  | "site_unit_id"
  | "created_by_membership_id"
  | "created_at"
  | "status"
>;
const actionFields =
  "id,action_number,title,description,due_at,priority,unit_id,site_unit_id,created_by_membership_id,created_at,status" as const;
type Link = { id: string; action: Action | null };
async function links(c: Context, projectId: string): Promise<Link[]> {
  try {
    const found: Link[] = [];
    for (let offset = 0; ; offset += 500) {
      const r = await c.supabase
        .from("ci_project_action_context")
        .select(
          "action_id,project_phase_id,created_by_membership_id,created_at",
        )
        .eq("organisation_id", c.organisationId)
        .eq("project_id", projectId)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, linksUnverifiable);
      for (let start = 0; start < r.data.length; start += 100) {
        const ids = r.data.slice(start, start + 100).map((l) => l.action_id);
        const a = await c.supabase
          .from("actions")
          .select(actionFields)
          .eq("organisation_id", c.organisationId)
          .in("id", ids)
          .range(0, ids.length - 1);
        requireValid(!a.error && a.data, linksUnverifiable);
        for (const id of ids)
          found.push({
            id,
            action: a.data.find((row) => row.id === id) ?? null,
          });
      }
      if (r.data.length < 500) return found;
    }
  } catch {
    throw new ScheduleRefusal(linksUnverifiable);
  }
}
async function readAction(c: Context, id: string) {
  const r = await c.supabase
    .from("actions")
    .select(actionFields)
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .maybeSingle();
  requireValid(!r.error, unverifiable);
  return r.data;
}
export async function prepareWorkspaceProjectAction(
  c: Context & { userTexts: readonly string[] },
) {
  let projectHref: string | undefined;
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.project_action;
    const all = await rows(c, unitIds);
    const requested = new Set(
      (c.userTexts.at(-1) ?? "").match(/\bPROJ-\d{4}-\d+\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail("Create an Action for one CI Project per proposal.");
    if (!d.target)
      return question(
        "project_reference",
        "Which CI Project would you like to create an Action for?",
        choices([
          ...all.filter((r) => isActionProjectStatus(r.status)),
          ...all.filter((r) => !isActionProjectStatus(r.status)),
        ]),
      );
    const numbers = all.filter(
      (r) => key(r.project_number ?? "") === key(d.target!),
    );
    const matches = numbers.length
      ? numbers
      : all.filter(
          (r) =>
            key(r.title) === key(d.target!) || key(label(r)) === key(d.target!),
        );
    if (!matches.length)
      return fail("I couldn't find that CI Project at this site.");
    if (matches.length > 1) {
      const opts = choices(matches);
      return opts.length >= 1
        ? question(
            "project_reference",
            "Which CI Project did you mean? Please use its Project number.",
            opts,
          )
        : fail(
            "That CI Project reference is ambiguous. Please use its Project number.",
          );
    }
    const row = await readState(c, matches[0]!.id, unitIds);
    projectHref = "/platform/projects/" + row.id;
    await permitted(row.unit_id, unitIds);
    requireValid(isActionProjectStatus(row.status), closed);
    const supplied = (v: string | null): v is string =>
      !!v && c.userTexts.some((text) => key(text).includes(key(v)));
    if (!supplied(d.title))
      return question("action_title", "What should the Action be called?");
    if (d.description !== null && !supplied(d.description))
      return question(
        "action_description",
        "What description would you like to add to the Action?",
      );
    const existing = await links(c, row.id);
    const unit = await c.supabase
      .from("organisation_units")
      .select("name")
      .eq("organisation_id", c.organisationId)
      .eq("id", row.unit_id)
      .maybeSingle();
    requireValid(!unit.error && unit.data, unverifiable);
    const title = d.title;
    const description = d.description;
    const dueAt = d.due_date ? dateInputToDueAt(d.due_date) : null;
    const plan: ProjectActionPlan = {
      siteId: site.id,
      projectId: row.id,
      label: label(row),
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.unit_id,
      title,
      description,
      dueAt,
      linkedActionIds: existing.map((l) => l.id).sort(),
      readableActionIds: existing
        .filter((l) => l.action)
        .map((l) => l.id)
        .sort(),
      preparedAt: Date.now(),
    };
    const titles = existing.flatMap((l) => (l.action ? [l.action.title] : []));
    const note = existing.length
      ? `This CI Project already has ${existing.length} linked Action(s)${titles.length ? ": " + titles.slice(0, 6).join("; ") : ""}${titles.length > 6 ? "; and more" : ""}. A new Action will be added.`
      : "The Action is created inside the CI Project. Open it to assign an owner, add labels, a checklist or evidence.";
    return {
      ok: true as const,
      projectActionPlan: plan,
      preview: {
        title: "Create Action for CI Project for " + site.name,
        target: "Actions",
        changes: [
          { label: "CI Project", value: plan.label },
          {
            label: "Project status",
            value: projectStatusLabel(row.status) + " (unchanged)",
          },
          { label: "Action title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          { label: "Priority", value: "Normal" },
          {
            label: "Due date",
            value: dueAt
              ? new Date(dueAt).toLocaleDateString("en-GB", { timeZone: "UTC" })
              : "No due date",
          },
          { label: "Action unit", value: unit.data.name },
          { label: "Assignee", value: "Not assigned" },
          { label: "Action status", value: "Open" },
        ],
        note,
      },
    };
  } catch (e) {
    return fail(exception(e).message, projectHref);
  }
}
function mapProjectActionError(code: string) {
  if (code === "42501") return denied;
  if (code === "55000") return closed;
  if (code === "P0002") return "I couldn't find that CI Project at this site.";
  return "The Action could not be created for this CI Project.";
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceProjectAction(
  c: Context,
  p: ProjectActionPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.projectId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("This CI Project Action is already being saved.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k);
  const remember = (id?: string) =>
    attempts.set(attemptKey, {
      until: p.preparedAt + 31 * 60 * 1000,
      ...(id ? { id } : {}),
    });
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    const row = await readState(c, p.projectId, unitIds);
    await permitted(row.unit_id, unitIds);
    requireValid(row.unit_id === p.unitId, stale);
    const existing = await links(c, p.projectId);
    const success = async (
      id: string,
      alreadyCreated = false,
      linkUnverified = false,
    ) => {
      let b: Awaited<ReturnType<typeof readAction>> = null;
      try {
        b = await readAction(c, id);
      } catch {
        /* known success: never dispatch again */
      }
      return {
        ok: true as const,
        id,
        label: formatActionReference(b?.action_number, b?.title ?? p.title),
        href: b ? "/platform/actions/" + id : "/platform/actions",
        ...(linkUnverified
          ? {
              warning:
                "The Action was created, but its Project link could not be verified. Check the Project page.",
            }
          : b && !unitIds.includes(b.site_unit_id ?? "")
            ? { warning: "The Action was created on the Project's unit." }
            : {}),
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    const recover = async (list: Link[]) => {
      const fresh = list.filter((l) => !p.linkedActionIds.includes(l.id));
      if (!fresh.length) return null;
      const matches: string[] = [];
      for (const l of fresh) {
        const b = l.action;
        if (
          b &&
          b.created_by_membership_id === c.membershipId &&
          Date.parse(b.created_at) >= p.preparedAt &&
          b.title === p.title &&
          b.description === p.description &&
          (b.due_at ? Date.parse(b.due_at) : null) ===
            (p.dueAt ? Date.parse(p.dueAt) : null) &&
          b.priority === "normal" &&
          b.unit_id === p.unitId
        )
          matches.push(l.id);
      }
      if (matches.length !== 1 || fresh.length !== 1) return fail(unverifiable);
      const id = matches[0]!;
      remember(id);
      return success(id, true);
    };
    const prior = attempts.get(attemptKey);
    if (prior?.id)
      return success(prior.id, true, !existing.some((l) => l.id === prior.id));
    requireValid(
      p.linkedActionIds.every((id) => existing.some((l) => l.id === id)) &&
        p.readableActionIds.every((id) =>
          existing.some((l) => l.id === id && l.action),
        ),
      stale,
    );
    const recovered = await recover(existing);
    if (recovered) return recovered;
    if (prior) return fail(unverifiable);
    requireValid(isActionProjectStatus(row.status), closed);
    requireValid(
      row.status === p.status && row.updated_at === p.updatedAt,
      stale,
    );
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("create_project_action", {
        target_project_id: p.projectId,
        target_title: p.title,
        target_priority: "normal",
        ...(p.description !== null
          ? { target_description: p.description }
          : {}),
        ...(p.dueAt ? { target_due_at: p.dueAt } : {}),
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        const id = r.data!;
        remember(id);
        try {
          const linked = await links(c, p.projectId);
          return success(id, false, !linked.some((l) => l.id === id));
        } catch {
          return success(id, false, true);
        }
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    const after = await recover(await links(c, p.projectId));
    if (after) return after;
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "P0002", "22023", "23514", "55000"].includes(code)) {
      attempts.delete(attemptKey);
      return fail(mapProjectActionError(code));
    }
    return fail(unverifiable);
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
