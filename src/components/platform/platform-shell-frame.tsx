"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { TooltipProvider } from "@/components/ui/tooltip";
import {
  sidebarWidthPx,
  writeSidebarCollapsedCookie,
} from "@/modules/platform-shell/sidebar-collapse";

type SidebarCollapseContextValue = {
  collapsed: boolean;
  toggleCollapsed: () => void;
};

const SidebarCollapseContext =
  createContext<SidebarCollapseContextValue | null>(null);

export function useSidebarCollapse() {
  const value = useContext(SidebarCollapseContext);
  if (!value) {
    throw new Error(
      "useSidebarCollapse must be used within PlatformShellFrame",
    );
  }
  return value;
}

type PlatformShellFrameProps = {
  initialCollapsed: boolean;
  children: ReactNode;
};

export function PlatformShellFrame({
  initialCollapsed,
  children,
}: PlatformShellFrameProps) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsedCookie(next);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ collapsed, toggleCollapsed }),
    [collapsed, toggleCollapsed],
  );

  return (
    <SidebarCollapseContext.Provider value={value}>
      <TooltipProvider delayDuration={200}>
        <div
          data-testid="platform-shell"
          data-sidebar-collapsed={collapsed ? "true" : "false"}
          className="flex h-dvh max-h-dvh min-w-0 flex-col overflow-hidden bg-background lg:flex-row"
          style={
            {
              "--platform-sidebar-width": `${sidebarWidthPx(collapsed)}px`,
            } as CSSProperties
          }
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarCollapseContext.Provider>
  );
}
