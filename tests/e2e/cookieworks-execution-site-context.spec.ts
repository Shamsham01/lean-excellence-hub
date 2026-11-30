import { execSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { ALL_SITES_COOKIE_VALUE } from "@/modules/organisation/site-context";

import { loginAsCookieWorksPersona } from "./helpers/cookieworks-auth";
import { expandDesktopSidebarIfCollapsed } from "./helpers/platform-sidebar";
import {
  ensureExecutionStartDialogOpen,
  executionOpenTestId,
  expectExecutionHeaderLayout,
  optionLabels,
} from "./helpers/execution-unit-select";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";
const BODMIN_FACTORY_LABEL = "Bodmin Cookie Factory";
const EXETER_FACTORY_LABEL = "Exeter Cookie Factory";
const FIVE_S_STANDARD = "QA CookieWorks 5S Standard";
const BODMIN_FIVE_S_STANDARD = "QA Bodmin 5S Standard";
const GEMBA_DEFINITION = "QA CookieWorks Gemba";
const BODMIN_GEMBA_DEFINITION = "QA Bodmin Gemba";

test.describe("CookieWorks 5S/Gemba execution site context", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(120_000);

  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1 and CookieWorks site-boundary seed (npm run qa:site-boundary:reset)",
  );

  test.beforeAll(() => {
    execSync("npm run qa:site-boundary:reset", {
      cwd: join(fileURLToPath(new URL(".", import.meta.url)), "../.."),
      env: {
        ...process.env,
        LEANHUB_ALLOW_QA_TENANT: "1",
      },
      stdio: "pipe",
    });
  });

  async function selectActiveSite(page: Page, label: string) {
    await expandDesktopSidebarIfCollapsed(page);
    const switcher = page.getByTestId("site-context-switcher");
    await expect(switcher).toBeVisible();
    const value = await switcher
      .locator("option", { hasText: new RegExp(`^${label}$`) })
      .getAttribute("value");
    expect(value).toBeTruthy();
    await switcher.selectOption(value!);
    await expect(switcher).toHaveValue(value!, { timeout: 15_000 });
  }

  async function openFiveSStandard(
    page: Page,
    standardName: string = FIVE_S_STANDARD,
  ) {
    await page.goto("/platform/5s/standards");
    await page.getByRole("link", { name: standardName }).click();
    await expect(
      page.getByRole("heading", { name: standardName }),
    ).toBeVisible();
  }

  async function openGembaDefinition(
    page: Page,
    definitionName: string = GEMBA_DEFINITION,
  ) {
    await page.goto("/platform/gemba/definitions");
    await page.getByRole("link", { name: definitionName }).click();
    await expect(
      page.getByRole("heading", { name: definitionName }),
    ).toBeVisible();
  }

  async function expectFiveSPackingOnlyTarget(page: Page) {
    await ensureExecutionStartDialogOpen(page, "five-s-start-audit-form");
    const form = page.getByTestId("five-s-start-audit-form");
    await expect(form.getByTestId("site-context-required")).toHaveCount(0);
    await expect(form.getByTestId("applicable-units-empty")).toHaveCount(0);
    await expect(page.getByTestId("five-s-unit-select-locked")).toContainText(
      "Packing",
    );
    await expect(page.getByTestId("five-s-unit-select")).toHaveCount(0);
    await expect(form.getByRole("option")).toHaveCount(0);
  }

  async function expectGembaPackingOnlyTarget(page: Page) {
    await ensureExecutionStartDialogOpen(page, "gemba-start-walk-form");
    const form = page.getByTestId("gemba-start-walk-form");
    await expect(form.getByTestId("site-context-required")).toHaveCount(0);
    await expect(form.getByTestId("applicable-units-empty")).toHaveCount(0);
    await expect(page.getByTestId("gemba-unit-select-locked")).toContainText(
      "Packing",
    );
    await expect(page.getByTestId("gemba-unit-select")).toHaveCount(0);
    await expect(form.getByRole("option")).toHaveCount(0);
  }

  test("admin Exeter active site keeps 5S execution units in Exeter", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    await selectActiveSite(page, EXETER_FACTORY_LABEL);
    await openFiveSStandard(page);

    await expect(page.getByTestId("five-s-applicable-areas")).toContainText(
      "Packing",
    );
    await expectFiveSPackingOnlyTarget(page);
    await expectExecutionHeaderLayout(page, {
      managementTestId: "five-s-management-actions",
      executionTestId: "five-s-execution-actions",
      unitSelectTestId: "five-s-unit-select",
      submitTestId: "five-s-start-audit",
    });
  });

  test("admin Bodmin active site keeps 5S execution units in Bodmin", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    await selectActiveSite(page, BODMIN_FACTORY_LABEL);
    await openFiveSStandard(page);

    await expectFiveSPackingOnlyTarget(page);
  });

  test("admin All sites requires a concrete site before 5S execution", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    await selectActiveSite(page, "All sites");
    await expect(page.getByTestId("site-context-switcher")).toHaveValue(
      ALL_SITES_COOKIE_VALUE,
    );
    await openFiveSStandard(page);

    await expect(page.getByTestId("site-context-required")).toHaveText(
      "Select an active site in the sidebar before starting an audit.",
    );
    await expect(
      page.getByTestId("five-s-start-audit-form-dialog"),
    ).toBeHidden();
    await expect(page.getByTestId("five-s-unit-select")).toHaveCount(0);
    await expect(
      page.getByTestId(executionOpenTestId("five-s-start-audit")),
    ).toBeDisabled();
  });

  test("admin Gemba Start Walk follows the same Exeter/Bodmin site context", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    await selectActiveSite(page, EXETER_FACTORY_LABEL);
    await openGembaDefinition(page);

    await expect(page.getByTestId("gemba-applicable-areas")).toContainText(
      "Packing",
    );
    await expectGembaPackingOnlyTarget(page);
    await expectExecutionHeaderLayout(page, {
      managementTestId: "gemba-management-actions",
      executionTestId: "gemba-execution-actions",
      unitSelectTestId: "gemba-unit-select",
      submitTestId: "gemba-start-walk",
    });

    await page.getByTestId("create-schedule-link").click();
    await expect(page.getByTestId("schedule-form")).toBeVisible();
    await expect(page.getByTestId("schedule-unit-select")).toContainText(
      "Packing",
    );
    expect(
      await optionLabels(page.getByTestId("schedule-unit-select")),
    ).toEqual(["Packing"]);

    await selectActiveSite(page, BODMIN_FACTORY_LABEL);
    await openGembaDefinition(page);
    await expectGembaPackingOnlyTarget(page);
  });

  test("admin All sites requires a concrete site before Gemba execution", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    await selectActiveSite(page, "All sites");
    await expect(page.getByTestId("site-context-switcher")).toHaveValue(
      ALL_SITES_COOKIE_VALUE,
    );
    await openGembaDefinition(page);

    await expect(page.getByTestId("site-context-required")).toHaveText(
      "Select an active site in the sidebar before starting a walk.",
    );
    await expect(page.getByTestId("gemba-start-walk-form-dialog")).toBeHidden();
    await expect(page.getByTestId("gemba-unit-select")).toHaveCount(0);
    await expect(
      page.getByTestId(executionOpenTestId("gemba-start-walk")),
    ).toBeDisabled();
  });

  test("scoped production manager cannot obtain Exeter units from a forged site cookie", async ({
    page,
    context,
  }) => {
    await loginAsCookieWorksPersona(page, "admin");
    const exeterSiteId = await page
      .getByTestId("site-context-switcher")
      .locator("option", { hasText: new RegExp(`^${EXETER_FACTORY_LABEL}$`) })
      .getAttribute("value");
    expect(exeterSiteId).toBeTruthy();

    await loginAsCookieWorksPersona(page, "productionManager");
    await context.addCookies([
      {
        name: "leanhub-active-site",
        value: exeterSiteId!,
        url: "http://127.0.0.1:3000",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    await openFiveSStandard(page, BODMIN_FIVE_S_STANDARD);

    // Production Manager is scoped to Bodmin Operations, not the plant root,
    // so PR #69 has no site switcher/label to forge. Authority remains RLS.
    await expect(page.getByTestId("site-context-switcher")).toHaveCount(0);
    const siteLabel = page.getByTestId("site-context-label");
    if ((await siteLabel.count()) > 0) {
      await expect(siteLabel).toHaveText(BODMIN_FACTORY_LABEL);
    }

    await expectFiveSPackingOnlyTarget(page);
    await openGembaDefinition(page, BODMIN_GEMBA_DEFINITION);
    await expectGembaPackingOnlyTarget(page);
  });
});
