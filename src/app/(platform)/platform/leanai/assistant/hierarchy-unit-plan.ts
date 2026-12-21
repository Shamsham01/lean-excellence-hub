import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { readActiveSiteUnits } from "@/modules/leanai-context/workspace/site-structure";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import { suggestOrganisationUnitCode } from "@/modules/organisation-setup/unit-code";
import { formatUnitTypeLabel } from "@/modules/organisation/unit-types";
import type { WorkspaceRecordProposal } from "@/platform/ai/workspace-interactive";
import { z } from "zod";

type Client = SupabaseClient<Database>;
type Proposal = Extract<WorkspaceRecordProposal, { type: "unit.create" }>;
type Parent = { id: string } | { entry: number };
export type UnitPlanEntry = {
  index: number;
  name: string;
  unit_type: string;
  parent: Parent;
  code: string;
  reusedId: string | null;
};
export type UnitHierarchyPlan = { entries: UnitPlanEntry[] };
type Failure = { ok: false; message: string; href?: string };
type Prepared = {
  ok: true;
  unitPlan: UnitHierarchyPlan;
  ids: (string | null)[];
  preview: {
    title: string;
    target: string;
    changes: { label: string; value: string }[];
  };
};
const href = "/platform/settings/structure";
const key = (name: string) => name.trim().normalize("NFKC").toLowerCase();
const changed =
  "This structure plan changed. Request a new proposal before approving.";
const uuid = z.string().uuid();
class HierarchyPlanError extends Error {}

export async function prepareUnitHierarchy({
  supabase,
  site,
  organisationId,
  proposal,
  approvedPlan,
}: {
  supabase: Client;
  site: ActiveSiteContext;
  organisationId: string;
  proposal: Proposal;
  approvedPlan?: UnitHierarchyPlan;
}): Promise<Failure | Prepared> {
  const fail = (message: string): Failure => ({ ok: false, message, href });
  if (site.mode !== "site" || !site.activeSiteId)
    return fail("Choose a specific site before creating areas.");
  const siteId = site.activeSiteId;
  try {
    if (
      !(await currentMemberHasScopedPermission("hierarchy.manage", siteId)) ||
      !(await currentMemberHasScopedPermission("hierarchy.read", siteId))
    )
      return {
        ok: false,
        message:
          "You do not have permission to manage and verify structure at this site.",
      };
    const rows = await readActiveSiteUnits(supabase, site, organisationId);
    const taken: string[] = [];
    if (!approvedPlan)
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase
          .from("organisation_units")
          .select("code")
          .eq("organisation_id", organisationId)
          .order("id")
          .range(offset, offset + 499);
        if (error || !data)
          throw new HierarchyPlanError("Unit codes unavailable");
        taken.push(...data.map((row) => row.code));
        if (data.length < 500) break;
      }
    const input = proposal.unit.units;
    const entries: UnitPlanEntry[] = [];
    const ids: (string | null)[] = [];
    const visiting = new Set<number>();
    const resolved = new Map<number, number>();
    const siblingKeys = new Set<string>();
    const depths: number[] = [];
    async function visit(index: number): Promise<number> {
      const previous = resolved.get(index);
      if (previous !== undefined) return previous;
      if (visiting.has(index))
        throw new HierarchyPlanError(
          "The proposed parent hierarchy contains a cycle.",
        );
      visiting.add(index);
      const unit = input[index]!;
      const parentName = unit.parent ?? "site";
      let parent: Parent = { id: siteId };
      if (key(parentName) !== "site") {
        const existing = rows.filter(
          (row) => key(row.name) === key(parentName),
        );
        const candidates = input.flatMap((row, i) =>
          key(row.name) === key(parentName) ? [i] : [],
        );
        if (existing.length > 1 || candidates.length > 1)
          throw new HierarchyPlanError(
            `Parent “${parentName}” is ambiguous. Use organisation structure to select the exact parent.`,
          );
        if (candidates.length) {
          const entry = await visit(candidates[0]!);
          if (existing.length && ids[entry] !== existing[0]!.id)
            throw new HierarchyPlanError(
              `Parent “${parentName}” is ambiguous.`,
            );
          parent = { entry };
        } else if (existing.length) {
          if (
            ["site", "plant", "facility", "factory", "location"].includes(
              existing[0]!.unit_type ?? "",
            )
          )
            throw new HierarchyPlanError("A nested site cannot be a parent.");
          parent = { id: existing[0]!.id };
        } else throw new HierarchyPlanError(`Unknown parent “${parentName}”.`);
      }
      const parentId = "id" in parent ? parent.id : ids[parent.entry];
      if (
        parentId &&
        !(await currentMemberHasScopedPermission("hierarchy.manage", parentId))
      )
        throw new HierarchyPlanError(
          "You do not have permission to manage this parent.",
        );
      const siblingKey = JSON.stringify([parentId ?? parent, key(unit.name)]);
      if (siblingKeys.has(siblingKey))
        throw new HierarchyPlanError(
          `Duplicate unit “${unit.name}” under the same parent.`,
        );
      siblingKeys.add(siblingKey);
      const matching = parentId
        ? rows.filter(
            (row) =>
              row.parent_unit_id === parentId &&
              key(row.name) === key(unit.name),
          )
        : [];
      if (matching.length > 1)
        throw new HierarchyPlanError(
          `Unit “${unit.name}” is ambiguous under its parent.`,
        );
      const match = matching[0];
      if (match && match.unit_type !== unit.unit_type)
        throw new HierarchyPlanError(
          `“${unit.name}” already exists under this parent with a different unit type.`,
        );
      const old = approvedPlan?.entries[entries.length];
      let code: string;
      let reusedId: string | null;
      if (approvedPlan) {
        if (
          !old ||
          old.index !== index ||
          old.name !== unit.name ||
          old.unit_type !== unit.unit_type ||
          JSON.stringify(old.parent) !== JSON.stringify(parent)
        )
          throw new HierarchyPlanError(changed);
        if (
          old.reusedId
            ? match?.id !== old.reusedId || match.code !== old.code
            : match && match.code !== old.code
        )
          throw new HierarchyPlanError(changed);
        code = old.code;
        reusedId = old.reusedId;
      } else {
        reusedId = match?.id ?? null;
        code =
          match?.code ??
          (suggestOrganisationUnitCode(unit.name, taken) ||
            suggestOrganisationUnitCode("unit", taken));
        if (!code)
          throw new HierarchyPlanError("No unit code could be allocated.");
        if (!match) taken.push(code);
      }
      const position = entries.length;
      entries.push({
        index,
        name: unit.name,
        unit_type: unit.unit_type,
        parent,
        code,
        reusedId,
      });
      ids.push(match?.id ?? null);
      depths.push(
        "entry" in parent
          ? (depths[parent.entry] ?? 0) + 1
          : parent.id === siteId
            ? 0
            : 1,
      );
      resolved.set(index, position);
      visiting.delete(index);
      return position;
    }
    for (let i = 0; i < input.length; i++) await visit(i);
    if (!approvedPlan && entries.every((entry) => entry.reusedId))
      return fail("These units already exist at this site.");
    if (approvedPlan && approvedPlan.entries.length !== entries.length)
      return fail(changed);
    const siteName =
      site.sites.find((row) => row.id === siteId)?.name ?? "the selected site";
    const preview = {
      title: `Review site structure for ${siteName}`,
      target: "Organisation structure",
      changes: [
        { label: "Site", value: siteName },
        ...entries.map((entry, i) => ({
          label:
            "id" in entry.parent
              ? entry.parent.id === siteId
                ? "Site"
                : (rows.find(
                    (row) =>
                      row.id ===
                      ("id" in entry.parent ? entry.parent.id : null),
                  )?.name ?? "Parent")
              : entries[entry.parent.entry]!.name,
          value: `${" ".repeat(depths[i] ?? 0)}${entry.name} (${formatUnitTypeLabel(entry.unit_type)})${entry.reusedId ? " (already exists)" : ""}`,
        })),
      ],
    };
    return { ok: true, unitPlan: { entries }, ids, preview };
  } catch (error) {
    return fail(
      error instanceof HierarchyPlanError
        ? error.message
        : "The site structure could not be checked.",
    );
  }
}

export async function applyUnitHierarchy({
  supabase,
  site,
  organisationId,
  proposal,
  approvedPlan,
  completedIds,
  rememberIds,
}: {
  supabase: Client;
  site: ActiveSiteContext;
  organisationId: string;
  proposal: Proposal;
  approvedPlan: UnitHierarchyPlan;
  completedIds: string[];
  rememberIds: (ids: string[]) => void;
}): Promise<
  | Failure
  | {
      ok: true;
      outcome: { completedIds: string[]; failed?: string; message?: string };
      names: string[];
      reused: string[];
      created: string[];
    }
> {
  const check = await prepareUnitHierarchy({
    supabase,
    site,
    organisationId,
    proposal,
    approvedPlan,
  });
  if (!check.ok) return check;
  if (completedIds.some((id, i) => check.ids[i] !== id))
    return { ok: false, message: changed };
  const ids: string[] = [];
  const entries = check.unitPlan.entries;
  const names = entries.map((row) => row.name);
  const reused = entries.filter((row) => row.reusedId).map((row) => row.name);
  const created = entries.filter((row) => !row.reusedId).map((row) => row.name);
  const outcome = (failed?: string, message?: string) => ({
    ok: true as const,
    outcome: { completedIds: ids, ...(failed ? { failed, message } : {}) },
    names,
    reused,
    created,
  });
  for (const [i, entry] of entries.entries()) {
    const existing = check.ids[i];
    if (existing) {
      ids.push(existing);
      rememberIds([...ids]);
      continue;
    }
    const parent =
      "id" in entry.parent ? entry.parent.id : ids[entry.parent.entry];
    if (!parent) return { ok: false, message: changed };
    try {
      const { data, error } = await supabase.rpc("create_organisation_unit", {
        target_organisation_id: organisationId,
        target_parent_unit_id: parent,
        unit_code: entry.code,
        unit_name: entry.name,
        unit_type: entry.unit_type,
      });
      if (error || !uuid.safeParse(data).success || !data)
        return outcome(
          entry.name,
          "The unit could not be confirmed. Retry to verify saved units before continuing.",
        );
      ids.push(data);
      rememberIds([...ids]);
    } catch {
      return outcome(
        entry.name,
        "The outcome could not be confirmed. Retry to verify saved units before continuing.",
      );
    }
  }
  return outcome();
}
