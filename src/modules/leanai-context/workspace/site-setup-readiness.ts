import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";

import {
  resolveActiveSiteScope,
  type PortfolioSiteScope,
} from "@/lib/organisation/portfolio-site-scope";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import {
  organisationHasModuleEntitlement,
  type PlanModuleCode,
} from "@/modules/billing/module-entitlements";
import { MATURITY_PERMISSIONS } from "@/modules/maturity/scoring";
import {
  FIVE_S_PERMISSIONS,
  GEMBA_PERMISSIONS,
  PEOPLE_PERMISSIONS,
  PROBLEM_SOLVING_PERMISSIONS,
  PROJECTS_PERMISSIONS,
  SKILLS_PERMISSIONS,
  SUGGESTIONS_PERMISSIONS,
  TRAINING_PERMISSIONS,
} from "@/modules/operational/permissions";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { isSiteUnitType } from "@/modules/organisation/site-semantics";
import {
  currentMemberHasGrantPermission,
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { listSkillsStarterPacks } from "@/modules/skills/templates/catalogue";
import { listTrainingStarterPacks } from "@/modules/training/templates/catalogue";

import { loadWorkspaceInviteAccess } from "./setup-invite-access";
import type { Database } from "@/platform/supabase/database.types";

import type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "./site-setup-readiness-types";

export type {
  SiteSetupReadiness,
  SiteSetupStep,
} from "./site-setup-readiness-types";

type Count = { count: number } | { status: "restricted" | "unavailable" };

type CountResult = PromiseLike<{
  count: number | null;
  error: { code?: string } | null;
}>;

type StepDescription = Omit<
  SiteSetupStep,
  "status" | "count" | "canApplyInChat"
>;

const STRUCTURE: StepDescription = {
  key: "site_structure",
  order: 1,
  scope: "site",
  label: "Site structure",
  why: "Areas and lines are where people, standards and schedules attach.",
  route: "/platform/settings/structure",
  routeLabel: "Open organisation structure",
};

const PEOPLE: StepDescription = {
  key: "site_people",
  order: 2,
  scope: "site",
  label: "People assigned to this site",
  why: "People need a site assignment or primary work area to own work here.",
  route: "/platform/settings/people",
  routeLabel: "Open people settings",
};
const FOUNDATIONS: StepDescription = {
  key: "org_ci_foundations",
  order: 3,
  scope: "organisation",
  label: "CI foundations",
  why: "These catalogues are shared across sites.",
  route: "/platform/maturity/models",
  routeLabel: "Open Maturity frameworks",
};
const SUGGESTIONS: StepDescription = {
  key: "site_suggestions",
  order: 4,
  scope: "site",
  label: "Suggestion programme",
  why: "Publish an active programme available at this site.",
  route: "/platform/suggestions/programmes",
  routeLabel: "Open Suggestion programmes",
};
const FIVE_S: StepDescription = {
  key: "site_five_s",
  order: 5,
  scope: "site",
  label: "5S standards",
  why: "Publish a 5S standard applicable to a unit at this site.",
  route: "/platform/5s/setup/quick-start",
  routeLabel: "Open 5S quick start",
};
const GEMBA: StepDescription = {
  key: "site_gemba",
  order: 6,
  scope: "site",
  label: "Gemba definitions",
  why: "Publish a Gemba definition applicable to a unit at this site.",
  route: "/platform/gemba/setup/quick-start",
  routeLabel: "Open Gemba quick start",
};
const ASSESSMENT: StepDescription = {
  key: "site_maturity_assessment",
  order: 7,
  scope: "site",
  label: "Maturity assessment",
  why: "Start an assessment at this site using a published organisation framework.",
  route: "/platform/maturity/assessments/new",
  routeLabel: "Start a Maturity assessment",
};
const SKILLS_TRAINING: StepDescription = {
  key: "site_skills_training",
  order: 8,
  scope: "site",
  label: "Skills and Training",
  why: "Catalogues are organisation-wide; requirements can target the site.",
  route: "/platform/skills/setup",
  routeLabel: "Open Skills setup",
};

function failure(error: unknown): Count {
  unstable_rethrow(error);
  return {
    status:
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "42501"
        ? "restricted"
        : "unavailable",
  };
}

async function countRows(query: CountResult): Promise<Count> {
  const { count, error } = await query;
  if (error) return failure(error);
  return typeof count === "number" ? { count } : { status: "unavailable" };
}

async function guarded(
  check: () => Promise<boolean>,
  query: () => Promise<Count>,
): Promise<Count> {
  try {
    if (!(await check())) return { status: "restricted" };
    return await query();
  } catch (error) {
    return failure(error);
  }
}

async function anyAllowed(...checks: Promise<boolean>[]): Promise<boolean> {
  // One confirmed permission suffices; otherwise don't hide an unavailable
  // probe behind a separate denial.
  const results = await Promise.allSettled(checks);
  if (results.some((result) => result.status === "fulfilled" && result.value))
    return true;
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
  return false;
}

async function routePermission(check: () => Promise<boolean>) {
  try {
    return (await check()) ? {} : { canOpenRoute: false as const };
  } catch (error) {
    unstable_rethrow(error);
    return { canOpenRoute: false as const };
  }
}

function step(
  description: StepDescription,
  result: Count,
  canApplyInChat = false,
): SiteSetupStep {
  return "status" in result
    ? { ...description, ...result, canApplyInChat: false, canOpenRoute: false }
    : {
        ...description,
        count: result.count,
        status: result.count > 0 ? "ready" : "missing",
        canApplyInChat,
      };
}

function combinedResult(counts: Count[], requireAll: boolean): Count {
  if (
    counts.some(
      (result) => "status" in result && result.status === "unavailable",
    )
  )
    return { status: "unavailable" };
  if (counts.some((result) => "status" in result))
    return { status: "restricted" };
  const values = counts.flatMap((result) =>
    "count" in result ? [result.count] : [],
  );
  return {
    count:
      requireAll && values.some((value) => value === 0)
        ? 0
        : values.reduce((total, value) => total + value, 0),
  };
}

function countText(result: Count): string {
  return "count" in result ? String(result.count) : result.status;
}

export async function loadLeanAiSiteSetupReadiness({
  supabase,
  site,
  organisationId,
  membershipId,
  scope,
}: {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId?: string;
  scope?: PortfolioSiteScope | null;
}): Promise<SiteSetupReadiness> {
  if (site.mode !== "site")
    return {
      mode: "all",
      explanation:
        "Site setup is checked one site at a time. Choose a site in the site selector to see its setup order.",
    };

  const siteId = site.activeSiteId;
  const selected = site.sites.find(({ id }) => id === siteId);
  if (!siteId || !selected) return { unavailable: true };

  try {
    const entitlements = await loadCurrentOrganisationEntitlements();
    const entitled = (module: PlanModuleCode) =>
      organisationHasModuleEntitlement(entitlements, module);
    const scoped = (permission: string) =>
      currentMemberHasScopedPermission(permission, siteId);
    const org = (permission: string) =>
      currentMemberHasScopedPermission(permission);
    const readHierarchy = scoped("hierarchy.read");
    const visibleSite = (async (): Promise<Count> => {
      try {
        if (!(await readHierarchy)) return { status: "restricted" };
        const { data, error } = await supabase
          .from("organisation_units")
          .select("id,unit_type")
          .eq("organisation_id", organisationId)
          .eq("id", siteId)
          .eq("status", "active")
          .maybeSingle();
        if (error) return failure(error);
        return data?.id === siteId && isSiteUnitType(data.unit_type)
          ? { count: 1 }
          : { status: "restricted" };
      } catch (error) {
        return failure(error);
      }
    })();
    // Promise resolves to an explicit failure to isolate hierarchy-dependent steps.
    // A caller-supplied scope may be reused only if resolved from this server context.
    const subtree = (async (): Promise<
      { unitIds: string[] } | { status: "restricted" | "unavailable" }
    > => {
      const visible = await visibleSite;
      if ("status" in visible) return visible;
      try {
        const resolved =
          scope === undefined
            ? await resolveActiveSiteScope(supabase, site, organisationId)
            : scope;
        return resolved?.unitIds?.includes(siteId)
          ? { unitIds: resolved.unitIds }
          : { status: "unavailable" };
      } catch (error) {
        const result = failure(error);
        return "status" in result ? result : { status: "unavailable" };
      }
    })();
    const inSubtree = async (
      query: (unitIds: string[]) => Promise<Count>,
    ): Promise<Count> => {
      const result = await subtree;
      return "status" in result ? result : query(result.unitIds);
    };

    // The tables share this tenant column, but dynamic builders do not retain
    // a common-column type. The session client still enforces RLS.
    const sessionClient: SupabaseClient = supabase;
    const count = (table: keyof Database["public"]["Tables"], columns = "id") =>
      sessionClient
        .from(table)
        .select(columns, { count: "exact", head: true })
        .eq("organisation_id", organisationId);

    const structure = (async () => {
      const result = await guarded(
        () => readHierarchy,
        () =>
          inSubtree((ids) => {
            const descendants = ids.filter((id) => id !== siteId);
            return descendants.length > 0
              ? countRows(
                  count("organisation_units")
                    .eq("status", "active")
                    .in("id", descendants),
                )
              : Promise.resolve({ count: 0 });
          }),
      );
      const link = await routePermission(() => readHierarchy);
      const manage =
        "count" in result
          ? (await routePermission(() => scoped("hierarchy.manage")))
              .canOpenRoute !== false
          : false;
      return step({ ...STRUCTURE, ...link }, result, manage);
    })();

    // People setup is a core administration feature, independent from the
    // optional People HR product module. Use the same read RPC as the directory.
    const hasSetupAreas = async () => {
      const result = await structure;
      return result.status === "ready" && (result.count ?? 0) > 0;
    };
    const canManageSuggestionSetup = () =>
      currentMemberHasPermission(SUGGESTIONS_PERMISSIONS.programmesManage);
    const canManageSiteSetup = async (permission: string) =>
      (await hasSetupAreas()) &&
      (
        await routePermission(() =>
          anyAllowed(
            currentMemberHasPermission(permission),
            scoped(permission),
          ),
        )
      ).canOpenRoute !== false;

    const people = (async () => {
      const result = await guarded(
        () => scoped(PEOPLE_PERMISSIONS.capabilityRead),
        async () => {
          const visible = await visibleSite;
          if ("status" in visible) return visible;
          const { data, error } = await supabase.rpc("get_people_directory", {
            target_site_unit_id: siteId,
            target_status: "active",
            target_page_size: 1,
          });
          if (error) return failure(error);
          const total =
            data && typeof data === "object" && !Array.isArray(data)
              ? data.total_count
              : null;
          if (
            typeof total !== "number" ||
            !Number.isSafeInteger(total) ||
            total < 0
          )
            return { status: "unavailable" };
          // A person visible in the directory is sufficient evidence. With
          // zero rows, only org-wide capability + role visibility can rule out
          // people whose primary area is elsewhere but who have a site grant.
          if (
            total === 0 &&
            !(
              (await org(PEOPLE_PERMISSIONS.capabilityRead)) &&
              (await org("roles.read"))
            )
          )
            return { status: "restricted" };
          return { count: total };
        },
      );
      const link = await routePermission(() =>
        anyAllowed(
          ...[
            "invitations.manage",
            "workforce.provision",
            "workforce.import",
            "roles.delegate",
          ].map((permission) => currentMemberHasPermission(permission)),
        ),
      );
      const canInvite =
        "count" in result &&
        result.count === 0 &&
        (
          await routePermission(
            async () => (await loadWorkspaceInviteAccess(site)).length > 0,
          )
        ).canOpenRoute !== false;
      return step({ ...PEOPLE, ...link }, result, canInvite);
    })();

    const suggestionCatalogRead = () =>
      anyAllowed(
        org(SUGGESTIONS_PERMISSIONS.programmesManage),
        org(SUGGESTIONS_PERMISSIONS.read),
        org(SUGGESTIONS_PERMISSIONS.submit),
        org(SUGGESTIONS_PERMISSIONS.review),
        currentMemberHasScopedPermission(
          SUGGESTIONS_PERMISSIONS.read,
          null,
          membershipId,
        ),
        currentMemberHasScopedPermission(
          SUGGESTIONS_PERMISSIONS.submit,
          null,
          membershipId,
        ),
      );
    const maturityFrameworks = entitled("maturity")
      ? guarded(
          () => currentMemberHasGrantPermission(MATURITY_PERMISSIONS.read),
          () =>
            countRows(
              count("maturity_model_versions").eq("status", "published"),
            ),
        )
      : null;
    const foundationChecks = [
      maturityFrameworks && {
        label: "published frameworks",
        probe: maturityFrameworks,
        route: FOUNDATIONS.route,
        routeLabel: FOUNDATIONS.routeLabel,
        canOpen: () =>
          currentMemberHasPermission(MATURITY_PERMISSIONS.modelsManage),
      },
      entitled("problem_solving") && {
        label: "active problem-solving methods",
        probe: guarded(
          () =>
            anyAllowed(
              ...[
                PROBLEM_SOLVING_PERMISSIONS.view,
                PROBLEM_SOLVING_PERMISSIONS.create,
                PROBLEM_SOLVING_PERMISSIONS.manage,
                PROBLEM_SOLVING_PERMISSIONS.methodsManage,
              ].map(org),
            ),
          () =>
            countRows(count("problem_solving_methods").eq("status", "active")),
        ),
        route: "/platform/problem-solving",
        routeLabel: "Open Problem Solving",
        canOpen: () =>
          currentMemberHasPermission(PROBLEM_SOLVING_PERMISSIONS.view),
      },
      entitled("projects") && {
        label: "published CI methodologies",
        probe: guarded(
          () =>
            anyAllowed(
              currentMemberHasGrantPermission(PROJECTS_PERMISSIONS.read),
              currentMemberHasGrantPermission(PROJECTS_PERMISSIONS.manage),
            ),
          () =>
            countRows(
              count(
                "ci_project_methodology_versions",
                "id,ci_project_methodologies!inner(id)",
              )
                .eq("status", "published")
                .eq("ci_project_methodologies.status", "active"),
            ),
        ),
        route: "/platform/projects/methodologies",
        routeLabel: "Open CI methodologies",
        canOpen: () => org(PROJECTS_PERMISSIONS.manage),
      },
      entitled("suggestions") && {
        label: "active Suggestion categories",
        probe: guarded(suggestionCatalogRead, () =>
          countRows(count("suggestion_categories").eq("status", "active")),
        ),
        route: SUGGESTIONS.route,
        routeLabel: SUGGESTIONS.routeLabel,
        canOpen: () =>
          currentMemberHasPermission(SUGGESTIONS_PERMISSIONS.programmesManage),
      },
    ].filter((entry) => entry !== null && entry !== false);

    const foundations = foundationChecks.length
      ? (async () => {
          const results = await Promise.all(
            foundationChecks.map(({ probe }) => probe),
          );
          const missingIndex = results.findIndex(
            (result) => "count" in result && result.count === 0,
          );
          const target = foundationChecks[missingIndex] ?? foundationChecks[0]!;
          const link = await routePermission(target.canOpen);
          return step(
            {
              ...FOUNDATIONS,
              route: target.route,
              routeLabel: target.routeLabel,
              why: `Organisation-wide: ${foundationChecks.map(({ label }, index) => `${label}: ${countText(results[index]!)}`).join("; ")}.`,
              ...link,
            },
            combinedResult(results, true),
            missingIndex >= 0 &&
              (target.route === SUGGESTIONS.route ||
                target.route === FOUNDATIONS.route ||
                target.route === "/platform/projects/methodologies") &&
              link.canOpenRoute !== false,
          );
        })()
      : null;

    const suggestions = entitled("suggestions")
      ? (async () => {
          const result = await guarded(suggestionCatalogRead, () =>
            inSubtree((ids) =>
              // Same workspace applicability as form options: NULL is org-wide,
              // otherwise the configured unit belongs to this site. The submission
              // RPC checks visibility of the applicable unit, not site ancestry.
              countRows(
                count(
                  "suggestion_programme_versions",
                  "id,suggestion_programmes!inner(id)",
                )
                  .eq("lifecycle", "published")
                  .eq("suggestion_programmes.status", "active")
                  .or(
                    `applicable_unit_id.is.null,applicable_unit_id.in.(${ids.join(",")})`,
                  ),
              ),
            ),
          );
          const link = await routePermission(canManageSuggestionSetup);
          return step(
            { ...SUGGESTIONS, ...link },
            result,
            "count" in result &&
              result.count === 0 &&
              link.canOpenRoute !== false,
          );
        })()
      : null;

    const fiveS = entitled("five_s")
      ? (async () => {
          const result = await guarded(
            () => scoped(FIVE_S_PERMISSIONS.read),
            () =>
              inSubtree((ids) =>
                Promise.all([
                  countRows(
                    count(
                      "five_s_standards",
                      "id,five_s_standard_versions!inner(id),five_s_standard_applicable_units!inner(unit_id)",
                    )
                      .eq("visibility_scope", "site")
                      .eq("five_s_standard_versions.status", "published")
                      .in("five_s_standard_applicable_units.unit_id", ids),
                  ),
                  countRows(
                    count(
                      "five_s_standards",
                      "id,five_s_standard_versions!inner(id)",
                    )
                      .eq("visibility_scope", "org")
                      .eq("five_s_standard_versions.status", "published"),
                  ),
                ]).then((counts) => combinedResult(counts, false)),
              ),
          );
          if ("count" in result && result.count > 0)
            return step(
              {
                ...FIVE_S,
                route: "/platform/5s/standards",
                routeLabel: "Open 5S standards",
              },
              result,
            );
          return step(
            {
              ...FIVE_S,
              ...(await routePermission(() =>
                currentMemberHasPermission(FIVE_S_PERMISSIONS.standardsManage),
              )),
            },
            result,
            "count" in result &&
              result.count === 0 &&
              (await canManageSiteSetup(FIVE_S_PERMISSIONS.standardsManage)),
          );
        })()
      : null;

    const gemba = entitled("gemba")
      ? (async () => {
          const result = await guarded(
            () => scoped(GEMBA_PERMISSIONS.read),
            () =>
              inSubtree((ids) =>
                Promise.all([
                  countRows(
                    count(
                      "gemba_definitions",
                      "id,gemba_definition_versions!inner(id),gemba_definition_applicable_units!inner(unit_id)",
                    )
                      .eq("visibility_scope", "site")
                      .eq("gemba_definition_versions.status", "published")
                      .in("gemba_definition_applicable_units.unit_id", ids)
                      .is("archived_at", null),
                  ),
                  countRows(
                    count(
                      "gemba_definitions",
                      "id,gemba_definition_versions!inner(id)",
                    )
                      .eq("visibility_scope", "org")
                      .eq("gemba_definition_versions.status", "published")
                      .is("archived_at", null),
                  ),
                ]).then((counts) => combinedResult(counts, false)),
              ),
          );
          if ("count" in result && result.count > 0)
            return step(
              {
                ...GEMBA,
                route: "/platform/gemba/definitions",
                routeLabel: "Open Gemba definitions",
              },
              result,
            );
          return step(
            {
              ...GEMBA,
              ...(await routePermission(() =>
                currentMemberHasPermission(GEMBA_PERMISSIONS.definitionsManage),
              )),
            },
            result,
            "count" in result &&
              result.count === 0 &&
              (await canManageSiteSetup(GEMBA_PERMISSIONS.definitionsManage)),
          );
        })()
      : null;

    const assessment = maturityFrameworks
      ? (async () => {
          let why = ASSESSMENT.why;
          const result = await guarded(
            () => scoped(MATURITY_PERMISSIONS.read),
            async () => {
              const frameworks = await maturityFrameworks;
              if ("status" in frameworks) return frameworks;
              if (frameworks.count === 0) {
                why =
                  "Publish an organisation Maturity framework first (CI foundations).";
                return { count: 0 };
              }
              return inSubtree((ids) =>
                countRows(
                  count("maturity_assessments").or(
                    `site_unit_id.eq.${siteId},and(site_unit_id.is.null,unit_id.in.(${ids.join(",")}))`,
                  ),
                ),
              );
            },
          );
          const routeAccess = await routePermission(() =>
            anyAllowed(
              scoped(MATURITY_PERMISSIONS.assessSelf),
              scoped(MATURITY_PERMISSIONS.assessFormal),
            ),
          );
          return step(
            { ...ASSESSMENT, why, ...routeAccess },
            result,
            "count" in result &&
              result.count === 0 &&
              why === ASSESSMENT.why &&
              routeAccess.canOpenRoute !== false,
          );
        })()
      : null;

    const skillTrainingChecks = [
      entitled("skills") && {
        noun: "skills",
        hasStarter: () =>
          countRows(
            count("skill_setup_bundles")
              .in(
                "template_key",
                listSkillsStarterPacks().map(({ key }) => key),
              )
              .in("status", ["draft", "published"]),
          ),
        probe: guarded(
          () => scoped(SKILLS_PERMISSIONS.read),
          () => countRows(count("skills").eq("status", "active")),
        ),
        requirements: guarded(
          () => scoped(SKILLS_PERMISSIONS.read),
          () =>
            inSubtree((ids) =>
              countRows(
                count("skill_requirements").in("organisational_unit_id", ids),
              ),
            ),
        ),
        route: "/platform/skills/setup",
        routeLabel: "Open Skills setup",
        canOpen: async () =>
          (await org(SKILLS_PERMISSIONS.catalogManage)) &&
          (await org(SKILLS_PERMISSIONS.requirementsManage)),
      },
      entitled("training") && {
        noun: "courses",
        hasStarter: () =>
          countRows(
            count("training_setup_bundles")
              .in(
                "template_key",
                listTrainingStarterPacks().map(({ key }) => key),
              )
              .in("status", ["draft", "published"]),
          ),
        probe: guarded(
          () => scoped(TRAINING_PERMISSIONS.read),
          () =>
            countRows(
              count("training_course_versions").eq("status", "published"),
            ),
        ),
        requirements: guarded(
          () => scoped(TRAINING_PERMISSIONS.read),
          () =>
            inSubtree((ids) =>
              countRows(
                count("training_requirements").in(
                  "organisational_unit_id",
                  ids,
                ),
              ),
            ),
        ),
        route: "/platform/training/setup",
        routeLabel: "Open Training setup",
        canOpen: async () =>
          (await org(TRAINING_PERMISSIONS.catalogManage)) &&
          (await org(TRAINING_PERMISSIONS.curriculumManage)),
      },
    ].filter((entry) => entry !== false);

    const skillsTraining = skillTrainingChecks.length
      ? (async () => {
          const [catalogues, requirements] = await Promise.all([
            Promise.all(skillTrainingChecks.map(({ probe }) => probe)),
            Promise.all(skillTrainingChecks.map((entry) => entry.requirements)),
          ]);
          const visibility = combinedResult(
            [...catalogues, ...requirements],
            false,
          );
          const starters = await Promise.all(
            skillTrainingChecks.map(async (check, index) => {
              const result = catalogues[index];
              if (
                !("count" in visibility) ||
                !result ||
                !("count" in result) ||
                result.count !== 0
              )
                return null;
              return guarded(check.canOpen, check.hasStarter);
            }),
          );
          const eligibleIndex = starters.findIndex(
            (starter) => starter && "count" in starter && starter.count === 0,
          );
          const target =
            skillTrainingChecks[
              eligibleIndex >= 0
                ? eligibleIndex
                : catalogues.findIndex(
                    (result) => "count" in result && result.count === 0,
                  )
            ] ?? skillTrainingChecks[0]!;
          const canApply = eligibleIndex >= 0;
          const existingStarters = starters.flatMap((starter, index) =>
            starter && "count" in starter && starter.count > 0
              ? [
                  `${skillTrainingChecks[index]!.noun}: existing starter, review in setup`,
                ]
              : [],
          );
          return step(
            {
              ...SKILLS_TRAINING,
              route: target.route,
              routeLabel: target.routeLabel,
              label:
                skillTrainingChecks.length > 1
                  ? SKILLS_TRAINING.label
                  : target.noun === "skills"
                    ? "Skills"
                    : "Training",
              why: `Organisation catalogue: ${skillTrainingChecks.map(({ noun }, index) => `${noun}: ${countText(catalogues[index]!)}`).join("; ")}. Site requirements: ${skillTrainingChecks.map(({ noun }, index) => `${noun}: ${countText(requirements[index]!)}`).join("; ")}.${existingStarters.length ? ` ${existingStarters.join("; ")}.` : ""}`,
              ...(await routePermission(target.canOpen)),
            },
            "count" in visibility
              ? combinedResult(catalogues, true)
              : visibility,
            canApply,
          );
        })()
      : null;

    const steps = (
      await Promise.all([
        structure,
        people,
        foundations,
        suggestions,
        fiveS,
        gemba,
        assessment,
        skillsTraining,
      ])
    ).filter((item): item is SiteSetupStep => item !== null);
    return {
      mode: "site",
      siteName: selected.name,
      steps,
      nextPrerequisite:
        steps.find(({ status }) => status === "missing") ?? null,
      readyCount: steps.filter(({ status }) => status === "ready").length,
      checkedCount: steps.filter(
        ({ status }) => status === "ready" || status === "missing",
      ).length,
    };
  } catch (error) {
    unstable_rethrow(error);
    return { unavailable: true };
  }
}
