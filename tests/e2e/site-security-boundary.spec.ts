import { execSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import {
  loginAsCookieWorksPersona,
  loginAsSiteBoundaryPeopleDelegate,
  COOKIEWORKS_ORGANISATION,
} from "./helpers/cookieworks-auth";
import { openPeopleInviteDialog } from "./helpers/form-dialogs";
import { expandDesktopSidebarIfCollapsed } from "./helpers/platform-sidebar";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";
const EXETER_FACTORY_LABEL = "Exeter Cookie Factory";
const BODMIN_FACTORY_LABEL = "Bodmin Cookie Factory";

let exeterAssessmentId = "";

test.describe("Site security boundary focused E2E", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(120_000);

  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1 and site-boundary QA seed (npm run qa:site-boundary:reset)",
  );

  test.beforeAll(() => {
    const output = execSync("npm run qa:site-boundary:reset", {
      cwd: join(fileURLToPath(new URL(".", import.meta.url)), "../.."),
      env: {
        ...process.env,
        LEANHUB_ALLOW_QA_TENANT: "1",
      },
      stdio: "pipe",
      encoding: "utf8",
    });

    const match = output.match(/"exeterAssessmentId":\s*"([^"]+)"/);
    exeterAssessmentId = match?.[1] ?? "";
    expect(exeterAssessmentId).not.toEqual("");
  });

  test("A. Bodmin baseline operator sees Bodmin maturity context only", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "operator");
    await page.goto("/platform/maturity/assessments");
    await expect(page.getByText(BODMIN_FACTORY_LABEL).first()).toBeVisible();
    await expect(page.getByText(EXETER_FACTORY_LABEL)).toHaveCount(0);
  });

  test("B. Direct Exeter assessment route is denied without leaking details", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "operator");
    await page.goto(`/platform/maturity/assessments/${exeterAssessmentId}`);
    await expect(page.getByText(EXETER_FACTORY_LABEL)).toHaveCount(0);
    await expect(
      page.getByRole("heading", {
        name: /not found|access denied|unavailable/i,
      }),
    ).toBeVisible();
  });

  test("C. Organisation-scoped CI manager can open Exeter assessment", async ({
    page,
  }) => {
    await loginAsCookieWorksPersona(page, "ciManager");
    await page.goto(`/platform/maturity/assessments/${exeterAssessmentId}`);
    await expect(
      page.getByRole("heading", { name: "Assessment" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Exeter Cookie Factory · Complete criterion responses and evidence.",
      ),
    ).toBeVisible();
  });

  test("D. Bodmin scoped people delegate scope picker excludes Exeter targets", async ({
    page,
  }) => {
    // Production Manager is an operational role without invitations.manage or
    // roles.delegate. Scenario D uses a site-boundary-only Bodmin-scoped
    // people delegate, not a permanent CookieWorks foundation persona.
    await loginAsSiteBoundaryPeopleDelegate(page);
    await page.goto("/platform/settings/people");
    await expandDesktopSidebarIfCollapsed(page);
    await expect(page.getByTestId("platform-sidebar-org-name")).toHaveText(
      COOKIEWORKS_ORGANISATION.name,
    );
    await openPeopleInviteDialog(page);
    await expect(page.getByTestId("invite-colleague-form")).toBeVisible({
      timeout: 30_000,
    });

    const roleSelect = page.locator("#invite-role");
    const scopeSelect = page.locator("#invite-scope");
    await roleSelect.selectOption({ index: 1 });

    const scopeLabels = await scopeSelect
      .locator("option")
      .evaluateAll((options) =>
        options
          .map((option) => option.textContent?.trim() ?? "")
          .filter((label) => label.length > 0 && label !== "Select scope"),
      );

    expect(
      scopeLabels.some((label) => label.includes(EXETER_FACTORY_LABEL)),
    ).toBe(false);
    await expect(page.getByText(EXETER_FACTORY_LABEL)).toHaveCount(0);
  });
});
