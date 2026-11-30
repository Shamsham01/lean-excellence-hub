"use client";

import type { ReactNode } from "react";
import { LogOut, UserRound } from "lucide-react";
import { usePathname } from "next/navigation";

import { PlatformMemberAvatar } from "@/components/platform/platform-member-avatar";
import { PlatformSidebarTooltip } from "@/components/platform/platform-sidebar-tooltip";
import { PlatformSignOutButton } from "@/components/platform/platform-sign-out-button";
import { PlatformNavIconComponent } from "@/components/platform/platform-nav-icons";
import { AppLink } from "@/components/ui/app-link";
import type { PlatformShellMember } from "@/modules/platform-shell/member-context";
import {
  isNavItemActive,
  settingsNavigationItem,
} from "@/modules/platform-shell/navigation";
import { cn } from "@/lib/utils";

const PROFILE_HREF = "/platform/settings/profile";

type PlatformSidebarFooterProps = {
  member: PlatformShellMember;
  showSettings: boolean;
  onNavigate?: () => void;
  collapsed?: boolean;
};

function CompactNavLink({
  href,
  testId,
  active,
  onNavigate,
  children,
  ariaLabel,
}: {
  href: string;
  testId: string;
  active: boolean;
  onNavigate?: () => void;
  children: ReactNode;
  ariaLabel?: string;
}) {
  return (
    <AppLink
      href={href}
      data-testid={testId}
      {...(onNavigate ? { onClick: onNavigate } : {})}
      {...(ariaLabel ? { "aria-label": ariaLabel } : {})}
      className={cn(
        "flex min-h-11 items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none",
        active
          ? "bg-sidebar-accent font-semibold text-sidebar-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
      aria-current={active ? "page" : undefined}
    >
      {children}
    </AppLink>
  );
}

export function PlatformSidebarFooter({
  member,
  showSettings,
  onNavigate,
  collapsed = false,
}: PlatformSidebarFooterProps) {
  const pathname = usePathname();
  const settingsActive = isNavItemActive(pathname, settingsNavigationItem);
  const profileActive = pathname.startsWith(PROFILE_HREF);

  if (collapsed) {
    return (
      <div
        className="mt-auto flex flex-col items-center gap-1 border-t border-sidebar-border/80 px-1 py-3"
        data-testid="platform-sidebar-account"
      >
        <PlatformSidebarTooltip label={member.displayName} enabled>
          <AppLink
            href={PROFILE_HREF}
            className="flex size-11 items-center justify-center rounded-md hover:bg-sidebar-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none"
            {...(onNavigate ? { onClick: onNavigate } : {})}
            data-testid="platform-sidebar-profile-link"
            aria-label={member.displayName}
            aria-current={profileActive ? "page" : undefined}
          >
            <span data-testid="platform-sidebar-avatar">
              <PlatformMemberAvatar
                displayName={member.displayName}
                avatarUrl={member.avatarUrl}
                size="sm"
              />
            </span>
          </AppLink>
        </PlatformSidebarTooltip>
        {showSettings ? (
          <PlatformSidebarTooltip label={settingsNavigationItem.label} enabled>
            <CompactNavLink
              href={settingsNavigationItem.href}
              testId="platform-nav-settings"
              active={settingsActive}
              ariaLabel={settingsNavigationItem.label}
              {...(onNavigate ? { onNavigate } : {})}
            >
              <PlatformNavIconComponent
                icon={settingsNavigationItem.icon}
                className="size-4 shrink-0"
              />
              <span className="sr-only">{settingsNavigationItem.label}</span>
            </CompactNavLink>
          </PlatformSidebarTooltip>
        ) : null}
        <div className="w-full border-t border-sidebar-border/80 pt-1">
          <PlatformSidebarTooltip label="Sign out" enabled>
            <span className="inline-flex w-full">
              <PlatformSignOutButton
                showIcon={false}
                className="flex min-h-11 w-full items-center justify-center rounded-md px-2 py-1.5 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none"
              >
                <>
                  <LogOut className="size-4 shrink-0" aria-hidden />
                  <span className="sr-only">Sign out</span>
                </>
              </PlatformSignOutButton>
            </span>
          </PlatformSidebarTooltip>
        </div>
      </div>
    );
  }

  return (
    <div
      className="mt-auto flex flex-col gap-2 border-t border-sidebar-border/80 px-2 py-3"
      data-testid="platform-sidebar-account"
    >
      <AppLink
        href={PROFILE_HREF}
        className="flex min-w-0 items-center gap-2.5 rounded-md px-1 py-1 hover:bg-sidebar-accent/60"
        {...(onNavigate ? { onClick: onNavigate } : {})}
        data-testid="platform-sidebar-profile-link"
      >
        <span data-testid="platform-sidebar-avatar">
          <PlatformMemberAvatar
            displayName={member.displayName}
            avatarUrl={member.avatarUrl}
            size="sm"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className="block truncate text-sm font-medium text-sidebar-foreground"
            data-testid="platform-sidebar-display-name"
            title={member.displayName}
          >
            {member.displayName}
          </span>
          {member.roleLabel ? (
            <span className="block truncate text-[11px] text-muted-foreground">
              {member.roleLabel}
            </span>
          ) : null}
        </span>
      </AppLink>
      <div className="flex flex-wrap items-center gap-1 px-1">
        {showSettings ? (
          <CompactNavLink
            href={settingsNavigationItem.href}
            testId="platform-nav-settings"
            active={settingsActive}
            {...(onNavigate ? { onNavigate } : {})}
          >
            <PlatformNavIconComponent
              icon={settingsNavigationItem.icon}
              className="size-3.5 shrink-0"
            />
            Settings
          </CompactNavLink>
        ) : null}
        <CompactNavLink
          href={PROFILE_HREF}
          testId="platform-nav-profile"
          active={profileActive}
          {...(onNavigate ? { onNavigate } : {})}
        >
          <UserRound className="size-3.5 shrink-0" aria-hidden />
          Profile
        </CompactNavLink>
      </div>
      <div className="border-t border-sidebar-border/80 pt-2">
        <PlatformSignOutButton
          showIcon={false}
          className={cn(
            "flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar focus-visible:outline-none",
          )}
        >
          <>
            <LogOut className="size-3.5 shrink-0" aria-hidden />
            Sign out
          </>
        </PlatformSignOutButton>
      </div>
    </div>
  );
}
