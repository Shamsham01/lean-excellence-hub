import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";

import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import {
  LEH_WORKPLACE_5S_STANDARD,
  LEH_WORKPLACE_5S_STARTING_THRESHOLD,
} from "@/modules/5s/templates";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
import { LEH_OPERATIONAL_GEMBA_WALK } from "@/modules/gemba/templates";
import { loadWorkspaceSetupAreas } from "@/modules/leanai-context/workspace/setup-areas";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
} from "@/modules/platform-shell/permissions";
import { resolveSuggestionCatalogCreateCode } from "@/modules/suggestions/catalog-code";
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import type { Database, Json } from "@/platform/supabase/database.types";

import {
  CI_METHODOLOGY_HREF,
  prepareCiMethodologyProposal,
  type CiMethodologySetupPlan,
} from "./ci-methodology-proposal";
import {
  prepareWorkspaceSetupProposal6B,
  type SetupPlan6B,
} from "./setup-proposal-6b";

import {
  prepareMaturityAssessmentProposal,
  type MaturityAssessmentSetupPlan,
  MATURITY_ASSESSMENTS_HREF,
} from "./maturity-assessment-proposal";

import {
  isShopfloorStart,
  prepareShopfloorStartProposal,
  shopfloorHref,
  type ShopfloorStartPlan,
} from "./shopfloor-start-proposal";

export type SetupPlan =
  | ShopfloorStartPlan
  | MaturityAssessmentSetupPlan
  | SetupPlan6B
  | CiMethodologySetupPlan
  | {
      type: "suggestion_categories.create";
      entries: { name: string; code: string }[];
    }
  | {
      type: "suggestion_programme.publish";
      name: string;
      code: string;
      reviewTargetDays: number | null;
    }
  | {
      type: "five_s_quick_start.publish";
      unitIds: string[];
      threshold: number | null;
    }
  | {
      type: "gemba_quick_start.publish";
      unitIds: string[];
      threshold: number | null;
    };
type Proposal = Extract<WorkspaceRecordProposal, { type: SetupPlan["type"] }>;
type Client = SupabaseClient<Database>;
type Failure = { ok: false; message: string; href?: string };
const fail = (message: string, href?: string): Failure => ({
  ok: false,
  message,
  ...(href ? { href } : {}),
});
const key = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const programmes = "/platform/suggestions/programmes";
const changed = () =>
  fail("This setup plan changed. Request a new proposal before approving.");

async function allRows<T>(
  load: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const result = await load(offset, offset + 499);
    if (result.error || !result.data)
      throw result.error ?? new Error("Missing setup rows");
    rows.push(...result.data);
    if (result.data.length < 500) return rows;
  }
}

export async function prepareWorkspaceSetupProposal({
  supabase,
  organisationId,
  organisationName,
  site,
  proposal,
  approvedPlan,
  retryRecordId,
  membershipId,
  preparedAfter,
}: {
  supabase: Client;
  organisationId: string;
  organisationName?: string;
  site: ActiveSiteContext;
  proposal: Proposal;
  approvedPlan?: SetupPlan;
  retryRecordId?: string;
  membershipId?: string;
  preparedAfter?: number;
}): Promise<
  | Failure
  | {
      ok: true;
      plan: SetupPlan;
      preview: {
        title: string;
        target: string;
        changes: { label: string; value: string }[];
      };
      notice?: string;
      definition?: Json;
      recoveredAssessmentId?: string;
      recoveredShopfloorId?: string;
    }
> {
  try {
    if (isShopfloorStart(proposal.type)) {
      if (approvedPlan && approvedPlan.type !== proposal.type) return changed();
      return await prepareShopfloorStartProposal({
        supabase,
        organisationId,
        site,
        proposal,
        ...(approvedPlan
          ? { approvedPlan: approvedPlan as ShopfloorStartPlan }
          : {}),
        ...(retryRecordId ? { retryRecordId } : {}),
        ...(membershipId ? { membershipId } : {}),
        ...(preparedAfter !== undefined ? { preparedAfter } : {}),
      });
    }
    if (proposal.type === "maturity_assessment.start") {
      if (approvedPlan && approvedPlan.type !== proposal.type) return changed();
      return await prepareMaturityAssessmentProposal({
        supabase,
        organisationId,
        site,
        proposal,
        ...(approvedPlan
          ? { approvedPlan: approvedPlan as MaturityAssessmentSetupPlan }
          : {}),
        ...(retryRecordId ? { retryRecordId } : {}),
        ...(membershipId ? { membershipId } : {}),
        ...(preparedAfter !== undefined ? { preparedAfter } : {}),
      });
    }
    if (proposal.type === "ci_methodology_starter.publish") {
      if (approvedPlan && approvedPlan.type !== proposal.type) return changed();
      return await prepareCiMethodologyProposal({
        supabase,
        organisationId,
        site,
        proposal,
        ...(approvedPlan
          ? { approvedPlan: approvedPlan as CiMethodologySetupPlan }
          : {}),
        ...(retryRecordId ? { retryRecordId } : {}),
      });
    }
    const siteId = site.mode === "site" ? site.activeSiteId : null;
    const selected = site.sites.find(({ id }) => id === siteId);
    if (!siteId || !selected)
      return fail("Choose a specific site before setting this up in chat.");
    if (approvedPlan && approvedPlan.type !== proposal.type) return changed();
    if (
      proposal.type === "people_invitation.send" ||
      proposal.type === "maturity_quick_start.publish" ||
      proposal.type === "skills_quick_start.draft" ||
      proposal.type === "training_quick_start.publish"
    ) {
      return await prepareWorkspaceSetupProposal6B({
        supabase,
        organisationId,
        site,
        proposal,
        ...(organisationName ? { organisationName } : {}),
        ...(approvedPlan ? { approvedPlan: approvedPlan as SetupPlan6B } : {}),
        ...(retryRecordId ? { retryRecordId } : {}),
      });
    }

    const moduleCode =
      proposal.type === "five_s_quick_start.publish"
        ? "five_s"
        : proposal.type === "gemba_quick_start.publish"
          ? "gemba"
          : "suggestions";
    const entitlements = await loadCurrentOrganisationEntitlements();
    if (!organisationHasModuleEntitlement(entitlements, moduleCode))
      return fail("This module is not available for your organisation.");
    const permission =
      moduleCode === "five_s"
        ? "five_s.standards.manage"
        : moduleCode === "gemba"
          ? "gemba.definitions.manage"
          : "suggestions.programmes.manage";
    if (
      !(await currentMemberHasPermission(permission)) &&
      (moduleCode === "suggestions" ||
        !(await currentMemberHasScopedPermission(permission, siteId)))
    )
      return fail("You do not have permission to set this up in chat.");
    const show = (
      plan: SetupPlan,
      title: string,
      target: string,
      values: [string, string][],
      notice?: string,
    ) => ({
      ok: true as const,
      plan,
      preview: {
        title,
        target,
        changes: values.map(([label, value]) => ({ label, value })),
      },
      ...(notice ? { notice } : {}),
    });
    if (proposal.type === "suggestion_categories.create") {
      const rows = await allRows((from, to) =>
        supabase
          .from("suggestion_categories")
          .select("name,code,status")
          .eq("organisation_id", organisationId)
          .order("id")
          .range(from, to),
      );
      const entries: { name: string; code: string }[] = [];
      const notes: string[] = [];
      const requested = proposal.setup.names!;
      if (
        approvedPlan?.type === proposal.type &&
        approvedPlan.entries.some(({ name }) => !requested.includes(name))
      )
        return changed();
      const names =
        approvedPlan?.type === proposal.type
          ? approvedPlan.entries.map(({ name }) => name)
          : requested;
      for (const name of names) {
        const signed =
          approvedPlan?.type === proposal.type
            ? approvedPlan.entries.find((entry) => entry.name === name)
            : undefined;
        const existing = rows.filter((row) => key(row.name) === key(name));
        if (existing.length) {
          if (
            signed &&
            !existing.some(
              (row) => row.status === "active" && row.code === signed.code,
            )
          )
            return changed();
          if (existing.some((row) => row.status !== "active"))
            notes.push(
              `“${name}” is deactivated; use Suggestion programmes to manage it.`,
            );
          else notes.push(`“${name}” is already active and will be skipped.`);
          continue;
        }
        const code = resolveSuggestionCatalogCreateCode({
          name,
          ...(signed ? { customCode: signed.code } : {}),
          existingCodes: [
            ...rows.map((row) => row.code),
            ...entries.map((row) => row.code),
          ],
        });
        if (!code.ok) return fail(code.message, programmes);
        entries.push({ name, code: code.code });
      }
      if (!entries.length && !approvedPlan)
        return fail(
          notes.join(" ") || "No new Suggestion categories to create.",
          programmes,
        );
      const scope = organisationName ?? "Your organisation";
      return show(
        { type: proposal.type, entries },
        "Review new Suggestion categories",
        "Suggestion programmes",
        [
          ["Scope", scope],
          ["New categories", entries.map((row) => row.name).join(", ")],
          ["Codes", entries.map((row) => row.code).join(", ")],
        ],
        notes.join(" "),
      );
    }

    const scope = await resolveActiveSiteScope(supabase, site, organisationId);
    if (!scope.unitIds?.includes(siteId)) return changed();
    if (proposal.type === "suggestion_programme.publish") {
      const [active, drafts] = await Promise.all([
        supabase
          .from("suggestion_programme_versions")
          .select("id,suggestion_programmes!inner(id)")
          .eq("organisation_id", organisationId)
          .eq("lifecycle", "published")
          .eq("suggestion_programmes.status", "active")
          .or(
            `applicable_unit_id.is.null,applicable_unit_id.in.(${scope.unitIds.join(",")})`,
          )
          .limit(1),
        allRows((from, to) =>
          supabase
            .from("suggestion_programmes")
            .select("id,name,code")
            .eq("organisation_id", organisationId)
            .order("id")
            .range(from, to),
        ),
      ]);
      if (active.error) throw active.error;
      if (active.data?.length)
        return fail(
          "A published Suggestion programme already applies to this site.",
          programmes,
        );
      const name = proposal.setup.name!;
      const reviewTargetDays = proposal.setup.review_target_days;
      if (
        drafts.some(
          (row) => row.id !== retryRecordId && key(row.name) === key(name),
        )
      )
        return fail(
          "A Suggestion programme with this name already exists. Choose a different name.",
          programmes,
        );
      const signed =
        approvedPlan?.type === proposal.type ? approvedPlan : undefined;
      if (
        retryRecordId &&
        (!signed ||
          !drafts.some(
            (row) =>
              row.id === retryRecordId &&
              row.code === signed.code &&
              key(row.name) === key(name),
          ))
      )
        return changed();
      const code = resolveSuggestionCatalogCreateCode({
        name,
        ...(signed ? { customCode: signed.code } : {}),
        existingCodes: drafts
          .filter((row) => row.id !== retryRecordId)
          .map((row) => row.code),
      });
      if (!code.ok) return fail(code.message, programmes);
      if (
        signed &&
        (signed.name !== name ||
          signed.code !== code.code ||
          signed.reviewTargetDays !== reviewTargetDays)
      )
        return changed();
      return show(
        { type: proposal.type, name, code: code.code, reviewTargetDays },
        "Review new Suggestion programme",
        "Suggestion programmes",
        [
          ["Programme", name],
          ["Code", code.code],
          [
            "Review target",
            reviewTargetDays === null
              ? "No target"
              : `${reviewTargetDays} days`,
          ],
          ["Available at", "All sites"],
        ],
      );
    }

    const areaRows = await loadWorkspaceSetupAreas(
      supabase,
      site,
      organisationId,
      scope,
    );
    if (!areaRows.length)
      return fail(
        "Add active areas under this site before setting up a starter.",
        "/platform/settings/structure",
      );
    const areas = proposal.setup.areas;
    const selectedAreas = Array.isArray(areas)
      ? areas.map((name) => {
          const matches = areaRows.filter((row) => key(row.name) === key(name));
          return { name, rows: matches };
        })
      : [];
    const bad = selectedAreas.find((area) => area.rows.length !== 1);
    if (bad)
      return fail(
        bad.rows.length
          ? `“${bad.name}” is ambiguous at this site. Choose a uniquely named area.`
          : `“${bad.name}” is not an active area at this site.`,
      );
    const chosen = Array.isArray(areas)
      ? selectedAreas.map((area) => area.rows[0]!)
      : areaRows;
    const unitIds = [...new Set(chosen.map((row) => row.id))].sort();
    const fiveS = proposal.type === "five_s_quick_start.publish";
    const threshold = fiveS
      ? (proposal.setup.threshold_percent ??
        LEH_WORKPLACE_5S_STARTING_THRESHOLD)
      : null;
    if (
      approvedPlan &&
      "unitIds" in approvedPlan &&
      (JSON.stringify(approvedPlan.unitIds) !== JSON.stringify(unitIds) ||
        approvedPlan.threshold !== threshold)
    )
      return changed();
    const name = fiveS
      ? LEH_WORKPLACE_5S_STANDARD.name
      : LEH_OPERATIONAL_GEMBA_WALK.name;
    const href = fiveS
      ? "/platform/5s/standards"
      : "/platform/gemba/definitions";
    const allAreaIds = areaRows.map((row) => row.id);
    const existing = fiveS
      ? supabase
          .from("five_s_standards")
          .select(
            "id,five_s_standard_versions!inner(id),five_s_standard_applicable_units!inner(unit_id)",
          )
          .eq("organisation_id", organisationId)
          .eq("display_name", name)
          .in("five_s_standard_versions.status", ["draft", "published"])
          .in("five_s_standard_applicable_units.unit_id", allAreaIds)
      : supabase
          .from("gemba_definitions")
          .select(
            "id,gemba_definition_versions!inner(id),gemba_definition_applicable_units!inner(unit_id)",
          )
          .eq("organisation_id", organisationId)
          .eq("display_name", name)
          .in("gemba_definition_versions.status", ["draft", "published"])
          .in("gemba_definition_applicable_units.unit_id", allAreaIds);
    const duplicate = await (
      retryRecordId ? existing.neq("id", retryRecordId) : existing
    ).limit(1);
    if (duplicate.error) throw duplicate.error;
    if (duplicate.data?.length)
      return fail(
        `The ${name} already has a draft or published starter for this site.`,
        href,
      );
    return show(
      { type: proposal.type, unitIds, threshold },
      `Review ${fiveS ? "5S" : "Gemba"} starter for ${selected.name}`,
      name,
      [
        ["Site", selected.name],
        ["Starter", name],
        ...(threshold === null
          ? []
          : [["Target threshold", `${threshold}%`] as [string, string]]),
        ["Applies to", [...new Set(chosen.map((row) => row.name))].join(", ")],
        ["Result", "Created and published"],
      ],
    );
  } catch (error) {
    unstable_rethrow(error);
    return fail(
      "LeanAI could not verify this setup. Check the setup page or try again.",
      proposal.type === "ci_methodology_starter.publish"
        ? CI_METHODOLOGY_HREF
        : proposal.type === "maturity_assessment.start"
          ? MATURITY_ASSESSMENTS_HREF
          : isShopfloorStart(proposal.type)
            ? shopfloorHref(proposal.type)
            : undefined,
    );
  }
}
