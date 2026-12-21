import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasGrantPermission } from "@/modules/platform-shell/permissions";
import {
  narrowToActiveSite,
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { callActionRpc } from "@/lib/actions/supabase-untyped";
import { mapActionMutationError } from "@/lib/actions/errors";
import {
  ACTION_STATUSES,
  ACTION_PRIORITIES,
  actionStatusLabel,
  actionPriorityLabel,
  allowedActionTransitions,
  dateInputToDueAt,
  toDateInputValue,
  isActionEditable,
  type ActionStatus,
} from "@/lib/actions/status";
import type {
  WorkspaceActionUpdateProposal,
  WorkspaceQuestionCard,
} from "@/platform/ai/workspace-interactive";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
};
const href = "/platform/actions";
const stale =
  "This action changed since the proposal was prepared. Request a new proposal before approving.";
const key = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const uuid = z.string().uuid();
const detailSchema = z.object({
  id: uuid,
  action_number: z.string(),
  title: z.string(),
  status: z.enum(ACTION_STATUSES),
  priority: z.enum(ACTION_PRIORITIES),
  due_at: z.string().nullable(),
  unit_id: uuid.nullable(),
  site_unit_id: uuid.nullable(),
  version: z.number().int().nonnegative(),
  assignees: z.array(
    z.object({ membership_id: uuid, display_name: z.string() }),
  ),
  permissions: z.object({
    can_update: z.boolean(),
    can_assign: z.boolean(),
    can_complete: z.boolean(),
    can_start: z.boolean(),
    can_reopen: z.boolean(),
    can_cancel: z.boolean(),
  }),
});
type Detail = z.infer<typeof detailSchema>;
type State = {
  status: Detail["status"];
  priority: Detail["priority"];
  dueAt: string | null;
  assignees: string[];
  version: number;
};
type Step = "reopen" | "fields" | "assignee" | "status";
type Entry = {
  id: string;
  number: string;
  title: string;
  unitId: string | null;
  siteUnitId: string;
  before: State;
  after: State;
  steps: Step[];
  requestedAssignee: string | null;
  assigneeLabel: string;
};
export type ActionUpdatePlan = { siteId: string; entries: Entry[] };
export type ActionUpdateProgress = { id: string; completed: number }[];
type Failure = {
  ok: false;
  message: string;
  href?: string;
  questionCard?: WorkspaceQuestionCard;
};
const fail = (
  message: string,
  questionCard?: WorkspaceQuestionCard,
): Failure => ({
  ok: false,
  message,
  href,
  ...(questionCard ? { questionCard } : {}),
});
class PlanError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PlanError(message);
}
const closed = (s: ActionStatus) => s === "completed" || s === "cancelled";
const canonicalDue = (value: string | null) =>
  value === null ? null : new Date(value).toISOString();
const state = (d: Detail): State => ({
  status: d.status,
  priority: d.priority,
  dueAt: canonicalDue(d.due_at),
  assignees: d.assignees.map((a) => a.membership_id).sort(),
  version: d.version,
});
const same = (a: State, b: State) =>
  a.version === b.version &&
  a.status === b.status &&
  a.priority === b.priority &&
  a.dueAt === b.dueAt &&
  JSON.stringify(a.assignees) === JSON.stringify(b.assignees);
const sameAssignee = (a: string[], b: string[]) =>
  JSON.stringify(a) === JSON.stringify(b);
const displayDate = (date: string | null) =>
  toDateInputValue(date).split("-").reverse().join("/") || "No due date";
const visible = (value: string) =>
  value
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .trim();

async function getScope(c: Context) {
  check(
    c.site.mode === "site" &&
      c.site.activeSiteId &&
      c.site.sites.some((s) => s.id === c.site.activeSiteId),
    "Choose a specific site before updating actions.",
  );
  check(
    await currentMemberHasGrantPermission("actions.read"),
    "You do not have permission to read Actions.",
  );
  const scope = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  check(
    scope.unitIds?.includes(c.site.activeSiteId),
    "The active site could not be verified.",
  );
  return {
    siteId: c.site.activeSiteId,
    scope,
    siteName: c.site.sites.find((s) => s.id === c.site.activeSiteId)!.name,
  };
}

async function detail(
  c: Context,
  id: string,
  scope: PortfolioSiteScope,
): Promise<Detail> {
  const { data, error } = await callActionRpc(c.supabase, "get_action_detail", {
    target_action_id: id,
  });
  const parsed = detailSchema.safeParse(data);
  check(!error && parsed.success, "This Action is no longer readable.");
  const d = parsed.data;
  check(
    d.id === id && d.site_unit_id && scope.unitIds?.includes(d.site_unit_id),
    "This Action is not available at the selected site.",
  );
  return d;
}
type Summary = Pick<
  Detail,
  "id" | "action_number" | "title" | "status" | "site_unit_id"
> & { due_at: string | null };
async function summaries(c: Context, scope: PortfolioSiteScope) {
  const rows: Summary[] = [];
  // Page each bounded set of site IDs; never use an unscoped fallback.
  const ids = scope.unitIds ?? [];
  for (let start = 0; start < ids.length; start += 100) {
    const chunk = ids.slice(start, start + 100);
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await narrowToActiveSite(
        c.supabase
          .from("actions")
          .select("id,action_number,title,status,due_at,site_unit_id")
          .eq("organisation_id", c.organisationId),
        { unitIds: chunk },
      )
        .order("id")
        .range(offset, offset + 499);
      check(!error && data, "Actions at this site could not be checked.");
      for (const row of data) {
        if (
          row.action_number &&
          row.site_unit_id &&
          chunk.includes(row.site_unit_id)
        )
          rows.push(row as Summary);
      }
      if (data.length < 500) break;
    }
  }
  return rows;
}
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
async function people(c: Context) {
  const result = new Map<string, Person>();
  for (let page = 1; ; page++) {
    const { data, error } = await c.supabase.rpc(
      "get_people_directory",
      withActiveSiteRpcArgs(
        { target_page: page, target_page_size: 100, target_status: "active" },
        c.site,
      ),
    );
    const payload = data as {
      people?: Person[];
      total_count?: number;
      page_size?: number;
    } | null;
    check(
      !error &&
        payload &&
        Array.isArray(payload.people) &&
        typeof payload.total_count === "number",
      "The site people directory is unavailable. Choose Me, Unassigned, or use the Actions page.",
    );
    for (const person of payload.people)
      if (
        person.status === "active" &&
        uuid.safeParse(person.membership_id).success
      )
        result.set(person.membership_id, person);
    if (
      page * (payload.page_size ?? 100) >= payload.total_count ||
      payload.people.length === 0
    )
      break;
  }
  return [...result.values()];
}
async function resolveAssignee(
  c: Context,
  name: string,
  loadPeople: () => Promise<Person[]>,
) {
  if (key(name) === "me") return { ids: [c.membershipId], label: "Me" };
  if (key(name) === "unassigned") return { ids: [], label: "Unassigned" };
  const matching = (await loadPeople()).filter(
    (p) => p.display_name && key(p.display_name) === key(name),
  );
  check(
    matching.length > 0,
    `I couldn't find “${name}” in the active site people directory.`,
  );
  check(
    matching.length === 1,
    `“${name}” is ambiguous in the active site people directory. Select the assignee in Actions.`,
  );
  return {
    ids: [matching[0]!.membership_id],
    label: visible(matching[0]!.display_name!),
  };
}
function permissionForStatus(d: Detail, to: ActionStatus) {
  return to === "completed"
    ? d.permissions.can_complete
    : to === "in_progress"
      ? d.permissions.can_start
      : to === "cancelled"
        ? d.permissions.can_cancel
        : closed(d.status)
          ? d.permissions.can_reopen
          : d.permissions.can_update;
}
function validateTransition(d: Detail, to: ActionStatus) {
  if (d.status === to) return;
  check(
    allowedActionTransitions(d.status).includes(to),
    "That status change is not allowed from the current state.",
  );
  check(
    permissionForStatus(d, to),
    "You do not have permission to change this Action's status.",
  );
}
function sequence(e: Entry): State[] {
  const states = [e.before];
  for (const step of e.steps) {
    const previous = states.at(-1)!;
    const next = { ...previous, version: previous.version + 1 };
    if (step === "reopen" || step === "status") next.status = e.after.status;
    if (step === "fields") {
      next.priority = e.after.priority;
      next.dueAt = e.after.dueAt;
    }
    if (step === "assignee") next.assignees = e.after.assignees;
    states.push(next);
  }
  return states;
}
function stepAllowed(d: Detail, step: Step, e: Entry) {
  if (step === "reopen" || step === "status") {
    validateTransition(d, e.after.status);
    return;
  }
  check(isActionEditable(d.status), "This action is closed. Reopen it first.");
  check(
    step === "fields" ? d.permissions.can_update : d.permissions.can_assign,
    step === "fields"
      ? "You do not have permission to edit this Action."
      : "You do not have permission to assign this Action.",
  );
}
export async function prepareWorkspaceActionUpdate(
  c: Context & { proposal: WorkspaceActionUpdateProposal },
) {
  try {
    const { siteId, scope, siteName } = await getScope(c);
    const rows = await summaries(c, scope);
    const entries: Entry[] = [];
    const changes: { label: string; value: string }[] = [];
    let directory: Promise<Person[]> | undefined;
    const loadPeople = () => (directory ??= people(c));
    for (const request of c.proposal.action.updates) {
      const number = rows.filter(
        (r) => key(r.action_number) === key(request.action),
      );
      const matches = number.length
        ? number
        : rows.filter((r) => key(r.title) === key(request.action));
      if (matches.length === 0)
        return fail(
          `I couldn't find an action called “${request.action}” at this site.`,
        );
      if (matches.length > 1) {
        const options = matches.slice(0, 6).map((r) => ({
          label: `${visible(r.action_number)} · ${actionStatusLabel(r.status)} · ${displayDate(r.due_at)}`,
          value: r.action_number,
        }));
        return fail(
          `“${request.action}” is ambiguous. Choose an Action number: ${options.map((o) => o.label).join("; ")}${matches.length > 6 ? "; more matches are available on the Actions page." : "."}`,
          {
            questions: [
              {
                id: "action-reference",
                prompt: "Which Action should be updated?",
                field_key: "action_reference",
                options,
                allow_custom: true,
              },
            ],
          },
        );
      }
      const row = matches[0]!;
      check(
        !entries.some((e) => e.id === row.id),
        "The same Action was selected more than once.",
      );
      const d = await detail(c, row.id, scope);
      check(
        d.action_number === row.action_number &&
          (number.length > 0 || key(d.title) === key(request.action)),
        stale,
      );
      check(
        d.status !== "verified",
        "Verified Actions cannot be changed from chat.",
      );
      const before = state(d);
      const status = request.status ?? before.status;
      validateTransition(d, status);
      const reopen = closed(before.status) && status === "open";
      const dueAt = request.clear_due_date
        ? null
        : request.due_date !== null &&
            request.due_date !== toDateInputValue(before.dueAt)
          ? dateInputToDueAt(request.due_date)
          : before.dueAt;
      const priority = request.priority ?? before.priority;
      const wantsFields =
        request.clear_due_date ||
        request.due_date !== null ||
        request.priority !== null;
      if (wantsFields || request.assignee !== null)
        check(
          isActionEditable(d.status) || reopen,
          "This action is closed. Reopen it first.",
        );
      if (wantsFields)
        check(
          d.permissions.can_update,
          "You do not have permission to edit this Action.",
        );
      let assignees = before.assignees,
        assigneeLabel =
          d.assignees.map((a) => visible(a.display_name)).join(", ") ||
          "Unassigned";
      if (request.assignee !== null) {
        check(
          d.permissions.can_assign,
          "You do not have permission to assign this Action.",
        );
        const resolved = await resolveAssignee(c, request.assignee, loadPeople);
        assignees = resolved.ids;
        assigneeLabel = resolved.label;
      }
      const steps: Step[] = [];
      if (reopen) steps.push("reopen");
      if (dueAt !== before.dueAt || priority !== before.priority)
        steps.push("fields");
      if (!sameAssignee(assignees, before.assignees)) steps.push("assignee");
      if (status !== before.status && !reopen) steps.push("status");
      const after: State = {
        status,
        dueAt,
        priority,
        assignees,
        version: before.version + steps.length,
      };
      const e: Entry = {
        id: d.id,
        number: d.action_number,
        title: d.title,
        unitId: d.unit_id,
        siteUnitId: d.site_unit_id!,
        before,
        after,
        steps,
        requestedAssignee: request.assignee,
        assigneeLabel,
      };
      entries.push(e);
      changes.push({
        label: `${visible(d.action_number)} · ${visible(d.title)}`,
        value:
          [
            status !== before.status
              ? `${actionStatusLabel(before.status)} → ${actionStatusLabel(status)}`
              : "",
            dueAt !== before.dueAt
              ? dueAt === null
                ? "Due cleared"
                : `Due ${displayDate(before.dueAt)} → ${displayDate(dueAt)}`
              : "",
            priority !== before.priority
              ? `Priority ${actionPriorityLabel(before.priority)} → ${actionPriorityLabel(priority)}`
              : "",
            !sameAssignee(assignees, before.assignees)
              ? `Assignee ${d.assignees.map((a) => visible(a.display_name)).join(", ") || "Unassigned"} → ${assigneeLabel}`
              : "",
          ]
            .filter(Boolean)
            .join("; ") || "Already up to date",
      });
    }
    if (entries.every((e) => !e.steps.length))
      return fail(
        "These actions are already up to date. Nothing needs changing.",
      );
    return {
      ok: true as const,
      actionUpdatePlan: { siteId, entries },
      preview: {
        title: `Review action changes for ${siteName}`,
        target: "Actions",
        changes,
      },
    };
  } catch (e) {
    return fail(
      e instanceof PlanError
        ? e.message
        : "Actions at this site could not be checked.",
    );
  }
}

function indexOfState(d: Detail, e: Entry) {
  check(
    d.id === e.id &&
      d.action_number === e.number &&
      d.title === e.title &&
      d.unit_id === e.unitId &&
      d.site_unit_id === e.siteUnitId,
    stale,
  );
  const index = sequence(e).findIndex((s) => same(s, state(d)));
  check(index >= 0, stale);
  return index;
}
const pending = new Set<string>();
export async function applyWorkspaceActionUpdate(
  c: Context & {
    plan: ActionUpdatePlan;
    progress: ActionUpdateProgress;
    rememberProgress: (p: ActionUpdateProgress) => void;
  },
) {
  const lock = JSON.stringify([c.organisationId, c.plan.siteId]);
  if (pending.has(lock))
    return fail("Another Action update is being saved. Retry shortly.");
  pending.add(lock);
  try {
    const { siteId, scope } = await getScope(c);
    const { entries } = c.plan;
    check(
      c.plan.siteId === siteId &&
        entries.length >= 1 &&
        entries.length <= 5 &&
        new Set(entries.map((e) => e.id)).size === entries.length,
      stale,
    );
    let directory: Promise<Person[]> | undefined;
    const loadPeople = () => (directory ??= people(c));
    const progress: ActionUpdateProgress = [];
    // Revalidate every entry before any mutation, including the exact version
    // expected after each known step. Unexpected changes fail closed.
    for (const e of entries) {
      const d = await detail(c, e.id, scope);
      const index = indexOfState(d, e);
      check(
        index >= (c.progress.find((p) => p.id === e.id)?.completed ?? 0),
        stale,
      );
      for (const step of e.steps.slice(index)) {
        // For pre-flight, inspect the permission flags now. The fresh detail
        // check just before each actual step handles permission changes.
        if (step === "reopen" || step === "status")
          check(
            permissionForStatus(d, e.after.status),
            "You do not have permission to change this Action's status.",
          );
        else
          check(
            step === "fields"
              ? d.permissions.can_update
              : d.permissions.can_assign,
            "You do not have permission to change this Action.",
          );
      }
      if (
        e.steps.slice(index).includes("assignee") &&
        e.requestedAssignee !== null
      ) {
        const resolved = await resolveAssignee(
          c,
          e.requestedAssignee,
          loadPeople,
        );
        check(sameAssignee(resolved.ids, e.after.assignees), stale);
      }
      progress.push({ id: e.id, completed: index });
    }
    const already = entries.every(
      (e, i) => progress[i]!.completed === e.steps.length,
    );
    const save = () => c.rememberProgress(progress.map((p) => ({ ...p })));
    const failed = (i: number, message: string) => {
      save();
      const updated = entries
        .filter(
          (e, j) =>
            j !== i &&
            e.steps.length > 0 &&
            progress[j]!.completed === e.steps.length,
        )
        .map((e) => visible(e.number));
      const remaining = entries
        .slice(i + 1)
        .filter((e, j) => progress[i + 1 + j]!.completed < e.steps.length)
        .map((e) => visible(e.number));
      const partial = progress[i]!.completed;
      return {
        ok: false as const,
        message: `${updated.length ? "Updated: " + updated.join(", ") + ". " : ""}Could not finish ${visible(entries[i]!.number)}. ${partial ? partial + " step(s) confirmed. " : ""}${message}${remaining.length ? " Not attempted: " + remaining.join(", ") + "." : ""}`,
        progress,
      };
    };
    for (const [i, e] of entries.entries()) {
      const p = progress[i]!;
      while (p.completed < e.steps.length) {
        try {
          const d = await detail(c, e.id, scope);
          const index = indexOfState(d, e);
          check(index >= p.completed, stale);
          if (index > p.completed) {
            p.completed = index;
            save();
            continue;
          }
          const step = e.steps[index]!;
          stepAllowed(d, step, e);
          const expected = sequence(e)[index + 1]!;
          let rpc: string;
          let args: Record<string, unknown> = { target_action_id: e.id };
          if (step === "fields") {
            rpc = "update_action";
            args = {
              ...args,
              target_title: null,
              target_description: null,
              target_priority:
                d.priority === expected.priority ? null : expected.priority,
              target_due_at:
                state(d).dueAt === expected.dueAt ? null : expected.dueAt,
              target_clear_due_at:
                state(d).dueAt !== expected.dueAt && expected.dueAt === null,
              target_expected_version: d.version,
            };
          } else if (step === "assignee") {
            rpc = "set_action_assignee";
            args = {
              ...args,
              target_membership_id: expected.assignees[0] ?? null,
            };
          } else {
            rpc =
              expected.status === "completed"
                ? "complete_action"
                : step === "reopen"
                  ? "reopen_action"
                  : "transition_action_status";
            args = {
              ...args,
              target_expected_version: d.version,
              ...(rpc === "transition_action_status"
                ? { target_to_status: expected.status }
                : {}),
            };
          }
          const { data, error } = await callActionRpc(c.supabase, rpc, args);
          if (error || data !== true)
            return failed(i, mapActionMutationError(error));
          const refreshed = await detail(c, e.id, scope);
          check(indexOfState(refreshed, e) === index + 1, stale);
          p.completed = index + 1;
          save();
        } catch (e) {
          return failed(
            i,
            e instanceof PlanError ? e.message : mapActionMutationError(e),
          );
        }
      }
    }
    return {
      ok: true as const,
      id: entries[0]!.id,
      label: entries.map((e) => visible(e.number)).join(", "),
      multiple: entries.length > 1,
      already,
    };
  } catch (e) {
    return fail(
      e instanceof PlanError
        ? e.message
        : "The Action changes could not be verified.",
    );
  } finally {
    pending.delete(lock);
  }
}
