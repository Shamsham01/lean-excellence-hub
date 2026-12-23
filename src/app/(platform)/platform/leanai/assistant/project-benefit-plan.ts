import "server-only";
import { z } from "zod";
import {
  formatProjectReference,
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
import {
  FINANCIAL_TYPES,
  NON_FINANCIAL_TYPES,
  benefitClassLabel,
  financialTypeLabel,
  nonFinancialTypeLabel,
} from "@/lib/benefits/classification";
import { benefitStatusLabel } from "@/lib/benefits/status";
import { mapBenefitMutationError } from "@/lib/benefits/errors";
import type {
  WorkspaceProjectBenefitProposal,
  WorkspaceQuestion,
} from "@/platform/ai/workspace-interactive";
import { key, requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
  proposal: WorkspaceProjectBenefitProposal;
};
type Row = Pick<
  Database["public"]["Tables"]["ci_projects"]["Row"],
  "id" | "project_number" | "title" | "status"
>;
export type ProjectBenefitPlan = {
  siteId: string;
  projectId: string;
  label: string;
  status: string;
  updatedAt: string;
  unitId: string;
  ownerId: string;
  title: string;
  description: string | null;
  customDescription: boolean;
  benefitClass: "financial" | "non_financial";
  benefitType: string;
  linkedBenefitIds: string[];
  preparedAt: number;
};
const unverifiable =
  "The Benefit could not be verified safely. Check the Project before trying again.";
const stale =
  "This CI Project changed since the proposal was prepared. Request a new proposal before approving.";
const denied = "You do not have permission to create Benefits for CI Projects.";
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
          id: "project_benefit_q",
          field_key: field,
          prompt,
          options,
          allow_custom: field === "project_reference",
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
    "Choose a specific site before creating a Benefit for a CI Project in chat.",
  );
  for (const moduleCode of ["benefits", "projects"] as const) {
    const entitlement = await assertPlanModuleWrite(moduleCode);
    requireValid(entitlement.ok, entitlement.ok ? "" : entitlement.error);
  }
  requireValid(await currentMemberHasPermission("benefits.create"), denied);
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
      "id,project_number,title,status,updated_at,unit_id,site_unit_id,problem_statement,objective,expected_impact_summary,created_by_membership_id",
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
    "That CI Project belongs to another site's unit, so its Benefit would be outside this site. Use the Project page instead.",
  );
  requireValid(
    (await currentMemberHasScopedPermission("benefits.create")) ||
      (await currentMemberHasScopedPermission("benefits.create", unitId)),
    denied,
  );
}
const linkSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: z.string(),
  relationship_role: z.string(),
});
type Link = z.infer<typeof linkSchema>;
async function links(c: Context, id: string) {
  const r = await c.supabase.rpc("get_project_benefits", {
    target_project_id: id,
  });
  const parsed = z.object({ items: z.array(linkSchema) }).safeParse(r.data);
  requireValid(!r.error && parsed.success, unverifiable);
  const found = new Map<string, Link>();
  const add = (l: Link) => {
    if (!found.has(l.id) || l.relationship_role === "primary")
      found.set(l.id, l);
  };
  parsed.data.items.forEach(add);
  for (let offset = 0; ; offset += 500) {
    const snapshot = await c.supabase
      .from("benefit_source_links")
      .select(
        "benefit_id,relationship_role,improvement_benefits!benefit_source_links_benefit_fkey!inner(id,title,status)",
      )
      .eq("organisation_id", c.organisationId)
      .eq("source_resource_id", id)
      .order("id")
      .range(offset, offset + 499);
    requireValid(!snapshot.error && snapshot.data, unverifiable);
    for (const row of snapshot.data) {
      const joined = linkSchema.safeParse({
        ...row.improvement_benefits,
        relationship_role: row.relationship_role,
      });
      requireValid(
        joined.success && joined.data.id === row.benefit_id,
        unverifiable,
      );
      add(joined.data);
    }
    if (snapshot.data.length < 500) break;
  }
  return [...found.values()];
}
async function readBenefit(c: Context, id: string) {
  const r = await c.supabase
    .from("improvement_benefits")
    .select(
      "id,title,benefit_number,description,benefit_class,financial_type,non_financial_type,organisational_unit_id,site_unit_id,owner_membership_id,created_by_membership_id,created_at,category_id,status",
    )
    .eq("organisation_id", c.organisationId)
    .eq("id", id)
    .maybeSingle();
  requireValid(!r.error, unverifiable);
  return r.data;
}
function projectDescription(row: Awaited<ReturnType<typeof readState>>) {
  return (
    [
      ["Problem: ", row.problem_statement],
      ["Objective: ", row.objective],
      ["Expected impact: ", row.expected_impact_summary],
    ]
      .filter(([, v]) => v !== null)
      .map(([prefix, v]) => `${prefix}${v}`)
      .join("\n\n") || null
  );
}
export async function prepareWorkspaceProjectBenefit(
  c: Context & { userTexts: readonly string[] },
) {
  let projectHref: string | undefined;
  try {
    const { site, unitIds } = await scope(c);
    const d = c.proposal.project_benefit;
    const all = await rows(c, unitIds);
    const requested = new Set(
      (c.userTexts.at(-1) ?? "").match(/\bPROJ-\d{4}-\d+\b/giu)?.map(key) ?? [],
    );
    if (requested.size > 1)
      return fail("Create a Benefit for one CI Project per proposal.");
    if (!d.target)
      return question(
        "project_reference",
        "Which CI Project would you like to create a Benefit for?",
        choices([
          ...all.filter((r) => r.status !== "cancelled"),
          ...all.filter((r) => r.status === "cancelled"),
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
    if (!d.benefit_class)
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
    const existing = await links(c, row.id);
    const unit = await c.supabase
      .from("organisation_units")
      .select("name")
      .eq("organisation_id", c.organisationId)
      .eq("id", row.unit_id)
      .maybeSingle();
    requireValid(!unit.error && unit.data, unverifiable);
    const title =
      d.title ??
      (formatProjectReference(row.project_number, row.title) + " benefit")
        .slice(0, 200)
        .trim();
    const description = d.description ?? projectDescription(row);
    requireValid(
      !description || description.length <= 8000,
      "The default Benefit description is too long. Please provide a shorter description.",
    );
    const plan: ProjectBenefitPlan = {
      siteId: site.id,
      projectId: row.id,
      label: label(row),
      status: row.status,
      updatedAt: row.updated_at,
      unitId: row.unit_id,
      ownerId: row.created_by_membership_id,
      title,
      description,
      customDescription: d.description !== null,
      benefitClass: cls,
      benefitType: type,
      linkedBenefitIds: existing.map((l) => l.id).sort(),
      preparedAt: Date.now(),
    };
    const note = existing.length
      ? " Existing linked Benefits (" +
        existing.length +
        "): " +
        existing
          .slice(0, 6)
          .map((l) => l.title + " (" + benefitStatusLabel(l.status) + ")")
          .join("; ") +
        (existing.length > 6
          ? "; and " + (existing.length - 6) + " more."
          : ".")
      : "";
    return {
      ok: true as const,
      projectBenefitPlan: plan,
      preview: {
        title: "Create Benefit for CI Project for " + site.name,
        target: "Benefits",
        changes: [
          { label: "CI Project", value: plan.label },
          {
            label: "Project status",
            value: projectStatusLabel(row.status) + " (unchanged)",
          },
          { label: "Benefit title", value: title },
          { label: "Description", value: description ?? "Not specified" },
          { label: "Benefit class", value: benefitClassLabel(cls) },
          { label: "Benefit type", value: typeLabel(type) },
          { label: "Benefit unit", value: unit.data.name },
          { label: "Owner", value: "Project creator" },
          { label: "Category", value: "Not specified" },
          { label: "Benefit status", value: "Draft" },
        ],
        note:
          "The Benefit is linked to the CI Project as its primary source. Open the Benefit to complete the baseline and forecast." +
          note,
      },
    };
  } catch (e) {
    return fail(exception(e).message, projectHref);
  }
}
const pending = new Set<string>();
const attempts = new Map<string, { until: number; id?: string }>();
export async function applyWorkspaceProjectBenefit(
  c: Context,
  p: ProjectBenefitPlan,
) {
  const lock = JSON.stringify([c.organisationId, p.projectId]);
  const attemptKey = JSON.stringify([lock, c.membershipId, p]);
  if (pending.has(lock))
    return fail("This CI Project Benefit is already being saved.");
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
    requireValid(
      row.unit_id === p.unitId && row.created_by_membership_id === p.ownerId,
      stale,
    );
    const existing = await links(c, p.projectId);
    const success = async (
      id: string,
      alreadyCreated = false,
      linkUnverified = false,
    ) => {
      let b: Awaited<ReturnType<typeof readBenefit>> = null;
      try {
        b = await readBenefit(c, id);
      } catch {
        /* known success: never dispatch again */
      }
      return {
        ok: true as const,
        id,
        label: b?.benefit_number ?? b?.title ?? p.title,
        href: b ? "/platform/benefits/" + id : "/platform/benefits",
        ...(linkUnverified
          ? {
              warning:
                "The Benefit was created, but its Project link could not be verified. Check the Project page.",
            }
          : b && !unitIds.includes(b.site_unit_id ?? "")
            ? { warning: "The Benefit was created on the Project's unit." }
            : {}),
        ...(alreadyCreated ? { alreadyCreated: true as const } : {}),
      };
    };
    const recover = async (list: Link[]) => {
      const fresh = list.filter((l) => !p.linkedBenefitIds.includes(l.id));
      if (!fresh.length) return null;
      const matches: string[] = [];
      for (const l of fresh) {
        if (l.relationship_role !== "primary") continue;
        const b = await readBenefit(c, l.id);
        if (
          b &&
          b.created_by_membership_id === c.membershipId &&
          Date.parse(b.created_at) >= p.preparedAt &&
          b.title === p.title &&
          b.description === p.description &&
          b.benefit_class === p.benefitClass &&
          b.financial_type ===
            (p.benefitClass === "financial" ? p.benefitType : null) &&
          b.non_financial_type ===
            (p.benefitClass === "non_financial" ? p.benefitType : null) &&
          b.organisational_unit_id === p.unitId &&
          b.owner_membership_id === p.ownerId &&
          b.category_id === null
        )
          matches.push(l.id);
      }
      if (matches.length !== 1 || fresh.length !== 1) return fail(unverifiable);
      const id = matches[0]!;
      remember(id);
      return success(id, true);
    };
    const prior = attempts.get(attemptKey);
    if (prior?.id) return success(prior.id, true);
    const recovered = await recover(existing);
    if (recovered) return recovered;
    if (prior) return fail(unverifiable);
    requireValid(
      p.linkedBenefitIds.every((id) => existing.some((l) => l.id === id)) &&
        row.status === p.status &&
        row.updated_at === p.updatedAt,
      stale,
    );
    requireValid(
      p.customDescription || p.description === projectDescription(row),
      stale,
    );
    remember();
    let error: unknown;
    try {
      const r = await c.supabase.rpc("create_benefit_from_ci_project", {
        target_project_id: p.projectId,
        target_benefit_class: p.benefitClass,
        target_title: p.title,
        ...(p.customDescription && p.description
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
          const linked = await links(c, p.projectId);
          return success(
            id,
            false,
            !linked.some(
              (l) => l.id === id && l.relationship_role === "primary",
            ),
          );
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
      return fail(mapBenefitMutationError(error));
    }
    return fail(unverifiable);
  } catch (e) {
    return exception(e);
  } finally {
    pending.delete(lock);
  }
}
