"use client";

import { PlatformNavigation } from "@/components/platform/platform-navigation";
import { PlatformSidebarFooter } from "@/components/platform/platform-sidebar-footer";
import { PlatformSidebarHeader } from "@/components/platform/platform-sidebar-header";
import { useSidebarCollapse } from "@/components/platform/platform-shell-frame";
import type { EligibleOrganisation } from "@/modules/organisations/context";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { PlatformNavItem } from "@/modules/platform-shell/navigation";
import type { PlatformShellMember } from "@/modules/platform-shell/member-context";
import { cn } from "@/lib/utils";

type PlatformSidebarProps = {
  items: PlatformNavItem[];
  organisationName: string;
  organisations: EligibleOrganisation[];
  siteContext: ActiveSiteContext;
  member: PlatformShellMember;
  showSettings: boolean;
};

function DesktopSidebar({
  items,
  organisationName,
  organisations,
  siteContext,
  member,
  showSettings,
}: PlatformSidebarProps) {
  const { collapsed, toggleCollapsed } = useSidebarCollapse();

  return (
    <aside
      id="platform-desktop-sidebar"
      data-testid="platform-desktop-sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "hidden h-dvh min-h-0 w-[var(--platform-sidebar-width)] shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-out lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:h-dvh lg:max-h-dvh",
      )}
    >
      <PlatformSidebarHeader
        organisationName={organisationName}
        organisations={organisations}
        siteContext={siteContext}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
      />
      <div
        className="sidebar-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain"
        role="navigation"
        aria-label="Platform"
      >
        <PlatformNavigation items={items} collapsed={collapsed} />
        <PlatformSidebarFooter
          member={member}
          showSettings={showSettings}
          collapsed={collapsed}
        />
      </div>
    </aside>
  );
}

export function PlatformSidebar(props: PlatformSidebarProps) {
  return <DesktopSidebar {...props} />;
}
