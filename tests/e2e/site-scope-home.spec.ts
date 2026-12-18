import { expect, test } from "@playwright/test";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import { platformMain } from "./helpers/platform-main";
import {
  expandDesktopSidebarIfCollapsed,
  selectPlatformActiveSite,
} from "./helpers/platform-sidebar";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

test.describe("Home active-site scope", () => {
  test.skip(
    process.env.E2E_WITH_SUPABASE !== "1",
    "Requires a local Supabase database",
  );

  test("Bodmin figures stay on the primary site; Deserts Deluxe is empty; All sites aggregates", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const databaseUrl = new URL(
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
    );
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(databaseUrl.hostname);

    const emptySite = "Deserts Deluxe LTD";
    const fixture = await ensureSkillsAuthoringOrganisation({
      secondarySiteName: emptySite,
      uniqueOwner: true,
    });
    const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
    const packing = await owner
      .from("organisation_units")
      .select("id")
      .eq("organisation_id", fixture.organisationId)
      .eq("code", "bodmin-packing")
      .single();
    if (!packing.data || packing.error)
      throw packing.error ?? new Error("Packing fixture missing");

    const overdueDue = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const futureDue = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const actions = [
      { title: "Home scope overdue 1", due: overdueDue },
      { title: "Home scope overdue 2", due: overdueDue },
      { title: "Home scope upcoming", due: futureDue },
    ];
    for (const action of actions) {
      const { error } = await owner.rpc("create_action", {
        target_title: action.title,
        target_unit_id: packing.data.id,
        target_due_at: action.due,
      });
      if (error) throw error;
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await loginAsOnboardingUser(page, fixture, {
      organisationName: fixture.organisationName,
    });
    await page.goto("/platform");
    await expandDesktopSidebarIfCollapsed(page);

    const main = platformMain(page);
    const scopeLabel = main.getByTestId("home-site-scope");
    const openActions = main.getByTestId("home-stat-actions-open-value");
    const overdueAttention = main.getByTestId("home-attention-overdue-actions");
    const quickActions = main.getByTestId("quick-actions");
    const setupBanner = main.getByTestId("core-setup-banner");

    await selectPlatformActiveSite(page, fixture.siteName);
    await expect(scopeLabel).toHaveText(`Showing: ${fixture.siteName}`);
    await expect(openActions).toHaveText("3");
    await expect(overdueAttention).toContainText("2");
    const quickActionsVisible = await quickActions.isVisible();
    const setupBannerVisible = await setupBanner.isVisible();

    await selectPlatformActiveSite(page, emptySite);
    await expect(scopeLabel).toHaveText(`Showing: ${emptySite}`);
    await expect(openActions).toHaveText("0");
    await expect(overdueAttention).toHaveCount(0);
    if (quickActionsVisible) {
      await expect(quickActions).toBeVisible();
    } else {
      await expect(quickActions).toHaveCount(0);
    }
    if (setupBannerVisible) {
      await expect(setupBanner).toBeVisible();
    } else {
      await expect(setupBanner).toHaveCount(0);
    }

    await selectPlatformActiveSite(page, "All sites");
    await expect(scopeLabel).toHaveText("Showing: All sites");
    await expect(openActions).toHaveText("3");
    await expect(overdueAttention).toContainText("2");
    if (quickActionsVisible) {
      await expect(quickActions).toBeVisible();
    } else {
      await expect(quickActions).toHaveCount(0);
    }
    if (setupBannerVisible) {
      await expect(setupBanner).toBeVisible();
    } else {
      await expect(setupBanner).toHaveCount(0);
    }
  });
});
