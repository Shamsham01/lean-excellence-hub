"use client";

import { usePathname } from "next/navigation";

import { AppLink } from "@/components/ui/app-link";

import { PlatformNavIconComponent } from "@/components/platform/platform-nav-icons";
import { PlatformSidebarTooltip } from "@/components/platform/platform-sidebar-tooltip";
import {
  isNavItemActive,
  type PlatformNavItem,
} from "@/modules/platform-shell/navigation";
import { cn } from "@/lib/utils";

type PlatformNavItemLinkProps = {
  item: PlatformNavItem;
  onNavigate?: () => void;
  collapsed?: boolean;
};

export function PlatformNavItemLink({
  item,
  onNavigate,
  collapsed = false,
}: PlatformNavItemLinkProps) {
  const pathname = usePathname();
  const active = isNavItemActive(pathname, item);

  const link = (
    <AppLink
      href={item.href}
      data-testid={`platform-nav-${item.icon}`}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      className={cn(
        "leh-menu-item focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none",
        active
          ? "leh-menu-item-active font-semibold"
          : "leh-menu-item-inactive",
        collapsed && "justify-center gap-0 px-0",
      )}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? item.label : undefined}
    >
      <PlatformNavIconComponent
        icon={item.icon}
        className="size-[18px] shrink-0"
      />
      <span className={cn("min-w-0 flex-1 truncate", collapsed && "sr-only")}>
        {item.label}
      </span>
    </AppLink>
  );

  return (
    <PlatformSidebarTooltip label={item.label} enabled={collapsed}>
      {link}
    </PlatformSidebarTooltip>
  );
}
