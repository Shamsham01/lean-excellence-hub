import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type {
  WorkspaceProblemSolvingActionProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";

import { dateInputToDueAt } from "@/lib/actions/status";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import { normalizeStrictName } from "./strict-name-match";
import {
  caseNameCatalogue,
  resolveCaseProposal,
  earlyCaseSlots,
  groundCaseReference,
  problemSolvingRequestWithdrawn,
  groundCatalogueReference,
  nameSlot,
} from "./problem-solving-name-slots";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceProblemSolvingActionProposal;
};
export type ProblemSolvingActionPlan = {
  siteId: string;
  caseId: string;
  caseLabel: string;
  status: string;
  updatedAt: string;
  unitId: string;
  title: string;
  description: string | null;
  expectedResult: string | null;
  role: Role;
  itemId: string;
  itemLabel: string;
  priority: string;
  dueAt: string | null;
  assigneeId: string;
  assigneeLabel: string;
  existingActionIds: string[];
  preparedAt: number;
};
const caseUnverifiable =
  "The Problem Solving cases could not be verified safely. Check the Problem Solving portfolio before trying again.";
const existingUnverifiable =
  "The existing linked actions could not be verified safely. Check the case before trying again.";
const unverifiable =
  "The linked action could not be verified safely. Check the case before trying again.";
const stale =
  "This Problem Solving case changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to manage this Problem Solving case or assign its linked action.";
const notFound = "I couldn't find that Problem Solving case at this site.";
const inactive =
  "Only draft or active Problem Solving cases can accept linked actions.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const eligible = (r: { status: string }) =>
  ["draft", "active"].includes(r.status);

const caseFields =
  "id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,facilitator_membership_id,updated_at" as const;
type CaseRow = Pick<
  Database["public"]["Tables"]["problem_solving_cases"]["Row"],
  | "id"
  | "case_number"
  | "title"
  | "status"
  | "organisation_unit_id"
  | "site_unit_id"
  | "owner_membership_id"
  | "facilitator_membership_id"
  | "updated_at"
>;
const label = (r: CaseRow) =>
  [r.case_number, r.title].filter(Boolean).join(" · ");
function choices(rows: CaseRow[], all: CaseRow[]) {
  return rows
    .flatMap((r) => {
      const value = r.case_number || r.title;
      if (
        value.length > 160 ||
        /[<>\p{Cc}\p{Cf}]/u.test(value) ||
        /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(value)
      )
        return [];
      // A number must be unique, and a numberless draft must have a unique title.
      if (
        all.filter((o) =>
          r.case_number
            ? key(o.case_number ?? "") === key(value)
            : key(o.title) === key(value) ||
              key(o.case_number ?? "") === key(value),
        ).length !== 1
      )
        return [];
      return [
        {
          label: label(r)
            .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
            .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
            .slice(0, 160)
            .trim(),
          value,
        },
      ];
    })
    .slice(0, 6);
}
function question(
  field: WorkspaceQuestion["field_key"],
  prompt: string,
  options: WorkspaceQuestion["options"] = [],
  allowCustom = true,
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "current_condition_q",
          field_key: field,
          prompt,
          options,
          allow_custom: allowCustom,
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
    "Choose a specific site before adding a linked action to a Problem Solving case in chat.",
  );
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
async function cases(c: Context, unitIds: string[]) {
  try {
    const result: CaseRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const r = await c.supabase
        .from("problem_solving_cases")
        .select(caseFields)
        .eq("organisation_id", c.organisationId)
        .in("site_unit_id", unitIds)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, caseUnverifiable);
      result.push(...r.data);
      if (r.data.length < 500) return result;
    }
  } catch {
    throw new ScheduleRefusal(caseUnverifiable);
  }
}
async function readCase(c: Context, id: string, unitIds: string[]) {
  const r = await c.supabase
    .from("problem_solving_cases")
    .select(caseFields)
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .in("site_unit_id", unitIds)
    .maybeSingle();
  requireValid(!r.error, caseUnverifiable);
  return r.data;
}
async function permitted(c: Context, row: CaseRow, unitIds: string[]) {
  requireValid(unitIds.includes(row.organisation_unit_id), denied);
  requireValid(
    row.owner_membership_id === c.membershipId ||
      (await currentMemberHasScopedPermission("problem_solving.manage")) ||
      (await currentMemberHasScopedPermission(
        "problem_solving.manage",
        row.organisation_unit_id,
      )),
    denied,
  );
  requireValid(
    (await currentMemberHasScopedPermission("actions.create")) ||
      (await currentMemberHasScopedPermission(
        "actions.create",
        row.organisation_unit_id,
      )),
    "You do not have permission to create Actions in this case's unit.",
  );
}
type Role = NonNullable<
  WorkspaceProblemSolvingActionProposal["problem_solving_action"]["context_role"]
>;
type Parent = { id: string; label: string };
const visible = (s: string) =>
  s
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
    .trim();
async function parents(c: Context, id: string, role: Role): Promise<Parent[]> {
  const found: Parent[] = [];
  for (let offset = 0; ; offset += 500) {
    if (role === "containment") {
      const r = await c.supabase
        .from("problem_solving_containments")
        .select("id,description")
        .eq("organisation_id", c.organisationId)
        .eq("problem_solving_case_id", id)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, existingUnverifiable);
      found.push(...r.data.map((x) => ({ id: x.id, label: x.description })));
      if (r.data.length < 500) return found;
    } else if (role === "countermeasure") {
      const r = await c.supabase
        .from("problem_solving_countermeasures")
        .select("id,title")
        .eq("organisation_id", c.organisationId)
        .eq("problem_solving_case_id", id)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, existingUnverifiable);
      found.push(...r.data.map((x) => ({ id: x.id, label: x.title })));
      if (r.data.length < 500) return found;
    } else {
      const r = await c.supabase
        .from("problem_solving_sustainment_items")
        .select("id,what")
        .eq("organisation_id", c.organisationId)
        .eq("case_id", id)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, existingUnverifiable);
      found.push(...r.data.map((x) => ({ id: x.id, label: x.what })));
      if (r.data.length < 500) return found;
    }
  }
}
type Link = Pick<
  Database["public"]["Tables"]["problem_solving_action_context"]["Row"],
  | "action_id"
  | "context_role"
  | "containment_id"
  | "countermeasure_id"
  | "sustainment_item_id"
  | "created_by_membership_id"
  | "problem_solving_case_id"
>;
type Action = Pick<
  Database["public"]["Tables"]["actions"]["Row"],
  | "id"
  | "title"
  | "description"
  | "expected_result"
  | "priority"
  | "due_at"
  | "unit_id"
  | "created_by_membership_id"
  | "created_at"
>;
type LinkedAction = { link: Link; action: Action | null; id: string };
const actionFields =
  "id,title,description,expected_result,priority,due_at,unit_id,created_by_membership_id,created_at" as const;
async function items(c: Context, id: string): Promise<LinkedAction[]> {
  const found: LinkedAction[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_action_context")
      .select(
        "action_id,context_role,containment_id,countermeasure_id,sustainment_item_id,created_by_membership_id,problem_solving_case_id",
      )
      .eq("organisation_id", c.organisationId)
      .eq("problem_solving_case_id", id)
      .order("action_id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, existingUnverifiable);
    for (let start = 0; start < r.data.length; start += 100) {
      const links = r.data.slice(start, start + 100);
      const a = await c.supabase
        .from("actions")
        .select(actionFields)
        .eq("organisation_id", c.organisationId)
        .in(
          "id",
          links.map((x) => x.action_id),
        )
        .range(0, links.length - 1);
      requireValid(!a.error && a.data, existingUnverifiable);
      for (const link of links)
        found.push({
          link,
          id: link.action_id,
          action: a.data.find((x) => x.id === link.action_id) ?? null,
        });
    }
    if (r.data.length < 500) return found;
  }
}
type Person = {
  membership_id: string;
  display_name: string | null;
  status: string;
};
async function resolveAssignee(
  c: Context,
  name: string | null,
  strict = false,
) {
  const normalize = strict ? normalizeStrictName : key;
  if (name === null || normalize(name) === "me")
    return { id: c.membershipId, label: "Me" };
  const result = new Map<string, Person>();
  for (let page = 1; ; page++) {
    const r = await c.supabase.rpc(
      "get_people_directory",
      withActiveSiteRpcArgs(
        { target_page: page, target_page_size: 100, target_status: "active" },
        c.site,
      ),
    );
    const payload = r.data as {
      people?: Person[];
      total_count?: number;
      page_size?: number;
    } | null;
    requireValid(
      !r.error &&
        payload &&
        Array.isArray(payload.people) &&
        typeof payload.total_count === "number",
      "The site people directory is unavailable.",
    );
    for (const p of payload.people)
      if (
        p.status === "active" &&
        z.string().uuid().safeParse(p.membership_id).success &&
        p.display_name &&
        normalize(p.display_name) === normalize(name)
      )
        result.set(p.membership_id, p);
    if (
      page * (payload.page_size ?? 100) >= payload.total_count ||
      !payload.people.length
    )
      break;
  }
  requireValid(
    result.size === 1,
    "The assignee was not uniquely found in the active site directory. Try the exact name or Me.",
  );
  const person = [...result.values()][0]!;
  return { id: person.membership_id, label: visible(person.display_name!) };
}
// Match only user answers, not generated question text (same workspace
// serialization as the standalone Benefit flow).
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

export async function prepareWorkspaceProblemSolvingAction(
  c: Context & { userTexts: readonly string[] },
) {
  if (problemSolvingRequestWithdrawn(c.userTexts, "action"))
    return fail("OK, I won't make that change.");
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.problem_solving_action;
    const all = await cases(c, unitIds);
    const userTexts = userAnswerTexts(c.userTexts);
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    const requested = new Set(
      latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail(
        "Add a linked action to one Problem Solving case per proposal.",
      );
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case is this linked action for?",
        choices(all.filter(eligible), all),
      );
    if (!d.target) return askCase();
    const numbers = all.filter(
      (r) =>
        r.case_number &&
        normalizeStrictName(r.case_number) === normalizeStrictName(d.target!),
    );
    const exact = resolveCaseProposal(all, d.target!);
    const matches = exact
      ? [exact]
      : numbers.length
        ? numbers
        : caseNameCatalogue(all).filter((r) =>
            [r.name, ...r.aliases].some(
              (value) =>
                normalizeStrictName(value) === normalizeStrictName(d.target!),
            ),
          );
    if (!matches.length) return fail(notFound);
    if (matches.length > 1) {
      const opts = choices(
        matches.filter((r) => r.case_number),
        all,
      );
      return matches.every(
        (r) =>
          r.case_number &&
          all.filter((o) => key(o.case_number ?? "") === key(r.case_number!))
            .length === 1,
      ) && opts.length >= 2
        ? question(
            "case_reference",
            "Which Problem Solving case did you mean? Please use its case number.",
            opts,
          )
        : fail(
            "That Problem Solving case reference is ambiguous. Please use its case number.",
          );
    }
    const row = matches[0]!;
    requireValid(eligible(row), inactive);
    await permitted(c, row, unitIds);
    if (
      !groundCaseReference(
        c.userTexts,
        d.target,
        all,
        earlyCaseSlots("action"),
        [d.title, d.description],
      )
    )
      return askCase();
    // Context labels are grounded independently, not usable as evidence for
    // a different action field. Explicit answers/field markers can still
    // intentionally repeat a context label.
    const contextTexts = [
      d.target,
      row.case_number,
      row.title,
      label(row),
      d.linked_item,
    ];
    const suppliedApart = (
      v: string | null,
      excludes: (string | null)[],
      marker: RegExp,
      questionPrompt?: string,
    ): v is string => {
      if (!v) return false;
      const wanted = key(v);
      if (
        questionPrompt &&
        c.userTexts.some(
          (raw) =>
            raw.startsWith("My answers: ") &&
            raw
              .slice("My answers: ".length)
              .split(/; (?=\d+\) )/u)
              .some((part) => {
                const arrow = part.indexOf(" → ");
                if (arrow < 0) return false;
                return (
                  key(part.slice(0, arrow).replace(/^\d+\) /u, "")) ===
                    key(questionPrompt) && key(part.slice(arrow + 3)) === wanted
                );
              }),
        )
      )
        return true;
      const stripped = Array.from(
        new Set(excludes.filter((x): x is string => !!x).map(key)),
      ).sort((a, b) => b.length - a.length);
      return userTexts.some((raw) => {
        const normalized = key(raw);
        const explicit = normalized.match(marker);
        if (
          explicit &&
          explicit[1] &&
          key(explicit[1]).startsWith(wanted) &&
          !/[\p{L}\p{N}]/u.test(key(explicit[1])[wanted.length] ?? "")
        )
          return true;
        let remaining = normalized;
        for (const part of stripped)
          remaining = remaining.split(part).join(" ");
        for (
          let at = remaining.indexOf(wanted);
          at >= 0;
          at = remaining.indexOf(wanted, at + wanted.length)
        ) {
          if (
            !/[\p{L}\p{N}]/u.test(remaining[at - 1] ?? "") &&
            !/[\p{L}\p{N}]/u.test(remaining[at + wanted.length] ?? "")
          )
            return true;
        }
        return false;
      });
    };
    const role = d.context_role;
    if (
      !role ||
      !suppliedApart(
        role,
        [
          ...contextTexts,
          d.title,
          d.description,
          d.expected_result,
          d.assignee,
          d.due_date,
        ],
        /\brole:\s*(.+)/u,
        "Which linked item type?",
      )
    )
      return question(
        "ps_action_context",
        "Which linked item type?",
        ["containment", "countermeasure", "sustainment"].map((v) => ({
          label: v,
          value: v,
        })),
        false,
      );
    const parentRows = await parents(c, row.id, role);
    const options = parentRows
      .filter(
        (x) =>
          visible(x.label) === x.label &&
          x.label.length <= 80 &&
          parentRows.filter((o) => key(o.label) === key(x.label)).length === 1,
      )
      .slice(0, 6)
      .map((x) => ({ label: x.label, value: x.label }));
    const item = groundCatalogueReference(
      c.userTexts,
      d.linked_item,
      parentRows.map((x) => ({ ...x, name: x.label })),
      (text) => [
        nameSlot(text, /\bitem:\s*/i, /\s+title:\s*/i),
        nameSlot(
          text,
          /\baction\b.*?\s+item\s+(?!:)/i,
          /\s+title:\s*|:\s*/i,
          d.title,
        ),
      ],
      /which.*\blinked item\s+should\b/i,
    );
    const matchesParent = parentRows.filter(
      (x) =>
        d.linked_item &&
        normalizeStrictName(x.label) === normalizeStrictName(d.linked_item),
    );
    if (!item && matchesParent.length > 1)
      return fail(
        "That linked item reference is ambiguous. Select the item directly on the case.",
      );
    if (!item)
      return question(
        "ps_action_item",
        "Which exact linked item should this action belong to?",
        options,
      );
    if (
      !suppliedApart(
        d.title,
        [...contextTexts, d.context_role, d.assignee, d.due_date],
        /\btitle:\s*(.+)/u,
        "What action title should be added?",
      )
    )
      return question("action_title", "What action title should be added?");
    const title = d.title;
    const description = suppliedApart(
      d.description,
      [...contextTexts, title, d.expected_result, d.assignee, d.due_date],
      /\bdescription:\s*(.+)/u,
    )
      ? d.description
      : null;
    const expectedResult = suppliedApart(
      d.expected_result,
      [...contextTexts, title, d.description, d.assignee, d.due_date],
      /\bexpected(?: result)?:\s*(.+)/u,
    )
      ? d.expected_result
      : null;
    const priority =
      d.priority &&
      suppliedApart(
        d.priority,
        [
          ...contextTexts,
          title,
          description,
          expectedResult,
          d.assignee,
          d.due_date,
        ],
        /\bpriority:\s*(.+)/u,
      )
        ? d.priority
        : "normal";
    const dueAt =
      d.due_date &&
      suppliedApart(
        d.due_date,
        [...contextTexts, title, description, expectedResult, d.assignee],
        /\bdue(?: date)?:\s*(.+)/u,
        "What due date in YYYY-MM-DD?",
      )
        ? dateInputToDueAt(d.due_date)
        : null;
    if (d.due_date && !dueAt)
      return question("due_date", "What due date in YYYY-MM-DD?");
    if (
      d.assignee &&
      !groundCatalogueReference(
        c.userTexts,
        d.assignee,
        [{ id: "requested", name: d.assignee }],
        (text) => [
          nameSlot(
            text,
            /\bassign(?:ee)?(?:\s+to)?\s*:?\s+/i,
            /,\s*(?:due|priority|description|expected(?: result)?)\b|\s+(?:due date|priority|description|expected result):\s*/i,
          ),
        ],
        /who.*\bassigned\b/i,
      )
    )
      return question(
        "action_assignee",
        "Who should be assigned? Enter a name or Me.",
      );
    const assignee = await resolveAssignee(c, d.assignee, true);
    const existing = await items(c, row.id);
    const plan: ProblemSolvingActionPlan = {
      siteId: site.id,
      caseId: row.id,
      caseLabel:
        label(row)
          .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
          .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
          .trim() || "Problem Solving case",
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.organisation_unit_id,
      title,
      description,
      expectedResult,
      role,
      itemId: item.id,
      itemLabel: visible(item.label) || "Linked item",
      priority,
      dueAt,
      assigneeId: assignee.id,
      assigneeLabel: assignee.label,
      existingActionIds: existing.map((r) => r.id).sort(),
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      problemSolvingActionPlan: plan,
      preview: {
        title:
          "Create linked action for " + plan.caseLabel + " at " + site.name,
        target: "Problem Solving",
        changes: [
          { label: "Problem Solving case", value: plan.caseLabel },
          { label: "Case status", value: row.status + " (unchanged)" },
          { label: "Context", value: role },
          { label: "Linked item", value: plan.itemLabel },
          { label: "Action title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          {
            label: "Expected result",
            value: expectedResult ?? "Not specified",
          },
          { label: "Priority", value: priority },
          { label: "Due date", value: dueAt?.slice(0, 10) ?? "Not specified" },
          { label: "Assignee", value: assignee.label },
        ],
        note: "The action will be linked to the selected item; the case status and stage remain unchanged.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
function mapError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  if (code === "42501") return denied;
  if (code === "P0002") return notFound;
  if (code === "55000") return inactive;
  if (["22023", "23514"].includes(code))
    return "The linked action could not be added to this Problem Solving case.";
  return unverifiable;
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceProblemSolvingAction(
  c: Context,
  p: ProblemSolvingActionPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("This linked action is already being saved.");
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
    const row = await readCase(c, p.caseId, unitIds);
    requireValid(
      row &&
        eligible(row) &&
        row.status === p.status &&
        row.updated_at === p.updatedAt &&
        row.organisation_unit_id === p.unitId,
      stale,
    );
    await permitted(c, row, unitIds);
    const parentRows = await parents(c, p.caseId, p.role);
    requireValid(
      parentRows.some(
        (x) => x.id === p.itemId && visible(x.label) === p.itemLabel,
      ),
      stale,
    );
    const assignee = await resolveAssignee(c, p.assigneeLabel);
    requireValid(assignee.id === p.assigneeId, stale);
    const existing = await items(c, p.caseId);
    const success = async (
      id: string,
      alreadyCreated = false,
      verified = true,
    ) => {
      let readable = false;
      let caseReadable = false;
      try {
        readable = (await items(c, p.caseId)).some(
          (x) => x.id === id && !!x.action,
        );
      } catch {
        /* known success; use case or portfolio */
      }
      try {
        caseReadable = !!(await readCase(c, p.caseId, unitIds));
      } catch {
        /* use portfolio */
      }
      return {
        ok: true as const,
        id,
        label: p.title,
        href: readable
          ? "/platform/actions/" + id
          : caseReadable
            ? "/platform/problem-solving/" + p.caseId
            : "/platform/problem-solving",
        ...(!verified
          ? {
              warning:
                "The linked action was created, but it could not be verified on the case. Check the case page.",
            }
          : {}),
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    const recover = async (list: LinkedAction[]) => {
      const fresh = list.filter(
        (r) =>
          !p.existingActionIds.includes(r.id) &&
          r.link.created_by_membership_id === c.membershipId,
      );
      if (!fresh.length) return null;
      const matches = fresh.filter(
        (r) =>
          r.link.problem_solving_case_id === p.caseId &&
          r.link.context_role === p.role &&
          r.link.containment_id ===
            (p.role === "containment" ? p.itemId : null) &&
          r.link.countermeasure_id ===
            (p.role === "countermeasure" ? p.itemId : null) &&
          r.link.sustainment_item_id ===
            (p.role === "sustainment" ? p.itemId : null) &&
          r.action?.created_by_membership_id === c.membershipId &&
          Date.parse(r.action.created_at) >= p.preparedAt &&
          r.action.title.trim() === p.title.trim() &&
          r.action.description === p.description &&
          r.action.expected_result === p.expectedResult &&
          r.action.priority === p.priority &&
          r.action.unit_id === p.unitId &&
          (!p.dueAt
            ? !r.action.due_at
            : Date.parse(r.action.due_at ?? "") === Date.parse(p.dueAt)),
      );
      if (matches.length !== 1 || fresh.length !== 1) return fail(unverifiable);
      const assignment = await c.supabase
        .from("action_assignees")
        .select("membership_id")
        .eq("organisation_id", c.organisationId)
        .eq("action_id", matches[0]!.id)
        .range(0, 1);
      if (
        assignment.error ||
        assignment.data?.length !== 1 ||
        assignment.data[0]?.membership_id !== p.assigneeId
      )
        return fail(unverifiable);
      remember(matches[0]!.id);
      return success(matches[0]!.id, true);
    };
    const prior = attempts.get(attemptKey);
    if (prior?.id)
      return success(
        prior.id,
        true,
        existing.some((r) => r.id === prior.id),
      );
    requireValid(
      p.existingActionIds.every((id) => existing.some((r) => r.id === id)),
      stale,
    );
    const recovered = await recover(existing);
    if (recovered) return recovered;
    if (prior) return fail(unverifiable);
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("create_problem_solving_action", {
        target_problem_solving_case_id: p.caseId,
        target_title: p.title,
        target_context_role: p.role,
        ...(p.role === "containment" && { target_containment_id: p.itemId }),
        ...(p.role === "countermeasure" && {
          target_countermeasure_id: p.itemId,
        }),
        ...(p.role === "sustainment" && {
          target_sustainment_item_id: p.itemId,
        }),
        ...(p.description !== null && { target_description: p.description }),
        ...(p.expectedResult !== null && {
          target_expected_result: p.expectedResult,
        }),
        target_priority: p.priority,
        ...(p.dueAt && { target_due_at: p.dueAt }),
        target_assignee_membership_id: p.assigneeId,
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        const id = r.data!;
        remember(id);
        try {
          return success(
            id,
            false,
            (await items(c, p.caseId)).some(
              (x) =>
                x.id === id &&
                x.link.context_role === p.role &&
                x.link.containment_id ===
                  (p.role === "containment" ? p.itemId : null) &&
                x.link.countermeasure_id ===
                  (p.role === "countermeasure" ? p.itemId : null) &&
                x.link.sustainment_item_id ===
                  (p.role === "sustainment" ? p.itemId : null),
            ),
          );
        } catch {
          return success(id, false, false);
        }
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    let after: Awaited<ReturnType<typeof recover>>;
    try {
      after = await recover(await items(c, p.caseId));
    } catch {
      return fail(unverifiable);
    }
    if (after) return after;
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "P0002", "22023", "23514", "55000"].includes(code))
      attempts.delete(attemptKey);
    return fail(mapError(error));
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
