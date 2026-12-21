import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  readActiveSiteUnits,
  type StructureUnit,
} from "@/modules/leanai-context/workspace/site-structure";
import { currentMemberHasScopedPermission } from "@/modules/platform-shell/permissions";
import { isSiteUnitType } from "@/modules/organisation/site-semantics";
import { formatUnitTypeLabel } from "@/modules/organisation/unit-types";
import { friendlyRpcError } from "@/modules/organisation/structure-errors";
import type { WorkspaceUnitUpdateProposal } from "@/platform/ai/workspace-interactive";

type Client = SupabaseClient<Database>;
type State = { name: string; unit_type: string | null; parent: string };
type Entry = {
  id: string;
  before: State;
  after: State;
  parentExplicit: boolean;
};
export type UnitUpdatePlan = { siteId: string; entries: Entry[] };
export type UnitUpdateProgress = {
  id: string;
  details: boolean;
  parent: boolean;
}[];
type Context = {
  supabase: Client;
  site: ActiveSiteContext;
  organisationId: string;
};
const href = "/platform/settings/structure";
const changed =
  "This structure plan changed. Request a new proposal before approving.";
const key = (name: string) => name.trim().normalize("NFKC").toLowerCase();
const fail = (message: string) => ({ ok: false as const, message, href });
class PlanError extends Error {}
const requireCheck = (condition: unknown, message: string) => {
  if (!condition) throw new PlanError(message);
};
const sameDetails = (a: State, b: State) =>
  a.name === b.name && a.unit_type === b.unit_type;
const same = (a: State, b: State) => sameDetails(a, b) && a.parent === b.parent;
const state = (row: StructureUnit): State => ({
  name: row.name,
  unit_type: row.unit_type,
  parent: row.parent_unit_id!,
});

async function load({ supabase, site, organisationId }: Context) {
  requireCheck(
    site.mode === "site" && site.activeSiteId,
    "Choose a specific site before updating structure.",
  );
  const siteId = site.activeSiteId!;
  requireCheck(
    (await currentMemberHasScopedPermission("hierarchy.manage", siteId)) &&
      (await currentMemberHasScopedPermission("hierarchy.read", siteId)),
    "You do not have permission to manage and verify structure at this site.",
  );
  return {
    siteId,
    rows: await readActiveSiteUnits(supabase, site, organisationId),
    siteName:
      site.sites.find((s) => s.id === siteId)?.name ?? "the selected site",
  };
}

// Simulate the actual update-then-move order. Check intermediate states too so a
// batch never deliberately attempts a temporary sibling collision or cycle.
function validateSteps(
  rows: StructureUnit[],
  entries: Entry[],
  siteId: string,
) {
  const tree = new Map(rows.map((row) => [row.id, state(row)]));
  for (const entry of entries) {
    const current = tree.get(entry.id)!;
    // An existing descendant is not a valid target even if another entry
    // happens to move that descendant earlier in the approval batch.
    if (entry.before.parent !== entry.after.parent) {
      const original = new Map(rows.map((row) => [row.id, row.parent_unit_id]));
      const visited = new Set([entry.id]);
      let cursor: string | null = entry.after.parent;
      while (cursor && cursor !== siteId) {
        requireCheck(
          !visited.has(cursor),
          "The requested move would create a hierarchy cycle.",
        );
        visited.add(cursor);
        cursor = original.get(cursor) ?? null;
      }
    }
    const checkSibling = (name: string, parent: string) => {
      requireCheck(
        ![...tree].some(
          ([id, s]) =>
            id !== entry.id && s.parent === parent && key(s.name) === key(name),
        ),
        `“${name}” already exists under the requested parent.`,
      );
    };
    if (!sameDetails(current, entry.after))
      checkSibling(entry.after.name, current.parent);
    if (current.parent !== entry.after.parent) {
      checkSibling(entry.after.name, entry.after.parent);
      const visited = new Set([entry.id]);
      let parent = entry.after.parent;
      while (parent !== siteId) {
        requireCheck(
          !visited.has(parent),
          "The requested move would create a hierarchy cycle.",
        );
        visited.add(parent);
        const ancestor = tree.get(parent);
        requireCheck(
          ancestor,
          "The requested parent is no longer in this site.",
        );
        parent = ancestor!.parent;
      }
    }
    tree.set(entry.id, { ...entry.after });
  }
}
async function permitEntries(
  rows: StructureUnit[],
  entries: Entry[],
  siteId: string,
) {
  const ids = new Set(entries.map((e) => e.id));
  requireCheck(
    ids.size === entries.length,
    "The same unit was selected more than once.",
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const e of entries) {
    const row = byId.get(e.id);
    requireCheck(
      row && e.id !== siteId && !isSiteUnitType(row.unit_type),
      "Site units cannot be changed from chat.",
    );
    requireCheck(
      await currentMemberHasScopedPermission("hierarchy.manage", e.id),
      `You do not have permission to manage “${e.before.name}”.`,
    );
    if (e.parentExplicit || e.before.parent !== e.after.parent) {
      const parent = byId.get(e.after.parent);
      requireCheck(
        e.after.parent === siteId ||
          (parent && !isSiteUnitType(parent.unit_type)),
        "The target parent is not an eligible unit at this site.",
      );
      requireCheck(
        await currentMemberHasScopedPermission(
          "hierarchy.manage",
          e.after.parent,
        ),
        "You do not have permission to manage the target parent.",
      );
    }
    requireCheck(
      !isSiteUnitType(e.after.unit_type),
      "Site units cannot be changed from chat.",
    );
    if (!sameDetails(e.before, e.after))
      requireCheck(
        e.after.unit_type,
        "Choose a unit type before renaming this unit.",
      );
  }
}

export async function prepareWorkspaceUnitUpdate(
  context: Context & { proposal: WorkspaceUnitUpdateProposal },
) {
  try {
    const { siteId, rows, siteName } = await load(context);
    const parentName = (id: string) =>
      id === siteId ? "site" : (rows.find((r) => r.id === id)?.name ?? "");
    const entries: Entry[] = [];
    for (const requested of context.proposal.unit.updates) {
      requireCheck(
        key(requested.name) !== key(siteName) && key(requested.name) !== "site",
        "Site units cannot be changed from chat.",
      );
      let matches = rows.filter((r) => key(r.name) === key(requested.name));
      if (requested.current_parent)
        matches = matches.filter(
          (r) =>
            key(parentName(r.parent_unit_id!)) ===
              key(requested.current_parent!) ||
            (r.parent_unit_id === siteId &&
              key(siteName) === key(requested.current_parent!)),
        );
      requireCheck(matches.length, `Unknown unit “${requested.name}”.`);
      requireCheck(
        matches.length === 1,
        `Unit “${requested.name}” is ambiguous. Specify its current parent.`,
      );
      const row = matches[0]!;
      let parent = row.parent_unit_id!;
      if (requested.parent) {
        if (key(requested.parent) === "site") parent = siteId;
        else {
          const parents = rows.filter(
            (r) => key(r.name) === key(requested.parent!),
          );
          requireCheck(parents.length, `Unknown parent “${requested.parent}”.`);
          requireCheck(
            parents.length === 1,
            `Parent “${requested.parent}” is ambiguous.`,
          );
          parent = parents[0]!.id;
        }
      }
      const before = state(row);
      const after = {
        name: requested.new_name ?? before.name,
        unit_type: requested.unit_type ?? before.unit_type,
        parent,
      };
      entries.push({
        id: row.id,
        before,
        after,
        parentExplicit: requested.parent !== null,
      });
    }
    await permitEntries(rows, entries, siteId);
    validateSteps(rows, entries, siteId);
    if (entries.every((e) => same(e.before, e.after)))
      return fail(
        "These units are already up to date. Nothing needs changing.",
      );
    return {
      ok: true as const,
      unitUpdatePlan: { siteId, entries },
      preview: {
        title: `Review site structure changes for ${siteName}`,
        target: "Organisation structure",
        changes: entries.map(({ before, after }) => ({
          label:
            entries.filter((e) => key(e.before.name) === key(before.name))
              .length > 1
              ? `${before.name} (${parentName(before.parent)})`
              : before.name,
          value:
            [
              before.unit_type !== after.unit_type
                ? `${formatUnitTypeLabel(before.unit_type)} → ${formatUnitTypeLabel(after.unit_type)}`
                : "",
              before.name !== after.name ? `Rename to ${after.name}` : "",
              before.parent !== after.parent
                ? `Move from ${parentName(before.parent)} to ${parentName(after.parent)}`
                : "",
            ]
              .filter(Boolean)
              .join("; ") || "Already up to date",
        })),
      },
    };
  } catch (error) {
    return fail(
      error instanceof PlanError
        ? error.message
        : "The site structure could not be checked.",
    );
  }
}

const pending = new Set<string>();

export async function applyWorkspaceUnitUpdate(
  context: Context & {
    plan: UnitUpdatePlan;
    progress: UnitUpdateProgress;
    rememberProgress: (progress: UnitUpdateProgress) => void;
  },
) {
  const lock = JSON.stringify([context.organisationId, context.plan.siteId]);
  if (pending.has(lock))
    return fail(
      "Another structure update is still being saved. Retry shortly.",
    );
  pending.add(lock);
  try {
    const { siteId, rows } = await load(context);
    const { plan } = context;
    requireCheck(
      plan.siteId === siteId &&
        plan.entries.length > 0 &&
        plan.entries.length <= 25,
      changed,
    );
    const current = new Map(rows.map((r) => [r.id, state(r)]));
    for (const entry of plan.entries) {
      const value = current.get(entry.id);
      const progress = context.progress.find((p) => p.id === entry.id);
      requireCheck(
        value &&
          (sameDetails(value, entry.before) ||
            sameDetails(value, entry.after)) &&
          (value.parent === entry.before.parent ||
            value.parent === entry.after.parent) &&
          (!progress?.details || sameDetails(value, entry.after)) &&
          (!progress?.parent || value.parent === entry.after.parent),
        changed,
      );
    }
    await permitEntries(rows, plan.entries, siteId);
    validateSteps(rows, plan.entries, siteId);
    const progress: UnitUpdateProgress = plan.entries.map((e) => ({
      id: e.id,
      details: sameDetails(current.get(e.id)!, e.after),
      parent: current.get(e.id)!.parent === e.after.parent,
    }));
    const already = progress.every((p) => p.details && p.parent);
    const save = () =>
      context.rememberProgress(progress.map((p) => ({ ...p })));
    const failed = (index: number, message: string) => {
      save();
      const done = plan.entries
        .filter(
          (_, i) => i !== index && progress[i]!.details && progress[i]!.parent,
        )
        .map((e) => e.after.name);
      const rest = plan.entries
        .slice(index + 1)
        .filter(
          (_, i) =>
            !progress[index + 1 + i]!.details ||
            !progress[index + 1 + i]!.parent,
        )
        .map((e) => e.before.name);
      return {
        ok: false as const,
        message: `${done.length ? "Updated: " + done.join(", ") + ". " : ""}Could not finish “${plan.entries[index]!.before.name}”. ${progress[index]!.details && !sameDetails(plan.entries[index]!.before, plan.entries[index]!.after) && !progress[index]!.parent ? "Name/type saved; parent move not confirmed. " : ""}${message}${rest.length ? " Not attempted: " + rest.join(", ") + "." : ""}`,
        progress,
      };
    };
    for (const [index, entry] of plan.entries.entries()) {
      const step = progress[index]!;
      try {
        if (!step.details) {
          const { data, error } = await context.supabase.rpc(
            "update_organisation_unit",
            {
              target_organisation_id: context.organisationId,
              target_unit_id: entry.id,
              unit_name: entry.after.name,
              unit_type: entry.after.unit_type!,
            },
          );
          if (error || data !== true)
            return failed(
              index,
              friendlyRpcError(
                error ?? {},
                "Update could not be confirmed. Retry to verify the stored state.",
              ),
            );
          step.details = true;
          save();
        }
        if (!step.parent) {
          const { data, error } = await context.supabase.rpc(
            "move_organisation_unit",
            {
              target_organisation_id: context.organisationId,
              target_unit_id: entry.id,
              target_parent_unit_id: entry.after.parent,
            },
          );
          if (error || data !== true)
            return failed(
              index,
              friendlyRpcError(
                error ?? {},
                "Move could not be confirmed. Retry to verify the stored state.",
              ),
            );
          step.parent = true;
          save();
        }
      } catch {
        return failed(
          index,
          "The outcome could not be confirmed. Retry to verify the stored state.",
        );
      }
    }
    return {
      ok: true as const,
      id: plan.entries[0]!.id,
      label: plan.entries.map((e) => e.after.name).join(", "),
      already,
    };
  } catch (error) {
    return fail(
      error instanceof PlanError
        ? error.message
        : "The site structure could not be checked.",
    );
  } finally {
    pending.delete(lock);
  }
}
