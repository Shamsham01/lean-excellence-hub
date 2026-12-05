import { expect, test } from "@playwright/test";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import { platformMain } from "./helpers/platform-main";
import { expandDesktopSidebarIfCollapsed } from "./helpers/platform-sidebar";
import { ensureSkillsAuthoringOrganisation } from "./helpers/skills-authoring-org";

test.describe("People directory site scope", () => {
  test.skip(process.env.E2E_WITH_SUPABASE !== "1", "Requires local Supabase");

  test("an empty site hides assignments; All sites restores the full fixture directory", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const supabase = new URL(
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
    );
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(supabase.hostname);

    const emptySite = "Deserts Deluxe LTD";
    const fixture = await ensureSkillsAuthoringOrganisation({
      secondarySiteName: emptySite,
      uniqueOwner: true,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsOnboardingUser(page, fixture, {
      organisationName: fixture.organisationName,
    });
    await page.goto("/platform/people");
    await expandDesktopSidebarIfCollapsed(page);

    const switcher = page.getByTestId("site-context-switcher");
    const main = platformMain(page);
    const scope = main.getByTestId("people-directory-site-scope");
    const total = main.getByTestId("people-directory-total-count");
    const rows = main.getByTestId(/^people-directory-row-/);

    await switcher.selectOption({ label: fixture.siteName });
    await expect(scope).toHaveText(`Showing: ${fixture.siteName}`);
    await expect(total).toHaveText("1 person");
    await expect(rows).toHaveCount(1);

    await switcher.selectOption({ label: emptySite });
    await expect(scope).toHaveText(`Showing: ${emptySite}`);
    await expect(total).toHaveText("0 people");
    await expect(rows).toHaveCount(0);
    await expect(main.getByTestId("people-directory-empty")).toHaveText(
      new RegExp(`No people assigned to ${emptySite}\\.`),
    );

    const filter = main.getByTestId("people-directory-unit-filter");
    await expect(filter).toBeVisible();
    await filter.selectOption({ label: `skills-site — ${fixture.siteName}` });
    await main.getByTestId("people-directory-apply-filters").click();
    await expect(page).toHaveURL(/unit=/);
    await expect(total).toHaveText("0 people");

    await main.getByTestId("people-directory-show-all-sites").click();
    await expect(switcher).toHaveValue("all");
    await expect(scope).toHaveText("Showing: All sites");
    await expect(total).toHaveText("1 person");
    await expect(rows).toHaveCount(1);
  });
});
