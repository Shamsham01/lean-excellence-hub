export const SIDEBAR_COLLAPSED_COOKIE = "leh-sidebar-collapsed";
export const SIDEBAR_EXPANDED_WIDTH_PX = 290;
export const SIDEBAR_COLLAPSED_WIDTH_PX = 72;
export const SIDEBAR_COLLAPSED_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function parseSidebarCollapsedCookie(
  value: string | undefined | null,
): boolean {
  if (value === "0" || value === "false") {
    return false;
  }

  return true;
}

export function sidebarWidthPx(collapsed: boolean): number {
  return collapsed ? SIDEBAR_COLLAPSED_WIDTH_PX : SIDEBAR_EXPANDED_WIDTH_PX;
}

export function writeSidebarCollapsedCookie(collapsed: boolean) {
  if (typeof document === "undefined") {
    return;
  }

  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${SIDEBAR_COLLAPSED_COOKIE}=${collapsed ? "1" : "0"}; Path=/; Max-Age=${SIDEBAR_COLLAPSED_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
}
