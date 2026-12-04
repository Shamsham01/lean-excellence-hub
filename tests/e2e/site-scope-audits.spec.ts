import { expect, test } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import { platformMain } from "./helpers/platform-main";
import { expandDesktopSidebarIfCollapsed } from "./helpers/platform-sidebar";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

const emptySite = "Deserts Deluxe LTD";
const maturityName = "Site scope maturity framework";
const fiveSName = "Site scope 5S standard";
const gembaName = "Site scope Gemba definition";

async function seedMaturity(
  owner: SupabaseClient,
  rpc: ReturnType<typeof fixtureRpc>,
  packingId: string,
) {
  const modelId = await rpc("create_maturity_model_draft", {
    target_display_name: maturityName,
  });
  const version = await owner
    .from("maturity_model_versions")
    .select("id")
    .eq("model_id", modelId)
    .single();
  if (version.error) throw version.error;
  const versionId = version.data.id as string;
  for (let level = 1; level <= 5; level += 1) {
    await rpc("add_maturity_level", {
      target_model_version_id: versionId,
      target_level_number: level,
      target_name: `Level ${level}`,
      target_color_token: "slate",
    });
  }
  const pillarId = await rpc("add_maturity_pillar", {
    target_model_version_id: versionId,
    target_name: "Leadership",
    target_section_title: "Leadership",
    target_position: 1,
  });
  const pillar = await owner
    .from("maturity_pillars")
    .select("section_id")
    .eq("id", pillarId)
    .single();
  if (pillar.error) throw pillar.error;
  const criterionId = await rpc("add_maturity_criterion", {
    target_pillar_id: pillarId,
    target_name: "Visible standards",
    target_position: 1,
  });
  const questionId = await rpc("add_maturity_question", {
    target_model_version_id: versionId,
    target_section_id: pillar.data.section_id,
    target_question_type: "score",
    target_prompt: "Score visible standards",
    target_position: 1,
    target_is_required: true,
  });
  await rpc("link_criterion_question", {
    target_criterion_id: criterionId,
    target_question_id: questionId,
    target_contributes_to_score: true,
    target_scoring_metadata: { type: "direct" },
  });
  await rpc("set_maturity_model_version_assessment_scopes", {
    target_model_version_id: versionId,
    target_scope_types: ["department"],
  });
  await rpc("publish_maturity_model_version", {
    target_model_version_id: versionId,
  });

  for (let index = 0; index < 5; index += 1) {
    const formal = index < 3;
    const assessmentId = await rpc("start_maturity_assessment", {
      target_model_version_id: versionId,
      target_unit_id: packingId,
      target_assessment_type: formal ? "formal" : "self",
      target_assessment_scope_type: "department",
    });
    if (!formal) continue;
    for (const [operation, fields] of [
      [
        "upsert_maturity_assessment_answer",
        { target_question_id: questionId, target_number_value: 3 },
      ],
      ["submit_maturity_assessment", {}],
      ["begin_assessor_review", {}],
      ["approve_maturity_assessment", {}],
      ["publish_official_maturity_result", {}],
    ] as const) {
      await rpc(operation, { target_assessment_id: assessmentId, ...fields });
    }
  }
}

async function seedFiveS(
  owner: SupabaseClient,
  rpc: ReturnType<typeof fixtureRpc>,
  packingId: string,
) {
  const standardId = await rpc("create_five_s_standard_draft", {
    target_display_name: fiveSName,
    target_unit_ids: [packingId],
  });
  const version = await owner
    .from("five_s_standard_versions")
    .select("id")
    .eq("standard_id", standardId)
    .single();
  if (version.error) throw version.error;
  const versionId = version.data.id as string;
  const sectionId = await rpc("add_five_s_section", {
    target_standard_version_id: versionId,
    target_title: "Sort",
    target_position: 1,
  });
  const questionId = await rpc("add_five_s_question", {
    target_standard_version_id: versionId,
    target_section_id: sectionId,
    target_question_type: "yes_no",
    target_prompt: "Is the work area tidy?",
    target_position: 1,
    target_is_required: true,
    target_contributes_to_score: true,
    target_scoring_metadata: { type: "yes_no", yes_value: 100, no_value: 0 },
  });
  await rpc("publish_five_s_standard_version", {
    target_standard_version_id: versionId,
  });
  for (let index = 0; index < 12; index += 1) {
    const auditId = await rpc("start_five_s_audit", {
      target_standard_id: standardId,
      target_unit_id: packingId,
    });
    await rpc("upsert_five_s_audit_answer", {
      target_audit_id: auditId,
      target_question_id: questionId,
      target_text_value: "yes",
    });
    await rpc("complete_five_s_audit", { target_audit_id: auditId });
  }
}

async function seedGemba(
  owner: SupabaseClient,
  rpc: ReturnType<typeof fixtureRpc>,
  packingId: string,
) {
  const definitionId = await rpc("create_gemba_definition_draft", {
    target_display_name: gembaName,
    target_unit_ids: [packingId],
  });
  const version = await owner
    .from("gemba_definition_versions")
    .select("id")
    .eq("definition_id", definitionId)
    .single();
  if (version.error) throw version.error;
  const versionId = version.data.id as string;
  const sectionId = await rpc("add_gemba_section", {
    target_definition_version_id: versionId,
    target_title: "Operations",
    target_position: 1,
  });
  const questionId = await rpc("add_gemba_question", {
    target_definition_version_id: versionId,
    target_section_id: sectionId,
    target_question_type: "long_text",
    target_prompt: "What did you observe?",
    target_position: 1,
  });
  await rpc("publish_gemba_definition_version", {
    target_definition_version_id: versionId,
  });
  for (let index = 0; index < 5; index += 1) {
    const walkId = await rpc("start_gemba_walk", {
      target_definition_id: definitionId,
      target_unit_id: packingId,
    });
    await rpc("upsert_gemba_walk_answer", {
      target_walk_id: walkId,
      target_question_id: questionId,
      target_text_value: "Observed stable operations.",
    });
    await rpc("complete_gemba_walk", { target_walk_id: walkId });
  }
}

function fixtureRpc(owner: SupabaseClient) {
  return async (operation: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(operation, args);
    if (result.error) throw new Error(`${operation}: ${result.error.message}`);
    return result.data;
  };
}

test("Maturity, 5S, and Gemba isolate operational records from an empty site", async ({
  page,
}, testInfo) => {
  test.skip(process.env.E2E_WITH_SUPABASE !== "1", "Requires local Supabase");
  test.skip(testInfo.project.name !== "chromium", "Chromium regression");
  test.setTimeout(180_000);
  const url = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(url.hostname);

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
  if (packing.error) throw packing.error;
  const rpc = fixtureRpc(owner);
  await seedMaturity(owner, rpc, packing.data.id);
  await seedFiveS(owner, rpc, packing.data.id);
  await seedGemba(owner, rpc, packing.data.id);

  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/maturity");
  await expandDesktopSidebarIfCollapsed(page);
  const switcher = page.getByTestId("site-context-switcher");
  const main = platformMain(page);

  const verify = async (scope: string, populated: boolean) => {
    const activityText = "No activity in this period for your viewing scope.";
    await page.goto("/platform/maturity");
    await expect(main.getByTestId("maturity-site-scope")).toHaveText(
      `Showing: ${scope}`,
    );
    await expect(main.getByTestId("maturity-assessment-count")).toHaveText(
      `${populated ? 5 : 0} assessments`,
    );
    await expect(main.getByTestId("maturity-official-result-count")).toHaveText(
      `${populated ? 3 : 0} official results`,
    );
    await expect(main.getByTestId(/^maturity-recent-assessment-/)).toHaveCount(
      populated ? 5 : 0,
    );
    await expect(main.getByTestId("maturity-latest-result-link")).toHaveCount(
      populated ? 1 : 0,
    );
    await expect(
      main
        .getByTestId("maturity-analytics")
        .getByText(activityText, { exact: false }),
    ).toHaveCount(populated ? 0 : 1);
    await expect(main.getByTestId("maturity-framework-link")).toBeVisible();

    const pages = [
      {
        path: "/platform/maturity/assessments",
        key: "maturity-assessments",
        rows: /^maturity-assessment-item-/,
        count: 5,
      },
      {
        path: "/platform/5s/history",
        key: "five-s",
        rows: /^five-s-history-link-/,
        count: 12,
      },
      {
        path: "/platform/gemba/history",
        key: "gemba",
        rows: /^gemba-history-link-/,
        count: 5,
      },
    ];
    for (const { path, key, rows, count } of pages) {
      await page.goto(path);
      await expect(main.getByTestId(`${key}-site-scope`)).toHaveText(
        `Showing: ${scope}`,
      );
      await expect(main.getByTestId(rows)).toHaveCount(populated ? count : 0);
      if (!populated) {
        const emptyId =
          key === "maturity-assessments"
            ? `${key}-site-empty`
            : `${key}-history-site-empty`;
        await expect(main.getByTestId(emptyId)).toContainText(emptySite);
      }
    }

    for (const { path, key, count, noun, catalog, catalogName } of [
      {
        path: "/platform/5s",
        key: "five-s",
        count: 12,
        noun: "audits",
        catalog: "five-s-standard-list",
        catalogName: fiveSName,
      },
      {
        path: "/platform/gemba",
        key: "gemba",
        count: 5,
        noun: "walks",
        catalog: "gemba-definition-list",
        catalogName: gembaName,
      },
    ]) {
      await page.goto(path);
      await expect(main.getByTestId(`${key}-site-scope`)).toHaveText(
        `Showing: ${scope}`,
      );
      await expect(main.getByTestId(`${key}-operational-count`)).toHaveText(
        `${populated ? count : 0} ${noun}`,
      );
      await expect(main.getByTestId(catalog)).toContainText(catalogName);
      await main.getByTestId(`${key}-analytics-insights-toggle`).click();
      await expect(main.getByTestId(`${key}-analytics`)).toBeVisible();
      await expect(
        main
          .getByTestId(`${key}-analytics`)
          .getByText(activityText, { exact: false }),
      ).toHaveCount(populated ? 0 : 1);
    }
  };

  await switcher.selectOption({ label: fixture.siteName });
  await expect(main.getByTestId("maturity-site-scope")).toHaveText(
    `Showing: ${fixture.siteName}`,
  );
  await verify(fixture.siteName, true);

  await switcher.selectOption({ label: emptySite });
  await expect(main.getByTestId("gemba-site-scope")).toHaveText(
    `Showing: ${emptySite}`,
  );
  await verify(emptySite, false);

  await main
    .getByTestId("gemba-site-empty")
    .getByRole("button", { name: "Show All sites" })
    .click();
  await expect(switcher).toHaveValue("all");
  await verify("All sites", true);
});
