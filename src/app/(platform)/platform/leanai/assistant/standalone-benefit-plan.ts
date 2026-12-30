import "server-only";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { assertPlanModuleWrite } from "@/modules/billing/assert-module-write";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  FINANCIAL_TYPES,
  NON_FINANCIAL_TYPES,
  benefitClassLabel,
  financialTypeLabel,
  nonFinancialTypeLabel,
} from "@/lib/benefits/classification";
import { mapBenefitMutationError } from "@/lib/benefits/errors";
import type {
  WorkspaceStandaloneBenefitProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceStandaloneBenefitProposal;
};
export type StandaloneBenefitPlan = {
  siteId: string;
  unitId: string;
  ownerId: string;
  title: string;
  description: string | null;
  benefitClass: "financial" | "non_financial";
  benefitType: string;
  existingBenefitIds: string[];
  preparedAt: number;
};
const unverifiable =
  "The Benefit could not be verified safely. Check the Benefits list before trying again.";
const existingUnverifiable =
  "The existing Benefits could not be verified safely. Check the Benefits list before trying again.";
const stale =
  "This site's Benefits changed since the proposal was prepared. Request a new proposal before approving.";
const denied = "You do not have permission to create Benefits.";
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : unverifiable);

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
          id: "standalone_benefit_q",
          field_key: field,
          prompt,
          options,
          allow_custom: field === "title",
        },
      ],
    },
  };
}

export async function mayManageBenefitInUnit(unitId: string) {
  return (
    (await currentMemberHasScopedPermission("benefits.create")) ||
    (await currentMemberHasScopedPermission("benefits.create", unitId)) ||
    (await currentMemberHasScopedPermission("benefits.manage")) ||
    (await currentMemberHasScopedPermission("benefits.manage", unitId))
  );
}
async function scope(c: Context, applying = false) {
  const site =
    c.site.mode === "site" &&
    c.site.sites.find((s) => s.id === c.site.activeSiteId);
  requireValid(
    site,
    "Choose a specific site before creating a standalone Benefit in chat.",
  );
  const entitlement = await assertPlanModuleWrite("benefits");
  requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  requireValid(await currentMemberHasPermission("benefits.create"), denied);
  const resolved = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  requireValid(
    resolved.unitIds?.includes(site.id),
    applying ? stale : "The active site could not be verified.",
  );
  const { data: unit, error } = await c.supabase
    .from("organisation_units")
    .select("id,name,status")
    .eq("organisation_id", c.organisationId)
    .eq("id", site.id)
    .maybeSingle();
  requireValid(!error && unit && unit.id === site.id, unverifiable);
  requireValid(
    unit.status === "active",
    applying
      ? stale
      : "The selected site is not active, so a Benefit cannot be created on it.",
  );
  requireValid(await mayManageBenefitInUnit(site.id), denied);
  return { site, unit, unitIds: resolved.unitIds! };
}

const benefitFields =
  "id,title,description,benefit_class,financial_type,non_financial_type,category_id,organisational_unit_id,site_unit_id,owner_membership_id,created_by_membership_id,created_at,status,is_standalone_initiative,benefit_number" as const;
type Benefit = Pick<
  Database["public"]["Tables"]["improvement_benefits"]["Row"],
  | "id"
  | "title"
  | "description"
  | "benefit_class"
  | "financial_type"
  | "non_financial_type"
  | "category_id"
  | "organisational_unit_id"
  | "site_unit_id"
  | "owner_membership_id"
  | "created_by_membership_id"
  | "created_at"
  | "status"
  | "is_standalone_initiative"
  | "benefit_number"
>;

async function rows(c: Context, unitIds: string[]) {
  try {
    const result: Benefit[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await c.supabase
        .from("improvement_benefits")
        .select(benefitFields)
        .eq("organisation_id", c.organisationId)
        .in("site_unit_id", unitIds)
        .eq("is_standalone_initiative", true)
        .order("id")
        .range(offset, offset + 499);
      requireValid(!error && data, existingUnverifiable);
      result.push(...data);
      if (data.length < 500) return result;
    }
  } catch {
    throw new ScheduleRefusal(existingUnverifiable);
  }
}

// The workspace serializes Question Card choices with the question and answer.
// Only the answer is the user's evidence, not the generated question.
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

// Do not silently infer the class from a title or type. The most recent
// unambiguous class choice in user text must agree with the proposal.
function explicitClass(texts: readonly string[]) {
  for (const text of [...texts].reverse()) {
    const normalized = key(text);
    const nonFinancial = /\bnon[\s_\p{Pd}]*financial\b/u.test(normalized);
    const financial = /\bfinancial\b/u.test(
      normalized.replace(/\bnon[\s_\p{Pd}]*financial\b/gu, ""),
    );
    if (nonFinancial || financial)
      return nonFinancial === financial
        ? null
        : nonFinancial
          ? "non_financial"
          : "financial";
  }
  return null;
}

export async function prepareWorkspaceStandaloneBenefit(
  c: Context & { userTexts: readonly string[] },
) {
  try {
    const { site, unit, unitIds } = await scope(c);
    const d = c.proposal.standalone_benefit;
    requireValid(
      d.unit === null || key(d.unit) === key(unit.name),
      "Standalone Benefits from chat are created on the selected site. Use New improvement benefit to choose another unit.",
    );
    const userTexts = userAnswerTexts(c.userTexts);
    const supplied = (v: string | null): v is string =>
      !!v && userTexts.some((text) => key(text).includes(key(v)));
    if (!supplied(d.title))
      return question("title", "What should the Benefit be called?");
    const title = d.title;
    const description = supplied(d.description) ? d.description : null;
    const classTexts = userTexts.map((text) => {
      const normalized = key(text);
      // A bare answer is an explicit class selection. Otherwise exclude
      // the supplied title/description from class evidence.
      if (/^(?:non[\s_\p{Pd}]*)?financial$/u.test(normalized))
        return normalized;
      return [title, description].reduce<string>(
        (value, field) => (field ? value.replaceAll(key(field), " ") : value),
        normalized,
      );
    });
    if (!d.benefit_class || explicitClass(classTexts) !== d.benefit_class)
      return question(
        "benefit_class",
        "Is this Benefit financial or non-financial?",
        [
          { label: "Financial", value: "financial" },
          { label: "Non-financial", value: "non_financial" },
        ],
      );
    const cls = d.benefit_class;
    const types = cls === "financial" ? FINANCIAL_TYPES : NON_FINANCIAL_TYPES;
    const typeLabel =
      cls === "financial" ? financialTypeLabel : nonFinancialTypeLabel;
    const type =
      d.benefit_type === null
        ? types[0]
        : types.find(
            (t) =>
              key(t) === key(d.benefit_type!) ||
              key(typeLabel(t)) === key(d.benefit_type!),
          );
    if (!type)
      return question(
        "benefit_type",
        "Which Benefit type would you like?",
        types.map((t) => ({ label: typeLabel(t), value: t })),
      );
    const existing = await rows(c, unitIds);
    const plan: StandaloneBenefitPlan = {
      siteId: site.id,
      unitId: unit.id,
      ownerId: c.membershipId,
      title,
      description,
      benefitClass: cls,
      benefitType: type,
      existingBenefitIds: existing.map((b) => b.id).sort(),
      preparedAt: Date.now(),
    };
    return {
      ok: true as const,
      standaloneBenefitPlan: plan,
      preview: {
        title: "Create standalone Benefit for " + unit.name,
        target: "Benefits",
        changes: [
          { label: "Benefit title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          { label: "Benefit class", value: benefitClassLabel(cls) },
          { label: "Benefit type", value: typeLabel(type) },
          { label: "Benefit unit", value: unit.name },
          { label: "Owner", value: "You" },
          { label: "Category", value: "Not specified" },
          { label: "Initiative", value: "Standalone (no source link)" },
          { label: "Benefit status", value: "Draft" },
        ],
        note:
          "The Benefit is created as a standalone draft. Open it to change the unit, owner or category and to complete the baseline and forecast." +
          (existing.some((b) => key(b.title) === key(title))
            ? " A standalone Benefit called " +
              title +
              " already exists at this site."
            : ""),
      },
    };
  } catch (e) {
    return exception(e);
  }
}

const pending = new Set<string>();
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceStandaloneBenefit(
  c: Context,
  p: StandaloneBenefitPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.siteId, c.membershipId]);
  const attemptKey = JSON.stringify([lock, p]);
  if (pending.has(lock))
    return fail("This standalone Benefit is already being saved.");
  pending.add(lock);
  for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k);
  const remember = (id?: string) =>
    attempts.set(attemptKey, {
      until: p.preparedAt + 31 * 60 * 1000,
      ...(id ? { id } : {}),
    });
  try {
    const { site, unit, unitIds } = await scope(c, true);
    requireValid(
      site.id === p.siteId &&
        unit.id === p.unitId &&
        p.ownerId === c.membershipId,
      stale,
    );
    requireValid(
      c.proposal.standalone_benefit.unit === null ||
        key(c.proposal.standalone_benefit.unit) === key(unit.name),
      stale,
    );
    const existing = await rows(c, unitIds);
    const success = (
      id: string,
      row: Benefit | undefined,
      alreadyCreated = false,
    ) => ({
      ok: true as const,
      id,
      label: row?.benefit_number ?? row?.title ?? p.title,
      href: row ? "/platform/benefits/" + id : "/platform/benefits",
      ...(!row
        ? {
            warning:
              "The Benefit was created, but could not be verified in the Benefits list. Open Benefits to check it.",
          }
        : {}),
      ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
    });
    const recover = (list: Benefit[]) => {
      const fresh = list.filter(
        (b) =>
          !p.existingBenefitIds.includes(b.id) &&
          b.created_by_membership_id === c.membershipId,
      );
      if (!fresh.length) return null;
      const matches = fresh.filter(
        (b) =>
          Date.parse(b.created_at) >= p.preparedAt &&
          b.title === p.title &&
          b.description === p.description &&
          b.benefit_class === p.benefitClass &&
          b.financial_type ===
            (p.benefitClass === "financial" ? p.benefitType : null) &&
          b.non_financial_type ===
            (p.benefitClass === "non_financial" ? p.benefitType : null) &&
          b.organisational_unit_id === p.unitId &&
          b.site_unit_id === p.siteId &&
          b.owner_membership_id === p.ownerId &&
          b.category_id === null &&
          b.status === "draft" &&
          b.is_standalone_initiative === true,
      );
      if (matches.length !== 1 || fresh.length !== 1) return fail(unverifiable);
      remember(matches[0]!.id);
      return success(matches[0]!.id, matches[0], true);
    };
    const prior = attempts.get(attemptKey);
    if (prior?.id)
      return success(
        prior.id,
        existing.find((b) => b.id === prior.id),
        true,
      );
    requireValid(
      p.existingBenefitIds.every((id) => existing.some((b) => b.id === id)),
      stale,
    );
    const recovered = recover(existing);
    if (recovered) return recovered;
    if (prior) return fail(unverifiable);
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("create_benefit_draft", {
        target_title: p.title,
        target_organisational_unit_id: p.unitId,
        target_benefit_class: p.benefitClass,
        target_is_standalone_initiative: true,
        ...(p.description !== null
          ? { target_description: p.description }
          : {}),
        ...(p.benefitClass === "financial"
          ? { target_financial_type: p.benefitType }
          : { target_non_financial_type: p.benefitType }),
      });
      if (!r.error && z.string().uuid().safeParse(r.data).success) {
        const id = r.data!;
        remember(id);
        try {
          return success(
            id,
            (await rows(c, unitIds)).find((b) => b.id === id),
          );
        } catch {
          return success(id, undefined);
        }
      }
      error = r.error;
    } catch (e) {
      error = e;
    }
    const after = recover(await rows(c, unitIds));
    if (after) return after;
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    if (["42501", "P0002", "22023", "23514", "55000"].includes(code)) {
      attempts.delete(attemptKey);
      return fail(mapBenefitMutationError(error));
    }
    return fail(unverifiable);
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
