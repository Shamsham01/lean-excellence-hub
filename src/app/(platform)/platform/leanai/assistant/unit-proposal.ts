import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { friendlyRpcError } from "@/modules/organisation/structure-errors";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { formatUnitTypeLabel } from "@/modules/organisation/unit-types";
import {
  suggestOrganisationUnitCode,
  validateOrganisationUnitCode,
} from "@/modules/organisation-setup/unit-code";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

import {
  prepareUnitHierarchy,
  type UnitHierarchyPlan,
} from "./hierarchy-unit-plan";

type UnitProposal = Extract<WorkspaceRecordProposal, { type: "unit.create" }>;
type Client = SupabaseClient<Database>;
type Sibling = {
  id: string;
  code: string;
  name: string;
  unit_type: string | null;
};
type Failure = { ok: false; message: string };

const PAGE_SIZE = 500;

const nameKey = (name: string) => name.trim().normalize("NFKC").toLowerCase();

async function permitSite(site: ActiveSiteContext) {
  if (site.mode !== "site" || !site.activeSiteId)
    return {
      ok: false,
      message: "Choose a specific site before creating areas.",
    } as const;
  if (
    !(await currentMemberHasScopedPermission(
      "hierarchy.manage",
      site.activeSiteId,
    ))
  )
    return {
      ok: false,
      message: "You do not have permission to manage structure at this site.",
    } as const;
  if (
    !(await currentMemberHasScopedPermission(
      "hierarchy.read",
      site.activeSiteId,
    ))
  )
    return {
      ok: false,
      message:
        "You do not have permission to verify existing areas at this site.",
    } as const;
  return { ok: true, parent: site.activeSiteId } as const;
}

async function existingSiblings(
  supabase: Client,
  organisationId: string,
  parent: string,
) {
  const rows: Sibling[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const result = await supabase
      .from("organisation_units")
      .select("id, code, name, unit_type")
      .eq("organisation_id", organisationId)
      .eq("parent_unit_id", parent)
      .eq("status", "active")
      .order("id")
      .range(offset, offset + PAGE_SIZE - 1);
    if (result.error || !result.data)
      throw result.error ?? new Error("Missing sibling rows");
    rows.push(...result.data);
    if (result.data.length < PAGE_SIZE) return rows;
  }
}

function duplicate(name: string): Failure {
  return {
    ok: false,
    message: `“${name}” already exists under this site. Request a new proposal for any areas still needed.`,
  };
}

export async function prepareWorkspaceUnitProposal({
  supabase,
  site,
  organisationId,
  proposal,
}: {
  supabase: Client;
  site: ActiveSiteContext;
  organisationId: string;
  proposal: UnitProposal;
}): Promise<
  | Failure
  | {
      ok: true;
      codes?: string[];
      unitPlan?: UnitHierarchyPlan;
      preview: {
        title: string;
        target: string;
        changes: { label: string; value: string }[];
      };
    }
> {
  try {
    const permission = await permitSite(site);
    if (!permission.ok) return permission;

    if (proposal.unit.units.some((unit) => unit.parent !== undefined))
      return prepareUnitHierarchy({ supabase, site, organisationId, proposal });
    const siblings = await existingSiblings(
      supabase,
      organisationId,
      permission.parent,
    );
    for (const { name } of proposal.unit.units) {
      if (siblings.some((unit) => nameKey(unit.name) === nameKey(name)))
        return prepareUnitHierarchy({
          supabase,
          site,
          organisationId,
          proposal,
        });
    }

    const taken: string[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const result = await supabase
        .from("organisation_units")
        .select("code")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(offset, offset + PAGE_SIZE - 1);
      if (result.error || !result.data)
        throw result.error ?? new Error("Missing unit codes");
      taken.push(...result.data.map(({ code }) => code));
      if (result.data.length < PAGE_SIZE) break;
    }
    const codes: string[] = [];
    for (const { name } of proposal.unit.units) {
      const code =
        suggestOrganisationUnitCode(name, taken) ||
        suggestOrganisationUnitCode("unit", taken);
      if (!code)
        return {
          ok: false,
          message:
            "No unit code could be allocated. Try a different area name.",
        };
      taken.push(code);
      codes.push(code);
    }
    const siteName =
      site.sites.find(({ id }) => id === permission.parent)?.name ??
      "the selected site";
    return {
      ok: true,
      codes,
      preview: {
        title: `Review new areas for ${siteName}`,
        target: "Organisation structure",
        changes: [
          { label: "Site", value: siteName },
          {
            label: "New units",
            value: proposal.unit.units
              .map(
                ({ name, unit_type }) =>
                  `${name} (${formatUnitTypeLabel(unit_type)})`,
              )
              .join(", "),
          },
          { label: "Code", value: codes.join(", ") },
        ],
      },
    };
  } catch {
    return {
      ok: false,
      message:
        "The site structure could not be checked. Try again before creating areas.",
    };
  }
}

export type UnitBatchOutcome = {
  completedIds: string[];
  failed?: string;
  message?: string;
};

export async function createWorkspaceUnits({
  supabase,
  site,
  organisationId,
  proposal,
  codes,
  completedIds,
}: {
  supabase: Client;
  site: ActiveSiteContext;
  organisationId: string;
  proposal: UnitProposal;
  codes: string[];
  completedIds: string[];
}): Promise<Failure | { ok: true; outcome: UnitBatchOutcome }> {
  const permission = await permitSite(site);
  if (!permission.ok) return permission;
  const siblings = await existingSiblings(
    supabase,
    organisationId,
    permission.parent,
  );
  completedIds = [...completedIds];
  for (const [index, { name, unit_type }] of proposal.unit.units.entries()) {
    const matching = siblings.filter(
      (unit) => nameKey(unit.name) === nameKey(name),
    );
    const completed = completedIds[index];
    if (completed) {
      if (
        matching.length !== 1 ||
        !matching.some(
          (unit) =>
            unit.id === completed &&
            unit.code === codes[index] &&
            unit.unit_type === unit_type,
        )
      ) {
        return {
          ok: false,
          message: `Saved area “${name}” could not be verified. Check organisation structure and request a new proposal if needed.`,
        };
      }
    } else if (matching.length) {
      if (
        matching.length === 1 &&
        matching[0]?.code === codes[index] &&
        matching[0]?.unit_type === unit_type &&
        index === completedIds.length
      )
        completedIds.push(matching[0].id);
      else return duplicate(name);
    }
  }

  const ids = [...completedIds];
  for (const [index, { name, unit_type }] of proposal.unit.units.entries()) {
    if (ids[index]) continue;
    const check = validateOrganisationUnitCode(codes[index] ?? "");
    if (!check.ok)
      return {
        ok: false,
        message: "The approved area code is invalid. Request a new proposal.",
      };
    try {
      const { data, error } = await supabase.rpc("create_organisation_unit", {
        target_organisation_id: organisationId,
        target_parent_unit_id: permission.parent,
        unit_code: check.normalised,
        unit_name: name,
        unit_type,
      });
      if (error || !data) {
        return {
          ok: true,
          outcome: {
            completedIds: ids,
            failed: name,
            message:
              error?.code === "23505"
                ? `${friendlyRpcError(error, "")} Request a fresh proposal for the remaining areas.`
                : friendlyRpcError(
                    error ?? {},
                    "The unit could not be created. Check organisation structure before retrying.",
                  ),
          },
        };
      }
      ids.push(data);
    } catch {
      return {
        ok: true,
        outcome: {
          completedIds: ids,
          failed: name,
          message:
            "The outcome could not be confirmed. Check organisation structure before retrying.",
        },
      };
    }
  }
  return { ok: true, outcome: { completedIds: ids } };
}
