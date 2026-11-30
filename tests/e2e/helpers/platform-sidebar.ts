import { expect, type Page } from "@playwright/test";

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
