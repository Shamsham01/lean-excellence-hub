import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type {
  WorkspaceStageMoveProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import { normalizeStrictName } from "./strict-name-match";
import {
  caseNameCatalogue,
  resolveCaseProposal,
  earlyCaseSlots,
  groundCaseReference,
  pairedCaseRequest,
  problemSolvingRequestWithdrawn,
  groundCatalogueReference,
  nameSlot,
} from "./problem-solving-name-slots";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceStageMoveProposal;
};
export type StageMovePlan = {
  siteId: string;
  caseId: string;
  caseLabel: string;
  status: string;
  updatedAt: string;
  unitId: string;
  methodVersionId: string;
  fromStageId: string | null;
  toStageId: string;
  fromTitle: string;
  toTitle: string;
  preparedAt: number;
};
const caseUnverifiable =
  "The Problem Solving cases could not be verified safely. Check the Problem Solving portfolio before trying again.";
const unverifiable =
  "The stage move could not be verified safely. Check the case before trying again.";
const stale =
  "This Problem Solving case changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to move this Problem Solving case to another stage.";
const notFound = "I couldn't find that Problem Solving case at this site.";
const inactive =
  "Only an active Problem Solving case with a pinned method can be moved to another stage.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const eligible = (r: { status: string }) => r.status === "active";

const caseFields =
  "id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,method_version_id,current_method_stage_id,updated_at" as const;
type CaseRow = Pick<
  Database["public"]["Tables"]["problem_solving_cases"]["Row"],
  | "id"
  | "case_number"
  | "title"
  | "status"
  | "organisation_unit_id"
  | "site_unit_id"
  | "owner_membership_id"
  | "method_version_id"
  | "current_method_stage_id"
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
          id: "stage_move_q",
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
    "Choose a specific site before moving a Problem Solving case stage in chat.",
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
}
const clean = (value: string) =>
  value
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
    .trim();
async function stages(c: Context, version: string) {
  const list = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_method_stages")
      .select("id,title,semantic_stage_key")
      .eq("organisation_id", c.organisationId)
      .eq("method_version_id", version)
      .order("display_order")
      .order("id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, unverifiable);
    list.push(...r.data);
    if (r.data.length < 500) return list;
  }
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

export async function prepareWorkspaceStageMove(
  c: Context & { userTexts: readonly string[] },
) {
  if (problemSolvingRequestWithdrawn(c.userTexts, "stage"))
    return fail("OK, I won't make that change.");
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.stage_move;
    const all = await cases(c, unitIds);
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    const requested = new Set(
      latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail("Move one Problem Solving case per proposal.");
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case should change stage?",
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
    requireValid(row.method_version_id, inactive);
    const list = await stages(c, row.method_version_id);
    const from = list.find((r) => r.id === row.current_method_stage_id);
    requireValid(!row.current_method_stage_id || from, unverifiable);
    const validOptions = list
      .filter((r) => r.id !== from?.id)
      .flatMap((r) => {
        const uniqueTitle =
          list.filter(
            (o) =>
              key(o.title) === key(r.title) ||
              key(o.semantic_stage_key) === key(r.title),
          ).length === 1;
        const value = uniqueTitle ? r.title : r.semantic_stage_key;
        if (
          !value ||
          value.length > 160 ||
          clean(value) !== value ||
          list.filter(
            (o) =>
              key(o.title) === key(value) ||
              key(o.semantic_stage_key) === key(value),
          ).length !== 1
        )
          return [];
        const label = uniqueTitle
          ? clean(r.title)
          : clean(r.title) + " · " + clean(r.semantic_stage_key);
        return [{ label: label.slice(0, 160) || "Stage", value }];
      })
      .slice(0, 6);
    const stageCatalogue = list.map((r) => ({
      ...r,
      name: r.title,
      aliases: [r.semantic_stage_key],
      label:
        validOptions.find(
          (option) =>
            option.value === r.semantic_stage_key || option.value === r.title,
        )?.label ?? r.title,
    }));
    if (
      !groundCaseReference(
        c.userTexts,
        d.target,
        all,
        earlyCaseSlots("stage", undefined, all, stageCatalogue),
      )
    )
      return askCase();
    const askStage = () =>
      question(
        "case_stage",
        "Which stage should the case move to?",
        validOptions,
      );
    if (!d.stage) return askStage();
    const to = groundCatalogueReference(
      c.userTexts,
      d.stage,
      stageCatalogue,
      (text) => [
        nameSlot(text, /\bstage:\s*/i),
        pairedCaseRequest(text, "stage", all, stageCatalogue).value,
      ],
      /which.*\bstage\b/i,
    );
    if (!to) return askStage();
    requireValid(to.id !== from?.id, "The case is already at that stage.");
    const plan: StageMovePlan = {
      siteId: site.id,
      caseId: row.id,
      caseLabel: clean(label(row)) || "Problem Solving case",
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.organisation_unit_id,
      methodVersionId: row.method_version_id,
      fromStageId: from?.id ?? null,
      toStageId: to.id,
      fromTitle: from
        ? clean(from.title) || "Current stage"
        : "No current stage",
      toTitle: clean(to.title) || "Selected stage",
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      stageMovePlan: plan,
      preview: {
        title: "Move stage for " + plan.caseLabel,
        target: "Problem Solving",
        changes: [
          { label: "Problem Solving case", value: plan.caseLabel },
          { label: "From stage", value: plan.fromTitle },
          { label: "To stage", value: plan.toTitle },
          { label: "Case status", value: "Active (unchanged)" },
        ],
        note: "The case stage changes only after approval.",
      },
    };
  } catch (e) {
    return exception(e);
  }
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; done: boolean }>();
function mapError(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  if (code === "42501") return denied;
  if (code === "P0002") return notFound;
  if (code === "55000") return inactive;
  if (code === "22023")
    return "The target stage does not belong to the case's pinned method version.";
  return unverifiable;
}
export async function applyWorkspaceStageMove(c: Context, p: StageMovePlan) {
  const lock = JSON.stringify([c.organisationId, p.caseId]),
    attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock)) return fail("This stage move is already being saved.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k);
  const remember = (done: boolean) =>
    attempts.set(attemptKey, { until: p.preparedAt + 31 * 60 * 1000, done });
  const success = (alreadyCreated = false) => ({
    ok: true as const,
    id: p.caseId,
    label: p.fromTitle + " → " + p.toTitle,
    href: "/platform/problem-solving/" + p.caseId,
    ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
  });
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    const row = await readCase(c, p.caseId, unitIds);
    requireValid(
      row &&
        eligible(row) &&
        row.status === p.status &&
        row.organisation_unit_id === p.unitId &&
        row.method_version_id === p.methodVersionId,
      stale,
    );
    await permitted(c, row, unitIds);
    const list = await stages(c, p.methodVersionId);
    requireValid(
      (p.fromStageId === null ||
        list.some(
          (r) =>
            r.id === p.fromStageId &&
            (clean(r.title) || "Current stage") === p.fromTitle,
        )) &&
        list.some(
          (r) =>
            r.id === p.toStageId &&
            (clean(r.title) || "Selected stage") === p.toTitle,
        ) &&
        p.fromStageId !== p.toStageId,
      stale,
    );
    const prior = attempts.get(attemptKey);
    const recover = async (r: CaseRow | null) => {
      if (
        !r ||
        r.status !== "active" ||
        r.organisation_unit_id !== p.unitId ||
        r.method_version_id !== p.methodVersionId ||
        r.current_method_stage_id !== p.toStageId ||
        Date.parse(r.updated_at) < p.preparedAt
      )
        return false;
      // A matching fresh stage history row is required when history is readable.
      const history = await c.supabase
        .from("problem_solving_stage_history")
        .select(
          "id,to_stage_id,from_stage_id,changed_by_membership_id,changed_at",
        )
        .eq("organisation_id", c.organisationId)
        .eq("case_id", p.caseId)
        .order("changed_at", { ascending: false })
        .limit(2)
        .range(0, 1);
      if (history.error || !history.data) return false;
      const matches = history.data.filter(
        (h) =>
          h.from_stage_id === p.fromStageId &&
          h.to_stage_id === p.toStageId &&
          h.changed_by_membership_id === c.membershipId &&
          Date.parse(h.changed_at) >= p.preparedAt,
      );
      if (matches.length !== 1 || history.data[0]?.id !== matches[0]?.id)
        return false;
      remember(true);
      return true;
    };
    if (prior?.done && row.current_method_stage_id === p.toStageId)
      return success(true);
    if (row.current_method_stage_id === p.toStageId)
      return (await recover(row)) ? success(true) : fail(unverifiable);
    requireValid(
      row.current_method_stage_id === p.fromStageId &&
        row.updated_at === p.updatedAt,
      stale,
    );
    if (prior) return fail(unverifiable);
    remember(false);
    let error: unknown;
    try {
      const r = await c.supabase.rpc("move_problem_solving_stage", {
        target_case_id: p.caseId,
        target_stage_id: p.toStageId,
      });
      if (!r.error && r.data === true) {
        remember(true);
        return success();
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    try {
      if (await recover(await readCase(c, p.caseId, unitIds)))
        return success(true);
    } catch {
      return fail(unverifiable);
    }
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "P0002", "22023", "55000"].includes(code))
      attempts.delete(attemptKey);
    return fail(mapError(error));
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
