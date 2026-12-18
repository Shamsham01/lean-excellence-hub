import { resolveLeanAiConversationPermission } from "@/modules/leanai-context/assistant/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
import { platformHomeFallbackPermissions } from "@/modules/platform-shell/home-fallback";
import {
  platformNavigation,
  setupNavigationItem,
  type PlatformNavItem,
} from "@/modules/platform-shell/navigation";
import {
  currentMemberHasGrantPermission,
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
  prefetchPlatformShellPermissionProbes,
} from "@/modules/platform-shell/permissions";
import { shouldShowSetupInNavigation } from "@/modules/organisation-setup/nav-setup-visibility";
import { setupNavigationPermissions } from "@/modules/platform-shell/shell-permission-keys";

const setupPermissions = setupNavigationPermissions;

export async function canAccessSetupNavigation() {
  const results = await Promise.all(
    setupPermissions.map((permission) =>
      currentMemberHasPermission(permission),
    ),
  );
  return results.some(Boolean);
}

export async function buildVisibleNavigation(context?: {
  organisationId: string;
  membershipId: string;
}) {
  await prefetchPlatformShellPermissionProbes();
  const entitlements = await loadCurrentOrganisationEntitlements();

  const access = await Promise.all(
    platformNavigation.map(async (item) => {
      if (item.href === "/platform/leanai") {
        const canUseAi = await currentMemberHasPermission(item.permission);
        const hasOwnerGrant =
          !canUseAi && context
            ? await resolveLeanAiConversationPermission(
                await createServerSupabaseClient(),
                context.organisationId,
                context.membershipId,
                false,
              )
            : false;
        return { item, canAccess: canUseAi || hasOwnerGrant };
      }
      if (
        item.planModule &&
        !organisationHasModuleEntitlement(entitlements, item.planModule)
      ) {
        return { item, canAccess: false };
      }
      const alternateAccess = await Promise.all(
        (item.alternatePermissions ?? []).map((permission) =>
          currentMemberHasPermission(permission),
        ),
      );
      const explicitModuleAccess = item.organisationScopeOnly
        ? await currentMemberHasScopedPermission(item.permission)
        : await currentMemberHasGrantPermission(item.permission);
      const canAccess =
        explicitModuleAccess ||
        (item.viewPermission
          ? await currentMemberHasPermission(item.viewPermission)
          : false) ||
        alternateAccess.some(Boolean);
      return { item, canAccess };
    }),
  );

  const visibleNav: PlatformNavItem[] = access
    .filter((entry) => entry.canAccess)
    .map((entry) => entry.item);

  if (
    visibleNav.length === 0 ||
    !visibleNav.some((item) => item.href === "/platform")
  ) {
    const fallbackAccess = await Promise.all(
      platformHomeFallbackPermissions.map(async (permission) => ({
        permission,
        granted: await currentMemberHasPermission(permission),
      })),
    );
    const fallback = fallbackAccess.find((entry) => entry.granted);
    if (fallback) {
      visibleNav.unshift({
        href: "/platform",
        label: "Home",
        permission: fallback.permission,
        icon: "home",
        section: "main",
      });
    }
  }

  const navWithSetup = visibleNav.filter(
    (item) => item.href !== "/platform/setup",
  );

  if (await canAccessSetupNavigation()) {
    if (await shouldShowSetupInNavigation()) {
      navWithSetup.unshift(setupNavigationItem);
    }
  }

  return navWithSetup;
}
