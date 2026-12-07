import { hardNavigate } from "@/lib/navigation/navigate";

/**
 * Reload the current platform URL after server-side preference changes (for
 * example the active-site cookie). A document navigation always sends the
 * updated Cookie header; soft router.refresh() can re-fetch RSC payload
 * before the browser applies Set-Cookie from a server action.
 */
export function reloadCurrentLocation(replace = true): void {
  if (typeof window === "undefined") {
    return;
  }

  const href = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  hardNavigate(href, replace);
}
