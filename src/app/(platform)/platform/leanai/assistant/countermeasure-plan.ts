import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type {
  WorkspaceCountermeasureProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";
import { normalizeStrictName } from "./strict-name-match";
import {
  caseNameCatalogue,
  resolveCaseProposal,
  earlyCaseSlots,
  groundCaseReference,
  problemSolvingRequestWithdrawn,
} from "./problem-solving-name-slots";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceCountermeasureProposal;
};
export type CountermeasurePlan = {
  siteId: string;
  caseId: string;
  caseLabel: string;
  status: string;
  updatedAt: string;
  unitId: string;
  title: string;
  description: string | null;
  rationale: string | null;
  existingCountermeasureIds: string[];
  preparedAt: number;
};
const caseUnverifiable =
  "The Problem Solving cases could not be verified safely. Check the Problem Solving portfolio before trying again.";
const existingUnverifiable =
  "The existing countermeasures could not be verified safely. Check the case before trying again.";
const unverifiable =
  "The countermeasure could not be verified safely. Check the case before trying again.";
const stale =
  "This Problem Solving case changed since the proposal was prepared. Request a new proposal before approving.";
const denied =
  "You do not have permission to add a countermeasure to this Problem Solving case.";
const notFound = "I couldn't find that Problem Solving case at this site.";
const inactive =
  "Only an active Problem Solving case can accept countermeasures. Activate the case before requesting this change.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);
const eligible = (r: { status: string }) => r.status === "active";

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
    "Choose a specific site before adding a countermeasure to a Problem Solving case in chat.",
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
  if (
    row.owner_membership_id === c.membershipId ||
    row.facilitator_membership_id === c.membershipId ||
    (await currentMemberHasScopedPermission("problem_solving.contribute")) ||
    (await currentMemberHasScopedPermission(
      "problem_solving.contribute",
      row.organisation_unit_id,
    ))
  )
    return;
  // Mirror private.can_contribute_problem_solving_case: manage alone is not
  // contribution permission; an active participant assignment also qualifies.
  const participant = await c.supabase
    .from("problem_solving_participants")
    .select("id")
    .eq("organisation_id", c.organisationId)
    .eq("case_id", row.id)
    .eq("membership_id", c.membershipId)
    .is("removed_at", null)
    .limit(1)
    .maybeSingle();
  requireValid(!participant.error && participant.data, denied);
}
type Countermeasure = Pick<
  Database["public"]["Tables"]["problem_solving_countermeasures"]["Row"],
  | "id"
  | "title"
  | "description"
  | "rationale"
  | "status"
  | "proposed_by_membership_id"
  | "created_at"
  | "problem_solving_case_id"
>;
const itemFields =
  "id,title,description,rationale,status,proposed_by_membership_id,created_at,problem_solving_case_id" as const;
async function items(c: Context, id: string) {
  try {
    const result: Countermeasure[] = [];
    for (let offset = 0; ; offset += 500) {
      const r = await c.supabase
        .from("problem_solving_countermeasures")
        .select(itemFields)
        .eq("organisation_id", c.organisationId)
        .eq("problem_solving_case_id", id)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!r.error && r.data, existingUnverifiable);
      result.push(...r.data);
      if (r.data.length < 500) return result;
    }
  } catch {
    throw new ScheduleRefusal(existingUnverifiable);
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

export async function prepareWorkspaceCountermeasure(
  c: Context & { userTexts: readonly string[] },
) {
  if (problemSolvingRequestWithdrawn(c.userTexts, "countermeasure"))
    return fail("OK, I won't make that change.");
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.countermeasure;
    const all = await cases(c, unitIds);
    const userTexts = userAnswerTexts(c.userTexts);
    const latest = userAnswerTexts(c.userTexts.slice(-1)).join(" ");
    const requested = new Set(
      latest.match(/\b(?:PS|PPS)-\d+(?:-\d+)*\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail(
        "Add a countermeasure to one Problem Solving case per proposal.",
      );
    const askCase = () =>
      question(
        "case_reference",
        "Which Problem Solving case is this countermeasure for?",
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
    const supplied = (v: string | null): v is string =>
      !!v && userTexts.some((text) => key(text).includes(key(v)));
    if (
      !groundCaseReference(
        c.userTexts,
        d.target,
        all,
        earlyCaseSlots("countermeasure", d.title),
        [d.title, d.description, d.rationale],
      )
    )
      return askCase();
    if (!supplied(d.title))
      return question(
        "countermeasure_title",
        "What countermeasure title should be added?",
      );
    const title = d.title;
    const description = supplied(d.description) ? d.description : null;
    const rationale = supplied(d.rationale) ? d.rationale : null;
    const existing = await items(c, row.id);
    const plan: CountermeasurePlan = {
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
      rationale,
      existingCountermeasureIds: existing.map((r) => r.id).sort(),
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      countermeasurePlan: plan,
      preview: {
        title: "Add countermeasure to " + plan.caseLabel + " for " + site.name,
        target: "Problem Solving",
        changes: [
          { label: "Problem Solving case", value: plan.caseLabel },
          { label: "Case status", value: "Active (unchanged)" },
          { label: "Countermeasure title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          { label: "Rationale", value: rationale ?? "Not specified" },
          { label: "Countermeasure status", value: "Proposed" },
        ],
        note:
          "The countermeasure is added as proposed; the case status and stage are unchanged." +
          (existing.some(
            (r) =>
              r.status === "proposed" &&
              r.title.trim() === title.trim() &&
              r.description === description &&
              r.rationale === rationale,
          )
            ? " This case already has a proposed countermeasure with these details."
            : ""),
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
    return "The countermeasure could not be added to this Problem Solving case.";
  return unverifiable;
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceCountermeasure(
  c: Context,
  p: CountermeasurePlan,
) {
  const lock = JSON.stringify([c.organisationId, p.caseId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("This countermeasure is already being saved.");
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
    const existing = await items(c, p.caseId);
    const success = async (
      id: string,
      alreadyCreated = false,
      verified = true,
    ) => {
      let readable = false;
      try {
        readable = !!(await readCase(c, p.caseId, unitIds));
      } catch {
        /* known success; use portfolio */
      }
      return {
        ok: true as const,
        id,
        label: p.title,
        href: readable
          ? "/platform/problem-solving/" + p.caseId
          : "/platform/problem-solving",
        ...(!verified
          ? {
              warning:
                "The countermeasure was created, but it could not be verified on the case. Check the case page.",
            }
          : {}),
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    const recover = async (list: Countermeasure[]) => {
      const fresh = list.filter(
        (r) =>
          !p.existingCountermeasureIds.includes(r.id) &&
          r.proposed_by_membership_id === c.membershipId,
      );
      if (!fresh.length) return null;
      const matches = fresh.filter(
        (r) =>
          r.problem_solving_case_id === p.caseId &&
          Date.parse(r.created_at) >= p.preparedAt &&
          r.title.trim() === p.title.trim() &&
          r.description === p.description &&
          r.rationale === p.rationale,
      );
      if (matches.length !== 1 || fresh.length !== 1) return fail(unverifiable);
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
      p.existingCountermeasureIds.every((id) =>
        existing.some((r) => r.id === id),
      ),
      stale,
    );
    const recovered = await recover(existing);
    if (recovered) return recovered;
    if (prior) return fail(unverifiable);
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("create_countermeasure", {
        target_case_id: p.caseId,
        target_title: p.title,
        ...(p.description !== null && { target_description: p.description }),
        ...(p.rationale !== null && { target_rationale: p.rationale }),
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        const id = r.data!;
        remember(id);
        try {
          const verified = await c.supabase
            .from("problem_solving_countermeasures")
            .select("id,problem_solving_case_id")
            .eq("organisation_id", c.organisationId)
            .eq("id", id)
            .eq("problem_solving_case_id", p.caseId)
            .maybeSingle();
          return success(
            id,
            false,
            !verified.error &&
              verified.data?.problem_solving_case_id === p.caseId,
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
