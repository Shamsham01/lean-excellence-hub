import { execSync } from "node:child_process";

import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";

import {
  loginAsFoundingUser,
  provisionFoundingE2eUser,
  type FoundingE2eUser,
} from "./helpers/founding-onboarding";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";

function supabaseEnv() {
  if (
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.SUPABASE_SECRET_KEY &&
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  ) {
    return {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      serviceRoleKey: process.env.SUPABASE_SECRET_KEY,
      publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    };
  }
  const status = JSON.parse(
    execSync("./node_modules/.bin/supabase status -o json", {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
    }),
  ) as {
    API_URL?: string;
    ANON_KEY?: string;
    SERVICE_ROLE_KEY?: string;
  };
  if (!status.API_URL || !status.SERVICE_ROLE_KEY || !status.ANON_KEY) {
    throw new Error("Local Supabase status did not include API keys");
  }
  return {
    url: status.API_URL,
    serviceRoleKey: status.SERVICE_ROLE_KEY,
    publishableKey: status.ANON_KEY,
  };
}

test.describe("integrated 30-day trial", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1 and a running local Supabase stack",
  );

  let user: FoundingE2eUser;

  test.beforeAll(async () => {
    const suffix = Date.now().toString(36);
    user = await provisionFoundingE2eUser({
      emailDomain: `trial-${suffix}.test`,
    });
    const { url, serviceRoleKey } = supabaseEnv();
    const admin = createClient(url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const stored = await admin.rpc("submit_trial_request", {
      ci_areas: ["Actions"],
      client_ip: "198.51.100.40",
      company: user.organisationName,
      consent: true,
      consent_label: "I agree",
      consent_version: "form-consent-v0.1-draft",
      employee_range: "50–249",
      full_name: "Trial Founder",
      marketing_label: null,
      marketing_opt_in: false,
      privacy_version: "privacy-v0.1-draft",
      role_title: "CI Manager",
      site_count: 1,
      source_page: "/early-access",
      terms_version: "terms-v0.1-draft",
      work_email: user.email,
    });
    if (stored.error) throw stored.error;
  });

  test("provisions one site, blocks a second, then becomes read-only", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await loginAsFoundingUser(page, user);
    await expect(page.getByTestId("create-organisation-page")).toBeVisible();
    await expect(
      page.getByText("This 30-day trial includes one site."),
    ).toBeVisible();
    await expect(page.getByLabel("Paid site quantity")).toHaveCount(0);
    await page.getByLabel("Organisation name").fill(user.organisationName);
    await page.getByLabel("First site").fill(user.firstSiteName);
    await page
      .getByRole("button", { name: "Create trial organisation" })
      .click();

    await expect(page.getByTestId("trial-access-banner")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("trial-setup-checklist")).toBeVisible();
    await expect(page.getByTestId("trial-access-banner")).toContainText(
      "days left",
    );

    const organisationId = organisationIdFor(user.organisationName);
    const siteId = rootSiteId(organisationId);
    const env = supabaseEnv();
    const member = createClient(env.url, env.publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const signedIn = await member.auth.signInWithPassword({
      email: user.email,
      password: user.password,
    });
    if (signedIn.error) throw signedIn.error;

    const secondSite = await member.rpc("create_organisation_unit", {
      target_organisation_id: organisationId,
      target_parent_unit_id: null,
      unit_code: "trial-site-2",
      unit_name: "Second site",
      unit_type: "site",
    });
    expect(secondSite.error?.message).toMatch(/site quantity|not authorised/i);

    execSync(
      `docker exec supabase_db_lean-excellence-hub psql -U postgres -d postgres -c ${JSON.stringify(
        `update private.trial_requests set status = 'expired', expires_at = statement_timestamp() - interval '1 minute' where organisation_id = '${organisationId}'::uuid`,
      )}`,
      { stdio: "pipe" },
    );

    await page.reload();
    await expect(page.getByTestId("trial-access-banner")).toContainText(
      "read-only",
    );
    const expiredWrite = await member.rpc("create_organisation_unit", {
      target_organisation_id: organisationId,
      target_parent_unit_id: siteId,
      unit_code: "trial-area-expired",
      unit_name: "Dispatch",
      unit_type: "area",
    });
    expect(expiredWrite.error).toBeTruthy();

    await page.goto("/org_admin/trials");
    await expect(page.getByTestId("platform-trial-directory")).toHaveCount(0);

    execSync(
      `docker exec supabase_db_lean-excellence-hub psql -U postgres -d postgres -c ${JSON.stringify(
        `insert into private.platform_admins (auth_user_id, label) values ('${user.userId}'::uuid, 'Trial e2e admin') on conflict (auth_user_id) do nothing`,
      )}`,
      { stdio: "pipe" },
    );
    const directory = await adminDirectory(user.userId);
    expect(JSON.stringify(directory)).toContain(user.email);
  });
});

async function adminDirectory(actorUserId: string) {
  const { url, serviceRoleKey } = supabaseEnv();
  const admin = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const listed = await admin.rpc("platform_admin_trial_directory", {
    actor_user_id: actorUserId,
    authenticator_assurance_level: "aal2",
    request_path: "/org_admin/trials",
    result_limit: 50,
    result_offset: 0,
    status_filter: "expired",
  });
  if (listed.error) throw listed.error;
  return listed.data;
}

function organisationIdFor(name: string) {
  const escaped = name.replace(/'/g, "''");
  return execSync(
    `docker exec supabase_db_lean-excellence-hub psql -U postgres -d postgres -At -c ${JSON.stringify(
      `select id from public.organisations where name = '${escaped}'`,
    )}`,
    { encoding: "utf-8" },
  ).trim();
}

function rootSiteId(organisationId: string) {
  return execSync(
    `docker exec supabase_db_lean-excellence-hub psql -U postgres -d postgres -At -c ${JSON.stringify(
      `select id from public.organisation_units where organisation_id = '${organisationId}'::uuid and parent_unit_id is null limit 1`,
    )}`,
    { encoding: "utf-8" },
  ).trim();
}
