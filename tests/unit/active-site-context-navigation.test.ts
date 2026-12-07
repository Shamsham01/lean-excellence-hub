/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const setActiveSiteContext = vi.fn();
const hardNavigate = vi.fn();

vi.mock("@/app/(platform)/site-context/actions", () => ({
  setActiveSiteContext: (value: string) => setActiveSiteContext(value),
}));

vi.mock("@/lib/navigation/navigate", () => ({
  hardNavigate: (href: string, replace?: boolean) =>
    hardNavigate(href, replace),
}));

import { applyActiveSiteContext } from "@/lib/navigation/apply-active-site-context";
import { reloadCurrentLocation } from "@/lib/navigation/reload-current-location";

function stubWindowLocation(pathname: string, search = "", hash = "") {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { pathname, search, hash },
  });
}

describe("active site context navigation", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reloads the current URL with replace after a successful site change", async () => {
    stubWindowLocation("/platform/actions", "?tab=open");
    setActiveSiteContext.mockResolvedValueOnce({ ok: true as const });

    await expect(applyActiveSiteContext("site-bodmin")).resolves.toEqual({
      ok: true,
    });

    expect(setActiveSiteContext).toHaveBeenCalledWith("site-bodmin");
    expect(hardNavigate).toHaveBeenCalledWith(
      "/platform/actions?tab=open",
      true,
    );
  });

  it("does not reload when the server action rejects the selection", async () => {
    setActiveSiteContext.mockResolvedValueOnce({
      error: "That site is not available.",
    });

    await expect(applyActiveSiteContext("not-a-site")).resolves.toEqual({
      ok: false,
      error: "That site is not available.",
    });

    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it("includes search and hash in reloadCurrentLocation", () => {
    stubWindowLocation("/platform/schedule", "?occurrencePage=2", "#panel");

    reloadCurrentLocation(false);

    expect(hardNavigate).toHaveBeenCalledWith(
      "/platform/schedule?occurrencePage=2#panel",
      false,
    );
  });
});
