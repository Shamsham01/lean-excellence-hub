import { execFileSync } from "node:child_process";

import { expect, test } from "@playwright/test";

import { ensureLeanAiAssistantOpen } from "./helpers/leanai-context";
import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

const capMessage =
  "LeanAI has reached this billing period's AI usage limit for your organisation. It will be available again when the next period starts. You can keep working manually in Lean Excellence Hub.";

function localSql(organisationId: string, input: string) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      "supabase_db_lean-excellence-hub",
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-Atq",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `fixture_org=${organisationId}`,
    ],
    { encoding: "utf8", input },
  ).trim();
}

test("the pooled LeanAI cap warns at 80% and refuses workspace, drawer and facilitator turns", async ({
  page,
}) => {
  test.skip(
    process.env.E2E_WITH_SUPABASE !== "1",
    "Requires the disposable local Supabase stack and fake AI provider",
  );
  test.setTimeout(180_000);
  const url = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);

  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const settings = await owner.rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  if (settings.error) throw settings.error;
  const packing = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("code", "bodmin-packing")
    .single();
  if (packing.error) throw packing.error;
  const caseTitle = "LeanAI cost cap test case";
  const { error: caseError } = await owner.rpc(
    "create_problem_solving_case_draft",
    {
      target_title: caseTitle,
      target_organisation_unit_id: packing.data.id,
      target_problem_statement: "Packaging labels are difficult to read.",
      target_severity: "minor",
    },
  );
  if (caseError) throw caseError;

  const setConsumption = (percent: 80 | 100) =>
    localSql(
      fixture.organisationId,
      `
      select private.ensure_organisation_ai_credit_period(:'fixture_org'::uuid) as period_id \\gset
      update public.organisation_ai_credit_periods
      set consumed_credits = ceil(allowance_credits * ${percent}::numeric / 100)
      where id = :'period_id'::uuid;
    `,
    );
  const counts = () =>
    localSql(
      fixture.organisationId,
      `
      select count(*) from public.ai_runs where organisation_id = :'fixture_org'::uuid;
      select count(*) from public.ai_messages where organisation_id = :'fixture_org'::uuid;
    `,
    );

  setConsumption(80);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  const workspace = page.getByTestId("leanai-workspace");
  const input = workspace.getByTestId("leanai-assistant-input");
  const send = workspace.getByTestId("leanai-assistant-send");
  await expect(
    workspace.getByText(
      "Your organisation has used most of its LeanAI allowance for this billing period.",
    ),
  ).toBeVisible();
  await input.fill("Please review the setup order.");
  await expect(send).toBeEnabled();
  await send.click();
  await expect
    .poll(
      () =>
        Number(
          localSql(
            fixture.organisationId,
            `
        select count(*) from public.ai_runs
        where organisation_id = :'fixture_org'::uuid and status = 'completed';
      `,
          ),
        ),
      { timeout: 45_000 },
    )
    .toBe(1);

  // Settlement commits before the response reaches the browser. Wait for
  // the composer to accept another turn before simulating the other user.
  await expect(input).toBeEnabled();
  const before = counts();
  setConsumption(100);
  // The open workspace still has its 80% snapshot. Prove server-side
  // admission refuses it, independently of the disabled state on reload.
  const deniedPrompt = "Please suggest a next step.";
  await input.fill(deniedPrompt);
  await send.click();
  await expect(workspace.getByText(capMessage, { exact: true })).toBeVisible();
  await expect(input).toHaveValue(deniedPrompt);
  expect(counts()).toBe(before);

  await page.reload();
  await expect(workspace.getByText(capMessage, { exact: true })).toBeVisible();
  await expect(send).toBeDisabled();

  await page.goto("/platform");
  const drawer = await ensureLeanAiAssistantOpen(page);
  await drawer.getByTestId("leanai-assistant-input").fill(deniedPrompt);
  await drawer.getByTestId("leanai-assistant-send").click();
  await expect(drawer.getByText(capMessage, { exact: true })).toBeVisible();

  await page.goto("/platform/problem-solving");
  await page.getByRole("link", { name: caseTitle }).click();
  await page.getByTestId("lean-ai-input").fill(deniedPrompt);
  await page.getByTestId("lean-ai-send").click();
  await expect(page.getByText(capMessage, { exact: true })).toBeVisible();
  await expect(page.getByTestId("lean-ai-input")).toHaveValue(deniedPrompt);
  expect(counts()).toBe(before);
});
