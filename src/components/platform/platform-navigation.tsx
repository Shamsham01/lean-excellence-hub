"use client";

import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";
import {
  groupPlatformNavigation,
  type PlatformNavItem,
} from "@/modules/platform-shell/navigation";

import { PlatformNavGroupCollapsible } from "./platform-nav-group-collapsible";

type PlatformNavigationProps = {
  items: PlatformNavItem[];
  onNavigate?: () => void;
  collapsed?: boolean;
};

export function PlatformNavigation({
  items,
  onNavigate,
  collapsed = false,
}: PlatformNavigationProps) {
  const pathname = usePathname();
  const groups = groupPlatformNavigation(items);

  return (
    <div className={cn("flex flex-col gap-2 px-2 py-2", collapsed && "px-1")}>
      {groups.map((group) => (
        <PlatformNavGroupCollapsible
          key={group.section}
          section={group.section}
          label={group.label}
          items={group.items}
          activePathname={pathname}
          railCollapsed={collapsed}
          {...(onNavigate ? { onNavigate } : {})}
        />
      ))}
    </div>
  );
}
