import { expect, test } from "@playwright/test";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import { platformMain } from "./helpers/platform-main";
import {
  clickPortfolioShowAllSites,
  expandDesktopSidebarIfCollapsed,
  selectPlatformActiveSite,
} from "./helpers/platform-sidebar";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

test("Benefits, Suggestions and the review queue follow the active site", async ({
  page,
}) => {
  test.skip(process.env.E2E_WITH_SUPABASE !== "1", "Requires local Supabase");
  test.setTimeout(120_000);
  const supabaseUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(supabaseUrl.hostname);

  const emptySite = "Deserts Deluxe LTD";
  const fixture = await ensureSkillsAuthoringOrganisation({
    secondarySiteName: emptySite,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const unit = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("code", "bodmin-packing")
    .single();
  if (unit.error) throw unit.error;
  const unitId = unit.data.id;
  const programme = await owner.rpc("create_suggestion_programme_draft", {
    target_code: "site-scope-ideas",
    target_name: "Site scope ideas",
  });
  if (programme.error) throw programme.error;
  const version = await owner
    .from("suggestion_programme_versions")
    .select("id")
    .eq("programme_id", programme.data)
    .eq("version_number", 1)
    .single();
  if (version.error) throw version.error;
  const publish = await owner.rpc("publish_suggestion_programme_version", {
    target_programme_version_id: version.data.id,
  });
  if (publish.error) throw publish.error;
  const category = await owner.rpc("create_suggestion_category", {
    target_code: "site-scope-safety",
    target_name: "Safety",
  });
  if (category.error) throw category.error;

  const eligible = await owner.rpc("list_my_eligible_organisations");
  if (eligible.error) throw eligible.error;
  const membership = eligible.data.find(
    ({ organisation_id }: { organisation_id: string }) =>
      organisation_id === fixture.organisationId,
  );
  if (!membership) throw new Error("Owner membership fixture missing");
  const jobFunction = await owner.rpc("create_job_function", {
    target_code: "site-scope-operator",
    target_name: "Site scope operator",
  });
  if (jobFunction.error) throw jobFunction.error;
  const assignment = await owner.rpc("assign_membership_job_function", {
    target_membership_id: membership.membership_id,
    target_job_function_id: jobFunction.data,
    target_primary: true,
    target_organisational_unit_id: unitId,
  });
  if (assignment.error) throw assignment.error;

  const suggestionIds: string[] = [];
  for (let index = 1; index <= 3; index += 1) {
    const benefit = await owner.rpc("create_benefit_draft", {
      target_organisational_unit_id: unitId,
      target_title: `Bodmin site-scope benefit ${index}`,
      target_benefit_class: "non_financial",
      target_non_financial_type: "quality",
      target_is_standalone_initiative: true,
    });
    if (benefit.error) throw benefit.error;
    const idea = await owner.rpc("create_suggestion_draft", {
      target_programme_version_id: version.data.id,
      target_category_id: category.data,
      target_title: `Bodmin site-scope idea ${index}`,
      target_problem_or_opportunity: "Test suggestion about a local work area",
      target_proposed_idea: "Make the area easier to review",
      target_expected_benefit_summary: "A clearer work area",
      target_target_unit_id: unitId,
    });
    if (idea.error) throw idea.error;
    const submit = await owner.rpc("submit_suggestion", {
      target_suggestion_id: idea.data,
    });
    if (submit.error) throw submit.error;
    suggestionIds.push(idea.data);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });

  const modules = [
    {
      path: "/platform/benefits",
      scope: "benefits-site-scope",
      count: "benefit-portfolio-total-count",
      noun: "benefits",
      rows: /^benefit-portfolio-item-/,
      empty: "benefit-portfolio-empty-state",
      all: "benefits-show-all-sites",
    },
    {
      path: "/platform/suggestions",
      scope: "suggestions-site-scope",
      count: "suggestion-portfolio-total-count",
      noun: "suggestions",
      rows: /^suggestion-portfolio-item-/,
      empty: "suggestion-portfolio-empty-state",
      all: "suggestions-show-all-sites",
    },
    {
      path: "/platform/suggestions/review?queue=unassigned",
      scope: "suggestion-review-site-scope",
      count: "review-queue-total-count",
      noun: "suggestions",
      rows: /^review-queue-item-/,
      empty: "review-queue-empty",
      all: "suggestion-review-show-all-sites",
    },
  ] as const;

  for (const portfolio of modules) {
    await page.goto(portfolio.path);
    await expandDesktopSidebarIfCollapsed(page);
    const main = platformMain(page);
    await selectPlatformActiveSite(page, fixture.siteName);
    await expect(main.getByTestId(portfolio.scope)).toHaveText(
      `Showing: ${fixture.siteName}`,
    );
    await expect(main.getByTestId(portfolio.rows)).toHaveCount(3);

    await selectPlatformActiveSite(page, emptySite);
    await expect(main.getByTestId(portfolio.scope)).toHaveText(
      `Showing: ${emptySite}`,
    );
    await expect(main.getByTestId(portfolio.count)).toHaveText(
      `0 ${portfolio.noun}`,
    );
    await expect(main.getByTestId(portfolio.rows)).toHaveCount(0);
    await expect(main.getByTestId(portfolio.empty)).toContainText(emptySite);

    if (portfolio.scope === "suggestion-review-site-scope") {
      // The workspace must not retain a previously selected record either.
      await page.goto(`${portfolio.path}&suggestionId=${suggestionIds[0]}`);
      await expect(main.getByTestId("review-workspace-empty")).toBeVisible();
      await expect(main.getByTestId(portfolio.rows)).toHaveCount(0);
    }

    await clickPortfolioShowAllSites(page, portfolio.all);
    await expect(main.getByTestId(portfolio.scope)).toHaveText(
      "Showing: All sites",
    );
    await expect(main.getByTestId(portfolio.count)).toHaveText(
      `3 ${portfolio.noun}`,
    );
    await expect(main.getByTestId(portfolio.rows)).toHaveCount(3);
  }
});
