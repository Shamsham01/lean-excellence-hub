import { expect, type Locator, type Page } from "@playwright/test";

import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

export async function expandDesktopSidebarIfCollapsed(page: Page) {
  const sidebar = page.getByTestId("platform-desktop-sidebar");
  if (!(await sidebar.isVisible())) {
    return;
  }

  const toggle = sidebar.getByTestId("platform-sidebar-collapse-toggle");
  if (!(await toggle.isVisible())) {
    return;
  }

  if ((await toggle.getAttribute("aria-expanded")) === "false") {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  }
}

export async function desktopSiteContextSwitcher(page: Page) {
  await expandDesktopSidebarIfCollapsed(page);
  return page.getByTestId("site-context-switcher");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function resolveSiteSwitcherValue(
  switcher: Locator,
  label: string,
): Promise<string> {
  const value = await switcher
    .locator("option", { hasText: new RegExp(`^${escapeRegExp(label)}$`) })
    .getAttribute("value");
  expect(value).toBeTruthy();
  return value!;
}

/**
 * Active-site changes reload the current document. Always await that reload
 * before calling page.goto or another site switch, or Playwright aborts navigation.
 */
export async function waitForPlatformDocumentReload(
  page: Page,
  action: () => Promise<unknown>,
): Promise<void> {
  const nextLoad = page.waitForEvent("load");
  await action();
  await nextLoad;
  await expandDesktopSidebarIfCollapsed(page);
}

export async function selectPlatformActiveSite(
  page: Page,
  label: string,
): Promise<void> {
  const switcher = await desktopSiteContextSwitcher(page);
  await expect(switcher).toBeVisible();
  const value = await resolveSiteSwitcherValue(switcher, label);

  await waitForPlatformDocumentReload(page, () => switcher.selectOption(value));

  const switcherAfter = page.getByTestId("site-context-switcher");
  await expect(switcherAfter).toHaveValue(value, { timeout: 15_000 });
}

export async function clickPortfolioShowAllSites(
  page: Page,
  testId: string,
): Promise<void> {
  const button = page.getByTestId(testId);
  await expect(button).toBeVisible();
  await waitForPlatformDocumentReload(page, () => button.click());
  await expect(page.getByTestId("site-context-switcher")).toHaveValue(
    ALL_SITES_COOKIE_VALUE,
    { timeout: 15_000 },
  );
}

export async function clickShowAllSitesControl(
  page: Page,
  control: Locator,
): Promise<void> {
  await expect(control).toBeVisible();
  await waitForPlatformDocumentReload(page, () => control.click());
  await expect(page.getByTestId("site-context-switcher")).toHaveValue(
    ALL_SITES_COOKIE_VALUE,
    { timeout: 15_000 },
  );
}
