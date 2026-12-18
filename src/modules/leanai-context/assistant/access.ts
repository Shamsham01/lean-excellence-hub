import "server-only";

import type { createServerSupabaseClient } from "@/platform/supabase/server";

async function membershipHasOrganisationOwnerGrant(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  organisationId: string,
  membershipId: string,
): Promise<boolean> {
  const { data: grants, error } = await supabase
    .from("access_grants")
    .select(
      "id, role_versions!inner(status, roles!inner(is_owner_role, status))",
    )
    .eq("organisation_id", organisationId)
    .eq("status", "active")
    .eq("scope_type", "organisation")
    .eq("grantee_membership_id", membershipId);

  if (error) {
    return false;
  }

  return (grants ?? []).some((grant) => {
    const roleVersion = grant.role_versions as {
      status: string;
      roles: { is_owner_role: boolean; status: string };
    } | null;
    return (
      roleVersion?.status === "published" &&
      roleVersion.roles?.is_owner_role === true &&
      roleVersion.roles?.status === "active"
    );
  });
}

/**
 * Organisation owners should have LeanAI chat when the org and app allow it,
 * even if the default application role has not yet granted `ai.use`.
 */
export async function resolveLeanAiConversationPermission(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  organisationId: string,
  membershipId: string,
  hasAiUsePermission: boolean,
): Promise<boolean> {
  if (hasAiUsePermission) {
    return true;
  }
  return membershipHasOrganisationOwnerGrant(
    supabase,
    organisationId,
    membershipId,
  );
}
