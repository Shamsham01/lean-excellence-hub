export type PlatformNavSection = "main" | "improvement" | "people" | "platform";

import type { PlanModuleCode } from "@/modules/billing/module-entitlements";

export type PlatformNavIcon =
  | "home"
  | "maturity"
  | "five-s"
  | "gemba"
  | "actions"
  | "projects"
  | "benefits"
  | "problem-solving"
  | "suggestions"
  | "people"
  | "training"
  | "skills"
  | "recognition"
  | "schedule"
  | "templates"
  | "setup"
  | "lean-ai"
  | "settings";

export type PlatformNavItem = {
  href: string;
  label: string;
  permission: string;
  viewPermission?: string;
  alternatePermissions?: readonly string[];
  /** When set, plan entitlement AND RBAC must pass. */
  planModule?: PlanModuleCode;
  icon: PlatformNavIcon;
  organisationScopeOnly?: boolean;
  universalAccess?: boolean;
  section?: PlatformNavSection;
  routeMatcher?: (pathname: string) => boolean;
};

export const platformNavSectionOrder: PlatformNavSection[] = [
  "main",
  "improvement",
  "people",
  "platform",
];

export const platformNavSectionLabels: Record<
  PlatformNavSection,
  string | null
> = {
  main: null,
  improvement: "Improvement",
  people: "People & capability",
  platform: "Operations",
};

export const platformNavigation: PlatformNavItem[] = [
  {
    href: "/platform",
    label: "Home",
    permission: "maturity.read",
    viewPermission: "workplace.view",
    icon: "home",
    section: "main",
  },
  {
    href: "/platform/maturity",
    label: "Maturity",
    permission: "maturity.read",
    viewPermission: "workplace.view",
    icon: "maturity",
    section: "improvement",
    planModule: "maturity",
  },
  {
    href: "/platform/5s",
    label: "5S",
    permission: "five_s.read",
    viewPermission: "workplace.view",
    icon: "five-s",
    section: "improvement",
    planModule: "five_s",
  },
  {
    href: "/platform/gemba",
    label: "Gemba",
    permission: "gemba.read",
    viewPermission: "workplace.view",
    icon: "gemba",
    section: "improvement",
    planModule: "gemba",
  },
  {
    href: "/platform/actions",
    label: "Actions",
    permission: "actions.read",
    viewPermission: "workplace.view",
    icon: "actions",
    section: "improvement",
    planModule: "actions",
  },
  {
    href: "/platform/projects",
    label: "Projects",
    permission: "projects.read",
    viewPermission: "workplace.view",
    icon: "projects",
    section: "improvement",
    planModule: "projects",
  },
  {
    href: "/platform/benefits",
    label: "Benefits",
    permission: "benefits.read",
    viewPermission: "workplace.view",
    icon: "benefits",
    section: "improvement",
    planModule: "benefits",
  },
  {
    href: "/platform/problem-solving",
    label: "Problem solving",
    permission: "problem_solving.view",
    viewPermission: "workplace.view",
    icon: "problem-solving",
    section: "improvement",
    planModule: "problem_solving",
  },
  {
    href: "/platform/suggestions",
    label: "Suggestions",
    permission: "suggestions.read",
    viewPermission: "workplace.view",
    alternatePermissions: ["suggestions.submit"],
    icon: "suggestions",
    section: "improvement",
    planModule: "suggestions",
  },
  {
    href: "/platform/people",
    label: "People",
    permission: "people.capability.read",
    icon: "people",
    section: "people",
  },
  {
    href: "/platform/training",
    label: "Training",
    permission: "training.read",
    viewPermission: "workplace.view",
    icon: "training",
    section: "people",
    planModule: "training",
  },
  {
    href: "/platform/skills",
    label: "Skills",
    permission: "skills.read",
    viewPermission: "workplace.view",
    icon: "skills",
    section: "people",
    planModule: "skills",
  },
  {
    href: "/platform/recognition",
    label: "Recognition",
    permission: "recognition.read",
    viewPermission: "workplace.view",
    icon: "recognition",
    section: "people",
    planModule: "recognition",
  },
  {
    href: "/platform/schedule",
    label: "Schedule",
    permission: "schedules.read",
    icon: "schedule",
    section: "platform",
    planModule: "schedule",
  },
  {
    href: "/platform/templates",
    label: "Templates",
    permission: "templates.read",
    icon: "templates",
    section: "platform",
    planModule: "templates",
  },
  {
    href: "/platform/leanai",
    label: "LeanAI",
    permission: "ai.use",
    icon: "lean-ai",
    section: "main",
  },
  {
    href: "/platform/settings/ai",
    label: "LeanAI settings",
    permission: "ai.manage_settings",
    organisationScopeOnly: true,
    icon: "settings",
    section: "platform",
  },
];

export const setupNavigationItem: PlatformNavItem = {
  href: "/platform/setup",
  label: "Setup",
  permission: "hierarchy.manage",
  icon: "setup",
  section: "main",
};

export const settingsNavigationItem: PlatformNavItem = {
  href: "/platform/settings",
  label: "Settings",
  permission: "people.capability.read",
  universalAccess: true,
  icon: "settings",
  section: "platform",
  routeMatcher: isSettingsNavActive,
};

export function isNavActive(pathname: string, href: string) {
  if (href === "/platform") {
    return pathname === "/platform";
  }

  return pathname === href || pathname.startsWith(`${href}/`);
}

export function isSettingsNavActive(pathname: string) {
  if (!pathname.startsWith("/platform/settings")) {
    return false;
  }

  return !pathname.startsWith("/platform/settings/ai");
}

export function isNavItemActive(pathname: string, item: PlatformNavItem) {
  if (item.routeMatcher) {
    return item.routeMatcher(pathname);
  }

  return isNavActive(pathname, item.href);
}

export function groupPlatformNavigation(items: PlatformNavItem[]) {
  return platformNavSectionOrder
    .map((section) => ({
      section,
      label: platformNavSectionLabels[section],
      items: items.filter((item) => item.section === section),
    }))
    .filter((group) => group.items.length > 0);
}

export function platformNavItemIsGranted(
  item: PlatformNavItem,
  hasPermission: (permissionKey: string) => boolean,
) {
  return (
    hasPermission(item.permission) ||
    (item.viewPermission ? hasPermission(item.viewPermission) : false) ||
    (item.alternatePermissions ?? []).some((permissionKey) =>
      hasPermission(permissionKey),
    )
  );
}

export function filterPlatformNavigation(
  grantedPermissions:
    ReadonlySet<string> | ((permissionKey: string) => boolean),
) {
  const hasPermission =
    typeof grantedPermissions === "function"
      ? grantedPermissions
      : (permissionKey: string) => grantedPermissions.has(permissionKey);

  return platformNavigation.filter((item) =>
    platformNavItemIsGranted(item, hasPermission),
  );
}
