"use client";

import type { ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

import { LEH_BRAND } from "@/components/brand/brand-assets";
import { LehBrand } from "@/components/brand/leh-brand";
import { AppLink } from "@/components/ui/app-link";

import { SiteContextSwitcher } from "@/components/platform/site-context-switcher";
import { cn } from "@/lib/utils";
import type { EligibleOrganisation } from "@/modules/organisations/context";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";

type PlatformSidebarHeaderProps = {
  organisationName: string;
  organisations: EligibleOrganisation[];
  siteContext: ActiveSiteContext;
  closeGutter?: boolean;
  notificationsSlot?: ReactNode;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
};

export function PlatformSidebarHeader({
  organisationName,
  organisations,
  siteContext,
  closeGutter = false,
  notificationsSlot,
  collapsed = false,
  onToggleCollapsed,
}: PlatformSidebarHeaderProps) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 border-b border-sidebar-border px-3 pt-3 pb-4",
        closeGutter && "pr-12",
        collapsed && "items-center gap-3 px-2 pb-3",
      )}
    >
      <div
        className={cn(
          "flex items-start justify-between gap-2",
          collapsed && "flex-col items-center",
        )}
      >
        <AppLink
          href="/platform"
          aria-label={LEH_BRAND.name}
          className={cn(
            "leh-brand-link block w-full max-w-full min-w-0 py-1 pl-1",
            collapsed && "flex w-auto justify-center p-0",
          )}
        >
          <LehBrand
            decorative
            variant={collapsed ? "icon" : "full"}
            strapline={false}
            priority
            className="leh-brand--platform-sidebar"
          />
        </AppLink>
        {notificationsSlot}
        {onToggleCollapsed ? (
          <button
            type="button"
            data-testid="platform-sidebar-collapse-toggle"
            className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none"
            aria-expanded={!collapsed}
            aria-controls="platform-desktop-sidebar"
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            onClick={onToggleCollapsed}
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4" aria-hidden />
            ) : (
              <PanelLeftClose className="size-4" aria-hidden />
            )}
          </button>
        ) : null}
      </div>
      {collapsed ? null : (
        <>
          <div className="min-w-0">
            <p
              className="truncate text-sm font-semibold text-sidebar-foreground"
              data-testid="platform-sidebar-org-name"
            >
              {organisationName}
            </p>
            {organisations.length > 1 ? (
              <AppLink
                href="/select-organisation"
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Switch organisation
              </AppLink>
            ) : null}
          </div>
          <SiteContextSwitcher context={siteContext} />
        </>
      )}
    </div>
  );
}
