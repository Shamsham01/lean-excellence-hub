import { describe, expect, it } from "vitest";

import {
  parseSidebarCollapsedCookie,
  SIDEBAR_COLLAPSED_COOKIE,
  SIDEBAR_COLLAPSED_WIDTH_PX,
  SIDEBAR_EXPANDED_WIDTH_PX,
  sidebarWidthPx,
} from "@/modules/platform-shell/sidebar-collapse";
import { platformNavigation } from "@/modules/platform-shell/navigation";

describe("sidebar collapse preference", () => {
  it("defaults to collapsed when the cookie is missing", () => {
    expect(parseSidebarCollapsedCookie(undefined)).toBe(true);
    expect(parseSidebarCollapsedCookie(null)).toBe(true);
    expect(parseSidebarCollapsedCookie("")).toBe(true);
  });

  it("treats 1 and true as collapsed, and 0 and false as expanded", () => {
    expect(parseSidebarCollapsedCookie("1")).toBe(true);
    expect(parseSidebarCollapsedCookie("true")).toBe(true);
    expect(parseSidebarCollapsedCookie("0")).toBe(false);
    expect(parseSidebarCollapsedCookie("false")).toBe(false);
  });

  it("uses the icon rail width when collapsed and the full width when expanded", () => {
    expect(SIDEBAR_COLLAPSED_COOKIE).toBe("leh-sidebar-collapsed");
    expect(sidebarWidthPx(true)).toBe(SIDEBAR_COLLAPSED_WIDTH_PX);
    expect(sidebarWidthPx(false)).toBe(SIDEBAR_EXPANDED_WIDTH_PX);
    expect(SIDEBAR_EXPANDED_WIDTH_PX).toBe(290);
    expect(SIDEBAR_COLLAPSED_WIDTH_PX).toBe(72);
  });
});

describe("platform navigation badges", () => {
  it("does not hardcode a New badge on Problem solving", () => {
    const problemSolving = platformNavigation.find(
      (item) => item.href === "/platform/problem-solving",
    );

    expect(problemSolving).toBeDefined();
    expect(problemSolving).not.toHaveProperty("navBadge");
  });
});
