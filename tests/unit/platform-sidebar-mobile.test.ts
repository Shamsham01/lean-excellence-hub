import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function readComponent(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("platform sidebar layout", () => {
  it("uses a single scroll region for nav and account with a fixed header", () => {
    const navigation = readComponent(
      "src/components/platform/platform-navigation.tsx",
    );
    const sidebar = readComponent(
      "src/components/platform/platform-sidebar.tsx",
    );
    const header = readComponent(
      "src/components/platform/platform-sidebar-header.tsx",
    );
    const footer = readComponent(
      "src/components/platform/platform-sidebar-footer.tsx",
    );

    expect(sidebar).toContain('aria-label="Platform"');
    expect(sidebar).toContain('role="navigation"');
    expect(navigation).not.toContain("overflow-y-auto");
    expect(sidebar).toContain("sidebar-scroll");
    expect(sidebar).toContain("overflow-y-auto");
    expect(header).toContain("shrink-0");
    expect(header).toContain("SiteContextSwitcher");
    expect(footer).not.toContain("ThemeToggle");
    expect(footer).toContain("platform-nav-profile");
    expect(sidebar).toContain("h-dvh");
    expect(sidebar).toContain("min-h-0");
    expect(sidebar).toContain("w-[var(--platform-sidebar-width)]");
  });

  it("constrains the mobile drawer to the dynamic viewport with a scrollable nav region", () => {
    const mobile = readComponent(
      "src/components/platform/mobile-platform-navigation.tsx",
    );

    expect(mobile).toContain("h-dvh");
    expect(mobile).toContain("max-h-dvh");
    expect(mobile).toContain("min-h-0");
    expect(mobile).toContain("overflow-hidden");
    expect(mobile).toContain("sticky top-0 z-50");
    expect(mobile).toContain("platform-mobile-command-trigger");
    expect(mobile).toContain("closeGutter");
    expect(mobile).toContain("PlatformSidebarHeader");
    expect(mobile).toContain("siteContext={siteContext}");
    expect(mobile).toContain("PlatformNavigation");
    expect(mobile).toContain("PlatformSidebarFooter");
    expect(mobile).not.toMatch(/flex min-h-0 flex-1 flex-col overflow-hidden/);
  });

  it("uses a single navigation configuration module", () => {
    const navigationModule = readComponent(
      "src/modules/platform-shell/navigation.ts",
    );
    const sidebar = readComponent(
      "src/components/platform/platform-sidebar.tsx",
    );
    const mobile = readComponent(
      "src/components/platform/mobile-platform-navigation.tsx",
    );

    expect(navigationModule).toContain("platformNavigation");
    expect(navigationModule).toContain("groupPlatformNavigation");
    expect(sidebar).not.toContain("platformNavigation:");
    expect(sidebar).not.toContain("MobilePlatformNavigation");
    expect(mobile).toContain("PlatformNavigation");
  });
});
