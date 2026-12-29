import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type {
  WorkspaceCaseActivationProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import { normalizeStrictName, resolveRequestName } from "./strict-name-match";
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
  proposal: WorkspaceCaseActivationProposal;
};
export type CaseActivationPlan = {
  siteId: string;
  caseId: string;
  caseLabel: string;
  status: string;
  updatedAt: string;
  unitId: string;
  pinnedVersionId: string | null;
  methodId: string;
  methodVersionId: string;
  methodName: string;
  firstStageId: string;
  firstStageTitle: string;
  preparedAt: number;
};
const caseUnverifiable =
  "The Problem Solving cases could not be verified safely. Check the Problem Solving portfolio before trying again.";
const unverifiable =
  "The case activation could not be verified safely. Check the case before trying again.";
const stale =
  "This Problem Solving case changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to activate this Problem Solving case.";
const notFound = "I couldn't find that Problem Solving case at this site.";
const closed = "Only a draft Problem Solving case can be activated.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const eligible = (r: { status: string }) => r.status === "draft";

const caseFields =
  "id,case_number,title,status,organisation_unit_id,site_unit_id,owner_membership_id,updated_at,method_version_id,current_method_stage_id,activated_at" as const;
type CaseRow = Pick<
  Database["public"]["Tables"]["problem_solving_cases"]["Row"],
  | "id"
  | "case_number"
  | "title"
  | "status"
  | "organisation_unit_id"
  | "site_unit_id"
  | "owner_membership_id"
  | "updated_at"
  | "method_version_id"
  | "current_method_stage_id"
  | "activated_at"
>;
const label = (r: CaseRow) =>
  [r.case_number, r.title].filter(Boolean).join(" · ");
const visible = (value: string) =>
  value
    .replace(/[<>\p{Cc}\p{Cf}]/gu, "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "")
    .trim();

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
) {
  return {
    ...fail(prompt),
    questionCard: {
      questions: [
        {
          id: "activation_q",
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
    "Choose a specific site before activating a Problem Solving case in chat.",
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

type MethodRow = Pick<
  Database["public"]["Tables"]["problem_solving_methods"]["Row"],
  "id" | "name" | "code" | "builtin_code"
>;
type VersionRow = Pick<
  Database["public"]["Tables"]["problem_solving_method_versions"]["Row"],
  "id" | "method_id" | "status" | "version_number"
>;
type StageRow = Pick<
  Database["public"]["Tables"]["problem_solving_method_stages"]["Row"],
  "id" | "title" | "display_order"
>;
const methodMissing =
  "That Problem Solving method has no usable published version or starting stage.";
const methodUnverifiable =
  "The Problem Solving methods could not be verified safely. Check the case before trying again.";
async function methods(c: Context, row: CaseRow) {
  const versions: VersionRow[] = [];
  for (let offset = 0; ; offset += 500) {
    let q = c.supabase
      .from("problem_solving_method_versions")
      .select("id,method_id,status,version_number")
      .eq("organisation_id", c.organisationId);
    q = row.method_version_id
      ? q.eq("id", row.method_version_id)
      : q.eq("status", "published");
    const r = await q.order("id").range(offset, offset + 499);
    requireValid(!r.error && r.data, methodUnverifiable);
    versions.push(...r.data);
    if (r.data.length < 500) break;
  }
  if (row.method_version_id) {
    requireValid(versions.length === 1, methodMissing);
    requireValid(
      versions[0]!.status !== "draft",
      "The pinned Problem Solving method version is not published.",
    );
  }
  const latest = new Map<string, VersionRow>();
  for (const version of versions) {
    if (
      !latest.has(version.method_id) ||
      latest.get(version.method_id)!.version_number < version.version_number
    )
      latest.set(version.method_id, version);
  }
  const list: (MethodRow & { version: VersionRow })[] = [];
  for (let offset = 0; ; offset += 500) {
    const r = await c.supabase
      .from("problem_solving_methods")
      .select("id,name,code,builtin_code")
      .eq("organisation_id", c.organisationId)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!r.error && r.data, methodUnverifiable);
    for (const method of r.data) {
      const version = latest.get(method.id);
      if (version) list.push({ ...method, version });
    }
    if (r.data.length < 500) break;
  }
  return list;
}
async function firstStage(c: Context, versionId: string): Promise<StageRow> {
  const r = await c.supabase
    .from("problem_solving_method_stages")
    .select("id,title,display_order")
    .eq("organisation_id", c.organisationId)
    .eq("method_version_id", versionId)
    .order("display_order")
    .limit(2)
    .range(0, 1);
  requireValid(!r.error && r.data, methodUnverifiable);
  requireValid(
    r.data.length > 0 &&
      (r.data.length === 1 ||
        r.data[0]!.display_order !== r.data[1]!.display_order),
    methodMissing,
  );
  return r.data[0]!;
}
function methodChoices(list: MethodRow[]) {
  return list
    .flatMap((m) => {
      const unique =
        list.filter((x) => key(x.name) === key(m.name)).length === 1;
      const value = unique ? m.name : m.code;
      if (
        !value ||
        value !== visible(value) ||
        value.length > 160 ||
        list.filter((x) =>
          [x.name, x.code, x.builtin_code].some(
            (v) => v && key(v) === key(value),
          ),
        ).length !== 1
      )
        return [];
      return [
        {
          label: unique
            ? value
            : visible(m.name + " · " + m.code).slice(0, 160),
          value,
        },
      ];
    })
    .slice(0, 6);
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

export async function prepareWorkspaceCaseActivation(
  c: Context & { userTexts: readonly string[] },
) {
  if (problemSolvingRequestWithdrawn(c.userTexts, "activation"))
    return fail("OK, I won't make that change.");
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.case_activation;
    const all = await cases(c, unitIds);
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    const requested = new Set(
      latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail("Activate one Problem Solving case per proposal.");
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case should be activated?",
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
    requireValid(eligible(row), closed);
    await permitted(c, row, unitIds);

    const list = await methods(c, row);
    requireValid(list.length > 0, methodMissing);
    const methodCatalogue = list.map((m) => ({
      ...m,
      name: m.name,
      aliases: [m.code, m.builtin_code].filter((v): v is string => !!v),
      label:
        methodChoices(list).find(
          (option) => option.value === m.code || option.value === m.name,
        )?.label ?? m.name,
    }));
    if (
      !groundCaseReference(
        c.userTexts,
        d.target,
        all,
        earlyCaseSlots("activation", undefined, all, methodCatalogue),
      )
    )
      return askCase();

    const askMethod = () =>
      question(
        "case_activation_method",
        "Which Problem Solving method should this case use?",
        methodChoices(list),
      );
    if (!d.method) return askMethod();
    const exactMethod = resolveRequestName(d.method, null, methodCatalogue);
    const found = exactMethod
      ? [exactMethod]
      : list.filter((m) =>
          [
            m.name,
            m.code,
            m.builtin_code,
            ...methodChoices(list)
              .filter((o) => o.value === m.code || o.value === m.name)
              .map((o) => o.label),
          ].some(
            (v) =>
              v && normalizeStrictName(v) === normalizeStrictName(d.method!),
          ),
        );
    if (!found.length)
      return row.method_version_id
        ? fail("Activation must use the case's pinned Problem Solving method.")
        : askMethod();
    if (found.length !== 1)
      return methodChoices(found).length > 1
        ? askMethod()
        : fail(
            "That Problem Solving method is ambiguous. Choose an exact method name.",
          );
    const method = found[0]!;
    if (
      !groundCatalogueReference(
        c.userTexts,
        d.method,
        methodCatalogue,
        (text) => [
          nameSlot(text, /\bmethod:\s*/i),
          pairedCaseRequest(text, "activation", all, methodCatalogue).value,
        ],
        /which.*\bmethod\b/i,
      )
    )
      return askMethod();
    const stage = await firstStage(c, method.version.id);
    const p: CaseActivationPlan = {
      siteId: site.id,
      caseId: row.id,
      caseLabel: visible(label(row)) || "Problem Solving case",
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.organisation_unit_id,
      pinnedVersionId: row.method_version_id,
      methodId: method.id,
      methodVersionId: method.version.id,
      methodName: visible(method.name) || "Problem Solving method",
      firstStageId: stage.id,
      firstStageTitle: visible(stage.title) || "Starting stage",
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      caseActivationPlan: p,
      preview: {
        title: "Activate " + p.caseLabel + " for " + visible(site.name),
        target: "Problem Solving",
        changes: [
          { label: "Problem Solving case", value: p.caseLabel },
          { label: "Case status", value: "Draft → Active" },
          { label: "Method", value: p.methodName },
          { label: "Starting stage", value: p.firstStageTitle },
        ],
        note: "The case will become active and start at the first stage of this method.",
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
  if (code === "P0002") return methodMissing;
  if (code === "22023")
    return "Activation must use the case's pinned Problem Solving method.";
  if (code === "55000")
    return "Only a draft case with a usable published method can be activated.";
  return unverifiable;
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; succeeded: boolean }>();
export async function applyWorkspaceCaseActivation(
  c: Context,
  p: CaseActivationPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("This case activation is already being saved.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k);
  const remember = (succeeded = false) =>
    attempts.set(attemptKey, {
      until: p.preparedAt + 31 * 60 * 1000,
      succeeded,
    });
  const success = (
    alreadyCreated = false,
    verified = true,
    readable = true,
  ) => ({
    ok: true as const,
    id: p.caseId,
    label: p.methodName + " · " + p.firstStageTitle,
    href: readable
      ? "/platform/problem-solving/" + p.caseId
      : "/platform/problem-solving",
    ...(!verified
      ? {
          warning:
            "The case was activated, but its starting stage could not be verified. Check the case page.",
        }
      : {}),
    ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
  });
  const matches = (row: CaseRow | null) =>
    !!row &&
    row.status === "active" &&
    row.organisation_unit_id === p.unitId &&
    row.method_version_id === p.methodVersionId &&
    row.current_method_stage_id === p.firstStageId &&
    !!row.activated_at &&
    Date.parse(row.activated_at) >= p.preparedAt;
  async function recover(row: CaseRow | null) {
    if (!matches(row)) return false;
    // Require this caller's fresh activation, not a coincidental concurrent activation.
    const r = await c.supabase
      .from("problem_solving_status_history")
      .select("id,changed_at,changed_by_membership_id")
      .eq("organisation_id", c.organisationId)
      .eq("case_id", p.caseId)
      .eq("from_status", "draft")
      .eq("to_status", "active")
      .order("changed_at", { ascending: false })
      .limit(2)
      .range(0, 1);
    requireValid(!r.error && r.data, unverifiable);
    return (
      r.data.filter(
        (h) =>
          h.changed_by_membership_id === c.membershipId &&
          Date.parse(h.changed_at) >= p.preparedAt,
      ).length === 1
    );
  }
  try {
    const { site, unitIds } = await scope(c);
    requireValid(site.id === p.siteId, stale);
    const row = await readCase(c, p.caseId, unitIds);
    requireValid(row, stale);
    await permitted(c, row, unitIds);
    if (attempts.get(attemptKey)?.succeeded) return success(true, matches(row));
    if (await recover(row)) {
      remember(true);
      return success(true);
    }
    requireValid(
      row.status === "draft" &&
        row.status === p.status &&
        row.updated_at === p.updatedAt &&
        row.organisation_unit_id === p.unitId &&
        row.method_version_id === p.pinnedVersionId,
      stale,
    );
    const method = (await methods(c, row)).find((m) => m.id === p.methodId);
    requireValid(method && method.version.id === p.methodVersionId, stale);
    const stage = await firstStage(c, method.version.id);
    requireValid(
      stage.id === p.firstStageId &&
        visible(stage.title) === p.firstStageTitle &&
        visible(method.name) === p.methodName,
      stale,
    );
    if (attempts.has(attemptKey)) return fail(unverifiable);
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("activate_problem_solving_case", {
        target_case_id: p.caseId,
        target_method_id: p.methodId,
      });
      if (!r.error && r.data === true) {
        remember(true);
        try {
          const after = await readCase(c, p.caseId, unitIds);
          return success(false, matches(after), !!after);
        } catch {
          return success(false, false, false);
        }
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    try {
      if (await recover(await readCase(c, p.caseId, unitIds))) {
        remember(true);
        return success(true);
      }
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
