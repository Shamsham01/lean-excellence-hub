/**
 * Regression: LeanAI chat history bled between sites.
 *
 * Repro (production): Harbourfield Foods Group with two sites. Hold a LeanAI
 * conversation on site A, switch to site B via the sidebar site selector, open
 * Platform > Lean maturity and the LeanAI panel. The panel showed site A's
 * thread even though site B held no data.
 */
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";

import { HARBOURFIELD_USERS } from "../../scripts/harbourfield-demo/constants";
import { resolveSupabaseEnv } from "./helpers/leanai-context";
import { selectPlatformActiveSite } from "./helpers/platform-sidebar";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";

const HARBOURFIELD_ORG_CODE = "harbourfield-foods-group";
const SITE_A = "Bodmin Bakery";
const SITE_B = "Deserts Deluxe LTD";
const SITE_B_CODE = "deserts-deluxe";

/** A member-scoped client for the demo admin, so RLS applies exactly as in the app. */
async function harbourfieldAdminClient() {
  const { url, publishableKey } = resolveSupabaseEnv();
  if (!url || !publishableKey) {
    throw new Error("Supabase URL and publishable key are required");
  }
  const client = createClient(url, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const signIn = await client.auth.signInWithPassword({
    email: HARBOURFIELD_USERS.admin.email,
    password: HARBOURFIELD_USERS.admin.password,
  });
  if (signIn.error) {
    throw signIn.error;
  }
  return client;
}

async function ensureSecondSite() {
  const admin = await harbourfieldAdminClient();
  const organisations = await admin.rpc("list_my_eligible_organisations");
  if (organisations.error) {
    throw organisations.error;
  }
  const rows = (organisations.data ?? []) as Array<{
    organisation_id: string;
    organisation_code: string;
  }>;
  const harbourfield = rows.find(
    (row) => row.organisation_code === HARBOURFIELD_ORG_CODE,
  );
  if (!harbourfield) {
    throw new Error("Harbourfield demo organisation is not eligible");
  }

  const switched = await admin.rpc("switch_organisation", {
    target_organisation_id: harbourfield.organisation_id,
  });
  if (switched.error) {
    throw switched.error;
  }

  const units = await admin
    .from("organisation_units")
    .select("id, code")
    .eq("organisation_id", harbourfield.organisation_id);
  if (units.error) {
    throw units.error;
  }
  if ((units.data ?? []).some((unit) => unit.code === SITE_B_CODE)) {
    return;
  }

  const created = await admin.rpc("create_organisation_unit", {
    target_organisation_id: harbourfield.organisation_id,
    target_parent_unit_id: null,
    unit_code: SITE_B_CODE,
    unit_name: SITE_B,
    unit_type: "site",
  });
  if (created.error) {
    throw created.error;
  }
}

async function signInAsHarbourfieldAdmin(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(HARBOURFIELD_USERS.admin.email);
  await page.getByLabel("Password").fill(HARBOURFIELD_USERS.admin.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/(platform|select-organisation)/, {
    timeout: 30_000,
  });
  if (page.url().includes("/select-organisation")) {
    await page
      .getByRole("button", { name: /Harbourfield Foods Group/i })
      .click();
  }
  await page.waitForURL(/\/platform/, { timeout: 30_000 });
  await expect(page.getByTestId("platform-desktop-sidebar")).toBeVisible({
    timeout: 20_000,
  });
}

async function keepAssistantPanelOpen(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("leanai-assistant-desktop-open", "1");
    } catch {
      // localStorage may be unavailable.
    }
  });
}

async function openMaturityWithAssistant(page: Page, siteName: string) {
  await selectPlatformActiveSite(page, siteName);
  // Persist the open preference, then load the page once so the panel mounts
  // open. Clicking the rail races with the panel's first render.
  await page.evaluate(() => {
    window.localStorage.setItem("leanai-assistant-desktop-open", "1");
  });
  await page.goto("/platform/maturity");
  const pane = page.getByTestId("leanai-assistant-pane");
  await expect(pane).toBeVisible({ timeout: 30_000 });
  await expect(
    pane.getByTestId("leanai-assistant-context-label"),
  ).not.toHaveText(/Loading context/i, { timeout: 20_000 });
  return pane;
}

test.describe("LeanAI conversations are scoped per site", () => {
  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1, a local Supabase stack and the Harbourfield demo tenant",
  );
  test.setTimeout(240_000);

  test.beforeAll(async () => {
    await ensureSecondSite();
  });

  test("switching site shows an empty LeanAI thread and keeps threads separate", async ({
    page,
  }) => {
    // Unique per run so a previous run's thread can never satisfy the assertion.
    const marker = `Skill Standards ${Date.now().toString(36)}`;
    await keepAssistantPanelOpen(page);
    await signInAsHarbourfieldAdmin(page);

    // Site A: hold a conversation that names a distinctive topic.
    const siteAPane = await openMaturityWithAssistant(page, SITE_A);
    await siteAPane.getByTestId("leanai-assistant-input").fill(marker);
    await siteAPane.getByTestId("leanai-assistant-send").click();
    await expect(
      siteAPane.getByTestId("leanai-assistant-user-message").first(),
    ).toContainText(marker, { timeout: 30_000 });
    await expect(siteAPane.getByTestId("leanai-assistant-sending")).toBeHidden({
      timeout: 120_000,
    });

    // Site B (zero data): the site A thread must not follow.
    const siteBPane = await openMaturityWithAssistant(page, SITE_B);
    await expect(siteBPane.getByText(marker)).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(
      siteBPane.getByTestId("leanai-assistant-user-message"),
    ).toHaveCount(0);

    // Returning to site A restores only site A's own thread, including this run.
    const siteAAgain = await openMaturityWithAssistant(page, SITE_A);
    await expect(
      siteAAgain.getByTestId("leanai-assistant-user-message").last(),
    ).toContainText(marker, { timeout: 30_000 });
  });
});
