import "server-only";

import { z } from "zod";

import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  currentMemberHasPermission,
  loadDelegatableAccessOffers,
} from "@/modules/platform-shell/permissions";

const accessOffer = z.object({
  role_version_id: z.string().min(1),
  role_display_name: z.string().min(1),
  role_canonical_name: z.string().min(1),
  scope_options: z.array(
    z.object({
      scope_type: z.string(),
      scope_unit_id: z.string().nullable(),
    }),
  ),
});

export type WorkspaceInvitationGrant = {
  roleVersionId: string;
  scopeType: "unit_subtree";
  scopeUnitId: string;
};
export type WorkspaceInviteAccess = {
  value: string;
  label: string;
  roleLabels: string[];
  grants: WorkspaceInvitationGrant[];
};

export const workspaceAccessKey = (value: string) =>
  value.normalize("NFKC").trim().toLowerCase();

export async function loadWorkspaceInviteAccess(
  site: ActiveSiteContext,
): Promise<WorkspaceInviteAccess[]> {
  const siteId = site.mode === "site" ? site.activeSiteId : null;
  if (!siteId) return [];
  const permission = await Promise.all([
    currentMemberHasPermission("invitations.manage"),
    currentMemberHasPermission("roles.delegate"),
  ]);
  if (!permission.every(Boolean)) return [];
  const { offers } = await loadDelegatableAccessOffers();
  const scoped = offers
    .flatMap((entry) => {
      const parsed = accessOffer.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })
    .filter((offer) =>
      offer.scope_options.some(
        (scope) =>
          scope.scope_type === "unit_subtree" && scope.scope_unit_id === siteId,
      ),
    );
  const grant = (roleVersionId: string): WorkspaceInvitationGrant => ({
    roleVersionId,
    scopeType: "unit_subtree",
    scopeUnitId: siteId,
  });
  const operatorRoleNames = ["workplace-viewer", "suggestions-contributor"];
  const operatorRoles = operatorRoleNames.map((name) =>
    scoped.filter((offer) => offer.role_canonical_name === name),
  );
  const safeRoleLabel = (name: string) => {
    const normal = workspaceAccessKey(name);
    return (
      normal.length > 0 &&
      normal.length <= 120 &&
      !/[<>]|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(normal)
    );
  };
  const roles: WorkspaceInviteAccess[] = scoped
    .flatMap((offer) => {
      const name = offer.role_display_name;
      const key = workspaceAccessKey(name);
      if (
        !safeRoleLabel(name) ||
        key === "operator" ||
        key === "operator access at this site" ||
        scoped.filter(
          (entry) => workspaceAccessKey(entry.role_display_name) === key,
        ).length !== 1
      )
        return [];
      return [
        {
          value: name,
          label: name,
          roleLabels: [name],
          grants: [grant(offer.role_version_id)],
        },
      ];
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return operatorRoles.every(
    (matching) =>
      matching.length === 1 && safeRoleLabel(matching[0]!.role_display_name),
  )
    ? [
        {
          value: "operator",
          label: "Operator access at this site",
          roleLabels: operatorRoles.map(([offer]) => offer!.role_display_name),
          grants: operatorRoles.map(([offer]) => grant(offer!.role_version_id)),
        },
        ...roles,
      ]
    : roles;
}
