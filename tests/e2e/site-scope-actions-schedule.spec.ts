import { expect, test } from "@playwright/test";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import { platformMain } from "./helpers/platform-main";
import { expandDesktopSidebarIfCollapsed } from "./helpers/platform-sidebar";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

test.describe("Actions and Schedule active-site scope", () => {
  test.skip(
    process.env.E2E_WITH_SUPABASE !== "1",
    "Requires a local Supabase database",
  );

  test("Deserts Deluxe is empty; Bodmin and All sites show 27 actions and 51 occurrences", async ({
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
    const unitId = packing.data.id;

    for (let index = 1; index <= 27; index += 1) {
      const { error } = await owner.rpc("create_action", {
        target_title: `Site scope fixture action ${index}`,
        target_unit_id: unitId,
      });
      if (error) throw error;
    }

    const profile = await owner.rpc("get_own_membership_profile");
    if (!profile.data?.membership_id || profile.error)
      throw profile.error ?? new Error("Owner membership fixture missing");

    const standard = await owner.rpc("create_five_s_standard_draft", {
      target_display_name: "Site scope fixture standard",
      target_threshold_percent: 90,
    });
    if (!standard.data || standard.error)
      throw standard.error ?? new Error("Standard fixture missing");
    const version = await owner
      .from("five_s_standard_versions")
      .select("id")
      .eq("standard_id", standard.data)
      .single();
    if (!version.data || version.error)
      throw version.error ?? new Error("Standard version fixture missing");
    const section = await owner.rpc("add_five_s_section", {
      target_standard_version_id: version.data.id,
      target_title: "Sort",
      target_position: 1,
    });
    if (!section.data || section.error)
      throw section.error ?? new Error("Standard section fixture missing");
    const question = await owner.rpc("add_five_s_question", {
      target_standard_version_id: version.data.id,
      target_section_id: section.data,
      target_question_type: "yes_no",
      target_prompt: "Meets standard?",
      target_position: 1,
      target_is_required: true,
      target_allows_not_applicable: false,
      target_contributes_to_score: true,
      target_scoring_metadata: { type: "yes_no", yes_value: 100, no_value: 0 },
      target_weight: 1,
    });
    if (question.error) throw question.error;

    const applicability = await owner.rpc(
      "set_five_s_standard_applicable_units",
      {
        target_standard_id: standard.data,
        target_unit_ids: [unitId],
      },
    );
    if (applicability.error) throw applicability.error;
    const publication = await owner.rpc("publish_five_s_standard_version", {
      target_standard_version_id: version.data.id,
    });
    if (publication.error) throw publication.error;

    const scheduleTitle = "Site scope fixture schedule";
    const dayAfter = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    // A daily series with an inclusive 51-day window exercises pagination.
    const schedule = await owner.rpc("create_schedule_definition", {
      target_activity_resource_id: standard.data,
      target_owner_membership_id: profile.data.membership_id,
      target_title: scheduleTitle,
      target_unit_id: unitId,
      target_recurrence: { frequency: "daily", interval: 1 },
      target_start_date: dayAfter(1),
      target_end_date: dayAfter(51),
      target_is_all_day: true,
    });
    if (schedule.error) throw schedule.error;

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsOnboardingUser(page, fixture, {
      organisationName: fixture.organisationName,
    });
    await page.goto("/platform/actions");
    await expandDesktopSidebarIfCollapsed(page);
    const switcher = page.getByTestId("site-context-switcher");
    const main = platformMain(page);
    const actionScope = main.getByTestId("actions-site-scope");
    const actionRows = main.getByTestId(/^action-planner-card-/);
    const actionInsights = main.getByTestId("actions-analytics");
    const showActionInsights = () =>
      main.getByTestId("actions-analytics-insights-toggle").click();

    const primarySiteValue = await switcher
      .locator("option", { hasText: fixture.siteName })
      .getAttribute("value");
    expect(primarySiteValue).toBeTruthy();

    await switcher.selectOption({ label: fixture.siteName });
    await expect(switcher).toHaveValue(primarySiteValue!, { timeout: 15_000 });
    await expect(actionScope).toHaveText(`Showing: ${fixture.siteName}`);
    await expect(actionRows).toHaveCount(27);

    await page.getByTestId("platform-nav-schedule").click();
    await expect(page).toHaveURL(/\/platform\/schedule/);
    const switcherOnSchedule = page.getByTestId("site-context-switcher");
    const mainOnSchedule = platformMain(page);
    await expect(switcherOnSchedule).toHaveValue(primarySiteValue!, {
      timeout: 15_000,
    });
    await expect(mainOnSchedule.getByTestId("schedule-site-scope")).toHaveText(
      `Showing: ${fixture.siteName}`,
    );
    await expect(
      mainOnSchedule.getByTestId("schedule-occurrence-count"),
    ).toHaveText("51 occurrences");

    await page.getByTestId("platform-nav-actions").click();
    await expect(page).toHaveURL(/\/platform\/actions/);
    await expect(platformMain(page).getByTestId("actions-site-scope")).toHaveText(
      `Showing: ${fixture.siteName}`,
    );
    await showActionInsights();
    await expect(
      actionInsights.getByTestId("actions-analytics-stat-open"),
    ).toContainText("27");

    await switcher.selectOption({ label: emptySite });
    await expect(actionScope).toHaveText(`Showing: ${emptySite}`);
    await expect(actionRows).toHaveCount(0);
    await expect(main.getByTestId("actions-empty-state")).toContainText(
      emptySite,
    );
    await showActionInsights();
    await expect(actionInsights).toContainText("No activity in this period");

    await main.getByTestId("actions-show-all-sites").click();
    await expect(actionScope).toHaveText("Showing: All sites");
    await expect(actionRows).toHaveCount(27);

    await page.goto("/platform/schedule");
    const scheduleScope = main.getByTestId("schedule-site-scope");
    const occurrenceCount = main.getByTestId("schedule-occurrence-count");
    const occurrenceRows = main.getByTestId(/^schedule-occurrence-row-/);
    const scheduleDefinitions = main.getByTestId(/^schedule-definition-link-/);

    await switcher.selectOption({ label: fixture.siteName });
    await expect(scheduleScope).toHaveText(`Showing: ${fixture.siteName}`);
    await expect(occurrenceCount).toHaveText("51 occurrences");
    await expect(scheduleDefinitions).toHaveCount(1);

    await switcher.selectOption({ label: emptySite });
    await expect(scheduleScope).toHaveText(`Showing: ${emptySite}`);
    await expect(occurrenceCount).toHaveText("0 occurrences");
    await expect(occurrenceRows).toHaveCount(0);
    await expect(scheduleDefinitions).toHaveCount(0);
    await expect(
      main.getByTestId("schedule-occurrence-empty-state"),
    ).toContainText(emptySite);
    await expect(
      main.getByTestId("schedule-definition-empty-state"),
    ).toContainText(emptySite);

    await main.getByTestId("schedule-show-all-sites").click();
    await expect(scheduleScope).toHaveText("Showing: All sites");
    await expect(occurrenceCount).toHaveText("51 occurrences");
    await expect(occurrenceRows).toHaveCount(50);
    await expect(scheduleDefinitions.first()).toContainText(scheduleTitle);
    const pageOneRows = await occurrenceRows.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-testid")),
    );

    await main.getByTestId("schedule-occurrence-next").click();
    await expect(occurrenceCount).toHaveText("51 occurrences");
    await expect(occurrenceRows).toHaveCount(1);
    await expect(occurrenceRows.first()).toContainText(scheduleTitle);
    expect(pageOneRows).not.toContain(
      await occurrenceRows.first().getAttribute("data-testid"),
    );
    await switcher.selectOption({ label: emptySite });
    await expect(scheduleScope).toHaveText(`Showing: ${emptySite}`);
    await expect(occurrenceCount).toHaveText("0 occurrences");
    await expect(occurrenceRows).toHaveCount(0);
  });
});
