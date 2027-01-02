import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, test, type FileChooser, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import {
  buildMaturityQuickStartDefinition,
  LEH_OPERATIONAL_EXCELLENCE_STANDARD_KEY,
  requireCanonicalMaturityTemplate,
} from "../../src/modules/maturity/templates";

import {
  ensureLeanAiAssistantOpen,
  loginAndSelectOrganisation,
  provisionLeanAiContextE2eUser,
  resolveSupabaseEnv,
  type LeanAiContextE2eUser,
} from "./helpers/leanai-context";

import { loginAsOnboardingUser } from "./helpers/onboarding-auth";
import {
  expandDesktopSidebarIfCollapsed,
  selectPlatformActiveSite,
} from "./helpers/platform-sidebar";
import {
  ensureSkillsAuthoringOrganisation,
  skillsAuthoringOwner,
} from "./helpers/skills-authoring-org";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";

async function screenshotIfPossible(page: Page, name: string) {
  try {
    await page.screenshot({
      path: `/opt/cursor/artifacts/${name}`,
      fullPage: false,
    });
  } catch {
    // Artifact directory is optional outside Cloud Agent runs.
  }
}

async function waitForAssistantContext(page: Page) {
  const pane = await ensureLeanAiAssistantOpen(page);
  await expect(
    page.getByTestId("leanai-assistant-context-label"),
  ).not.toHaveText(/Loading context/i, { timeout: 15_000 });
  return pane;
}

async function readLayoutMetrics(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const node = document.querySelector(selector);
      if (!node) {
        return null;
      }
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    };
    const feed = document.querySelector(
      '[data-testid="leanai-assistant-feed"]',
    );
    const mainViewport = document.querySelector(".platform-main-viewport");
    const main = document.querySelector('[data-testid="platform-main"]');
    return {
      windowScrollY: window.scrollY,
      documentScrollHeight: document.documentElement.scrollHeight,
      documentClientHeight: document.documentElement.clientHeight,
      bodyScrollHeight: document.body.scrollHeight,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
      shell: rect('[data-testid="platform-shell"]'),
      sidebar: rect('[data-testid="platform-desktop-sidebar"]'),
      main: mainViewport
        ? {
            ...rect(".platform-main-viewport"),
            scrollTop: (mainViewport as HTMLElement).scrollTop,
            scrollHeight: (mainViewport as HTMLElement).scrollHeight,
            clientHeight: (mainViewport as HTMLElement).clientHeight,
          }
        : main
          ? {
              ...rect('[data-testid="platform-main"]'),
              scrollTop: (main as HTMLElement).scrollTop,
              scrollHeight: (main as HTMLElement).scrollHeight,
              clientHeight: (main as HTMLElement).clientHeight,
            }
          : null,
      assistant: rect('[data-testid="leanai-assistant-desktop"]'),
      rail: rect('[data-testid="leanai-assistant-rail"]'),
      pane: rect('[data-testid="leanai-assistant-pane"]'),
      feed: feed
        ? {
            ...rect('[data-testid="leanai-assistant-feed"]'),
            scrollTop: (feed as HTMLElement).scrollTop,
            scrollHeight: (feed as HTMLElement).scrollHeight,
            clientHeight: (feed as HTMLElement).clientHeight,
          }
        : null,
    };
  });
}

async function makeElementOverflow(
  page: Page,
  selector: string,
  extraPx = 800,
) {
  await page.locator(selector).evaluate((node, extra) => {
    const target = node as HTMLElement;
    const spacer = document.createElement("div");
    spacer.dataset.testid = "scroll-overflow-spacer";
    spacer.style.minHeight = `${target.clientHeight + extra}px`;
    spacer.style.flexShrink = "0";
    spacer.textContent = "Scroll overflow spacer";
    target.appendChild(spacer);
  }, extraPx);
}

async function wheelOver(page: Page, selector: string, ticks: number) {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`Cannot wheel over missing ${selector}`);
  }
  await page.mouse.move(
    box.x + box.width / 2,
    box.y + Math.min(80, box.height / 2),
  );
  for (let i = 0; i < ticks; i++) {
    await page.mouse.wheel(0, 240);
  }
}

function expectViewportLocked(
  metrics: Awaited<ReturnType<typeof readLayoutMetrics>>,
) {
  expect(metrics.windowScrollY).toBe(0);
  expect(metrics.documentScrollWidth).toBeLessThanOrEqual(
    metrics.documentClientWidth + 1,
  );
  expect(metrics.shell?.height ?? 0).toBeLessThanOrEqual(
    metrics.viewportHeight + 2,
  );
}

async function asOrganisationClient(
  user: LeanAiContextE2eUser,
  organisationName: string,
) {
  const { url, publishableKey } = resolveSupabaseEnv();
  if (!url || !publishableKey) {
    throw new Error("Supabase URL and publishable key are required");
  }
  const client = createClient(url, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const signedIn = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (signedIn.error) {
    throw signedIn.error;
  }
  const organisations = await client.rpc("list_my_eligible_organisations");
  if (organisations.error) {
    throw organisations.error;
  }
  const match = (
    organisations.data as Array<{
      organisation_id: string;
      organisation_name: string;
    }>
  ).find((row) => row.organisation_name === organisationName);
  if (!match) {
    throw new Error(`Organisation ${organisationName} was not listed`);
  }
  const switched = await client.rpc("switch_organisation", {
    target_organisation_id: match.organisation_id,
  });
  if (switched.error) {
    throw switched.error;
  }
  return client;
}

test.describe("LeanAI persistent workspace assistant", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1 and a running local Supabase stack",
  );

  let user: LeanAiContextE2eUser;

  test.beforeAll(async () => {
    user = await provisionLeanAiContextE2eUser();
  });

  test("desktop pane can collapse and reopen", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await expect(page.getByTestId("platform-home-page")).toBeVisible();
    const pane = await waitForAssistantContext(page);
    await expect(pane).toBeVisible();
    await expect(
      page.getByTestId("leanai-assistant-context-label"),
    ).toBeVisible();
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-organisation-name",
      user.organisationAName,
    );
    await expect(
      page.getByTestId("leanai-assistant-new-conversation"),
    ).toBeEnabled();
    await screenshotIfPossible(page, "leanai-assistant-desktop-open.png");

    await page.getByTestId("leanai-assistant-close").click();
    await expect(page.getByTestId("leanai-assistant-rail")).toBeVisible();
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveCount(0);
    await expect(page.getByTestId("platform-main")).toHaveClass(
      /platform-scroll/,
    );
    const collapsedRail = await page
      .getByTestId("leanai-assistant-rail")
      .boundingBox();
    expect(collapsedRail?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(collapsedRail?.width ?? 0).toBeLessThanOrEqual(48);
    await screenshotIfPossible(page, "leanai-assistant-desktop-collapsed.png");

    await page.getByTestId("leanai-assistant-open").click();
    await expect(page.getByTestId("leanai-assistant-pane")).toBeVisible();
  });

  test("Suggestions configuration and Maturity questions update context", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAndSelectOrganisation(page, user, user.organisationAName);

    await page.goto("/platform/suggestions/programmes");
    await expect(page.getByTestId("suggestion-programmes-page")).toBeVisible();
    await waitForAssistantContext(page);
    await expect(
      page.getByTestId("leanai-assistant-context-label"),
    ).toContainText(/Suggestions/i);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-workflow",
      "programme_configuration",
    );
    await expect(page.getByTestId("leanai-assistant-summary")).toContainText(
      /Programme/i,
    );
    await screenshotIfPossible(page, "leanai-assistant-suggestions-config.png");

    await page.goto("/platform/maturity/models");
    await expect(
      page.getByTestId("platform-main").getByTestId("maturity-models-page"),
    ).toBeVisible();
    await page.getByLabel("Name").fill("Assistant Framework");
    await page.getByRole("button", { name: "Create draft framework" }).click();
    await expect(page).toHaveURL(/\/platform\/maturity\/models\/[0-9a-f-]+/i, {
      timeout: 30_000,
    });
    await waitForAssistantContext(page);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-workflow",
      "maturity_authoring",
    );

    await page.getByTestId("framework-step-questions").click();
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-authoring-step",
      "questions",
      { timeout: 15_000 },
    );
    await expect(
      page.getByTestId("leanai-assistant-context-label"),
    ).toContainText(/Questions/i);
    await screenshotIfPossible(page, "leanai-assistant-maturity-questions.png");
  });

  test("mobile assistant is an accessible drawer", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await expect(page.getByTestId("platform-home-page")).toBeVisible();
    await expect(page.getByTestId("leanai-assistant-open")).toBeVisible();
    await page.getByTestId("leanai-assistant-open").focus();
    await expect(page.getByTestId("leanai-assistant-open")).toBeFocused();
    await page.keyboard.press("Enter");
    const pane = page.getByTestId("leanai-assistant-pane");
    await expect(pane).toBeVisible();
    await expect(page.getByTestId("leanai-assistant-input")).toBeVisible();
    await expect(
      page.getByTestId("leanai-assistant-context-label"),
    ).not.toHaveText(/Loading context/i, { timeout: 15_000 });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    await screenshotIfPossible(page, "leanai-assistant-mobile.png");
  });

  test("desktop LeanAI feed scrolling does not move the workspace document", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await page.goto("/platform/suggestions/programmes");
    await expect(page.getByTestId("suggestion-programmes-page")).toBeVisible();
    await waitForAssistantContext(page);

    await makeElementOverflow(page, '[data-testid="leanai-assistant-feed"]');
    await makeElementOverflow(page, ".platform-main-inner", 1200);

    const initial = await readLayoutMetrics(page);
    expectViewportLocked(initial);
    expect(initial.feed?.scrollHeight ?? 0).toBeGreaterThan(
      (initial.feed?.clientHeight ?? 0) + 100,
    );
    expect(initial.main?.scrollTop).toBe(0);
    expect(initial.sidebar?.top).toBeLessThanOrEqual(2);
    expect(initial.sidebar?.bottom ?? 0).toBeGreaterThanOrEqual(
      initial.viewportHeight - 2,
    );
    expect(initial.assistant?.top).toBeLessThanOrEqual(2);
    expect(initial.assistant?.bottom ?? 0).toBeGreaterThanOrEqual(
      initial.viewportHeight - 2,
    );

    await wheelOver(page, '[data-testid="leanai-assistant-feed"]', 24);
    const afterFeed = await readLayoutMetrics(page);
    expectViewportLocked(afterFeed);
    expect(afterFeed.main?.scrollTop).toBe(initial.main?.scrollTop);
    expect(afterFeed.feed?.scrollTop ?? 0).toBeGreaterThan(0);
    expect(afterFeed.feed?.scrollTop ?? 0).toBeGreaterThanOrEqual(
      (afterFeed.feed?.scrollHeight ?? 0) -
        (afterFeed.feed?.clientHeight ?? 0) -
        2,
    );
    expect(afterFeed.sidebar?.top).toBeLessThanOrEqual(2);
    expect(afterFeed.sidebar?.bottom ?? 0).toBeGreaterThanOrEqual(
      afterFeed.viewportHeight - 2,
    );
    expect(afterFeed.assistant?.top).toBeLessThanOrEqual(2);
    expect(afterFeed.assistant?.bottom ?? 0).toBeGreaterThanOrEqual(
      afterFeed.viewportHeight - 2,
    );
    await expect(
      page.getByTestId("leanai-assistant-context-label"),
    ).toBeVisible();
    await expect(page.getByTestId("leanai-assistant-input")).toBeVisible();
    await screenshotIfPossible(page, "leanai-assistant-feed-scrolled.png");

    await wheelOver(page, '[data-testid="leanai-assistant-feed"]', 8);
    const afterExtra = await readLayoutMetrics(page);
    expectViewportLocked(afterExtra);
    expect(afterExtra.main?.scrollTop).toBe(initial.main?.scrollTop);
    expect(afterExtra.sidebar?.top).toBeLessThanOrEqual(2);
    expect(afterExtra.assistant?.top).toBeLessThanOrEqual(2);

    await wheelOver(page, ".platform-main-viewport", 10);
    const afterMain = await readLayoutMetrics(page);
    expectViewportLocked(afterMain);
    expect(afterMain.main?.scrollTop ?? 0).toBeGreaterThan(0);
    expect(afterMain.sidebar?.top).toBeLessThanOrEqual(2);
    expect(afterMain.assistant?.top).toBeLessThanOrEqual(2);
    expect(afterMain.assistant?.bottom ?? 0).toBeGreaterThanOrEqual(
      afterMain.viewportHeight - 2,
    );

    await page.getByTestId("leanai-assistant-close").click();
    await expect(page.getByTestId("leanai-assistant-rail")).toBeVisible();
    const collapsed = await readLayoutMetrics(page);
    expectViewportLocked(collapsed);
    expect(collapsed.rail?.top).toBeLessThanOrEqual(2);
    expect(collapsed.rail?.bottom ?? 0).toBeGreaterThanOrEqual(
      collapsed.viewportHeight - 2,
    );

    await page.getByTestId("leanai-assistant-open").click();
    await expect(page.getByTestId("leanai-assistant-pane")).toBeVisible();
    await makeElementOverflow(page, '[data-testid="leanai-assistant-feed"]');
    await wheelOver(page, '[data-testid="leanai-assistant-feed"]', 12);
    const reopened = await readLayoutMetrics(page);
    expectViewportLocked(reopened);
    expect(reopened.feed?.scrollTop ?? 0).toBeGreaterThan(0);
    expect(reopened.main?.scrollTop).toBe(afterMain.main?.scrollTop);
  });

  test("organisation name is server-resolved and independent from the active site", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await waitForAssistantContext(page);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-organisation-name",
      user.organisationAName,
    );

    await loginAndSelectOrganisation(page, user, user.organisationBName);
    await waitForAssistantContext(page);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-organisation-name",
      user.organisationBName,
    );
    await expect(page.getByTestId("leanai-assistant-pane")).not.toHaveAttribute(
      "data-organisation-name",
      user.organisationAName,
    );
  });

  test("web research stays off by default and can render mocked sources when enabled", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const client = await asOrganisationClient(user, user.organisationAName);
    const enabled = await client.rpc("update_organisation_ai_settings", {
      target_ai_enabled: true,
      target_monthly_token_ceiling: 100000,
      target_web_search_enabled: false,
    });
    if (enabled.error) {
      throw enabled.error;
    }

    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await page.goto("/platform/settings/ai");
    await expect(page.getByTestId("ai-settings-page")).toBeVisible();
    await expect(page.getByTestId("ai-settings-web-search")).not.toBeChecked();
    await screenshotIfPossible(page, "leanai-settings-web-search-off.png");

    await waitForAssistantContext(page);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-web-search-enabled",
      "false",
    );
    await expect(page.getByTestId("leanai-assistant-input")).toBeEnabled();
    await page
      .getByTestId("leanai-assistant-input")
      .fill("What is our organisation name?");
    await page.getByTestId("leanai-assistant-send").click();
    await expect(
      page.getByTestId("leanai-assistant-assistant-message"),
    ).toContainText(user.organisationAName, { timeout: 30_000 });

    await page
      .getByTestId("leanai-assistant-input")
      .fill("Research HODL Token Club on the web.");
    await page.getByTestId("leanai-assistant-send").click();
    await expect(
      page.getByTestId("leanai-assistant-assistant-message").last(),
    ).toContainText(/disabled for this organisation/i, { timeout: 30_000 });
    await expect(page.getByTestId("leanai-assistant-sources")).toHaveCount(0);

    const turnedOn = await client.rpc("update_organisation_ai_settings", {
      target_ai_enabled: true,
      target_monthly_token_ceiling: 100000,
      target_web_search_enabled: true,
    });
    if (turnedOn.error) {
      throw turnedOn.error;
    }

    await page.reload();
    await waitForAssistantContext(page);
    await expect(page.getByTestId("leanai-assistant-pane")).toHaveAttribute(
      "data-web-search-enabled",
      "true",
    );
    await page.getByTestId("ai-settings-web-search").check();
    await page.getByTestId("ai-settings-save").click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page
      .getByTestId("leanai-assistant-input")
      .fill("Research HODL Token Club on the web.");
    await page.getByTestId("leanai-assistant-send").click();
    await expect(page.getByTestId("leanai-assistant-sources")).toBeVisible({
      timeout: 30_000,
    });
    const sourceLink = page.getByTestId("leanai-assistant-source-link").first();
    await expect(sourceLink).toHaveAttribute("href", /https:\/\//);
    await expect(sourceLink).toHaveAttribute("target", "_blank");
    await expect(sourceLink).toHaveAttribute("rel", "noopener noreferrer");
    await screenshotIfPossible(page, "leanai-assistant-web-sources.png");
  });

  test("multiline composer sends and renders a formatted answer", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    const client = await asOrganisationClient(user, user.organisationAName);
    const enabled = await client.rpc("update_organisation_ai_settings", {
      target_ai_enabled: true,
      target_monthly_token_ceiling: 100000,
      target_web_search_enabled: false,
    });
    if (enabled.error) {
      throw enabled.error;
    }

    await loginAndSelectOrganisation(page, user, user.organisationAName);
    await waitForAssistantContext(page);
    const input = page.getByRole("textbox", { name: "Ask LeanAI" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(input).toBeEnabled();
    await expect(send).toBeVisible();
    await input.fill("First line");
    const singleLineHeight = await input.evaluate(
      (element) => element.clientHeight,
    );
    await input.press("Control+Enter");
    await expect(input).toHaveValue("First line\n");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("First line\n\n");
    await input.press("Meta+Enter");
    await expect(input).toHaveValue("First line\n\n\n");
    expect(
      await input.evaluate((element) => element.clientHeight),
    ).toBeGreaterThan(singleLineHeight);
    await input.fill("Line of text\n".repeat(30));
    expect(
      await input.evaluate(
        (element) => element.scrollHeight - element.clientHeight,
      ),
    ).toBeGreaterThan(0);
    await expect(send).toBeVisible();

    const draft = "**First line**\nSecond line\nformat sample";
    await input.fill(draft);
    await input.press("Enter");

    const userMessage = page.getByTestId("leanai-assistant-user-message");
    const userText = userMessage.locator("p").last();
    await expect(userText).toHaveJSProperty("textContent", draft);
    await expect(userText).toHaveCSS("white-space", "pre-wrap");
    await expect(userMessage.locator("strong")).toHaveCount(0);

    const answer = page.getByTestId("leanai-assistant-assistant-message");
    await expect(
      answer.getByRole("heading", { name: "Next step" }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(answer.locator("strong")).toHaveText("shared");
    await expect(answer.getByRole("listitem").first()).toContainText(
      "Confirm the owner",
    );
    const note = answer.getByRole("link", { name: "the public note" });
    await expect(note).toHaveAttribute("href", "https://example.com/setup");
    await expect(note).toHaveAttribute("rel", "noopener noreferrer");
    await expect(answer.locator("script")).toHaveCount(0);
    const overflow = await page
      .getByTestId("leanai-assistant-pane")
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await screenshotIfPossible(page, "leanai-assistant-markdown-desktop.png");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByTestId("leanai-assistant-open").click();
    await expect(page.getByTestId("leanai-assistant-pane")).toBeVisible();
    await expect(input).toBeVisible();
    await expect(send).toBeVisible();
    await expect(userText).toHaveJSProperty("textContent", draft);
    await expect(page.getByRole("heading", { name: "Next step" })).toBeVisible({
      timeout: 15_000,
    });
    const mobileOverflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(mobileOverflow).toBeLessThanOrEqual(1);
    await screenshotIfPossible(page, "leanai-assistant-markdown-mobile.png");
    await input.fill("Mobile first line");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("Mobile first line\n");
    await input.press("End");
    await page.keyboard.insertText("format sample");
    await send.click();
    await expect(userMessage.last().locator("p").last()).toHaveJSProperty(
      "textContent",
      "Mobile first line\nformat sample",
    );
    await expect(
      answer.last().getByRole("heading", { name: "Next step" }),
    ).toBeVisible({ timeout: 30_000 });
  });
});

test("LeanAI workspace follows site selection and resets web search between scopes", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(120_000);
  const databaseUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(databaseUrl.hostname);
  const secondarySite = "LeanAI secondary site";
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    secondarySiteName: secondarySite,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const settings = await owner.rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: true,
  });
  if (settings.error) throw settings.error;

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  const web = workspace.getByRole("button", { name: "Web search" });
  await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  await expect(web).toHaveAttribute("aria-pressed", "false");
  await web.click();
  await expect(web).toHaveAttribute("aria-pressed", "true");

  await selectPlatformActiveSite(page, secondarySite);
  await expect(scope).toHaveText(secondarySite);
  await expect(web).toHaveAttribute("aria-pressed", "false");
  await expect(workspace.getByText(/Reload LeanAI/i)).toHaveCount(0);
  const textbox = workspace.getByRole("textbox", { name: "Ask LeanAI" });
  await textbox.fill("Which site am I currently answering for?");
  await workspace.getByRole("button", { name: "Send" }).click();
  await expect(
    workspace.getByRole("list", { name: "Messages" }).getByRole("listitem"),
  ).toHaveCount(2, { timeout: 45_000 });
  await expect(workspace.getByText(`Scope: ${secondarySite}.`)).toBeVisible();
  await expect(workspace.getByText(/Reload LeanAI/i)).toHaveCount(0);
});

test("LeanAI workspace answers site questions and creates and updates records only on approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(240_000);
  const databaseUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(databaseUrl.hostname);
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
  const programme = await owner.rpc("create_suggestion_programme_draft", {
    target_code: "leanai-packing-ideas",
    target_name: "LeanAI packing ideas",
  });
  if (programme.error) throw programme.error;
  const version = await owner
    .from("suggestion_programme_versions")
    .select("id")
    .eq("programme_id", programme.data)
    .eq("version_number", 1)
    .single();
  if (version.error) throw version.error;
  const reviewTarget = await owner
    .from("suggestion_programme_versions")
    .update({ review_target_days: 5 })
    .eq("id", version.data.id)
    .select("review_target_days")
    .single();
  if (reviewTarget.error) throw reviewTarget.error;
  expect(reviewTarget.data.review_target_days).toBe(5);
  const published = await owner.rpc("publish_suggestion_programme_version", {
    target_programme_version_id: version.data.id,
  });
  if (published.error) throw published.error;
  const category = await owner.rpc("create_suggestion_category", {
    target_code: "leanai-packing-safety",
    target_name: "LeanAI packing safety",
  });
  if (category.error) throw category.error;

  const day = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
  const seedSuggestion = async (
    title: string,
    state: "draft" | "submitted" | "under_review",
  ) => {
    const draft = await owner.rpc("create_suggestion_draft", {
      target_programme_version_id: version.data.id,
      target_category_id: category.data,
      target_title: title,
      target_problem_or_opportunity: "Packing labels are difficult to read.",
      target_proposed_idea: "Use larger, more durable labels.",
    });
    if (draft.error || !draft.data) throw draft.error ?? new Error("No draft");
    if (state === "draft") return;
    const submitted = await owner.rpc("submit_suggestion", {
      target_suggestion_id: draft.data,
    });
    if (submitted.error) throw submitted.error;
    if (state === "under_review") {
      // Backdate only this fixture in the disposable local database.
      // The service role intentionally has no table UPDATE grant here.
      const updatedStatus = execFileSync(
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
          `fixture_org=${fixture.organisationId}`,
          "-v",
          `fixture_suggestion=${draft.data}`,
        ],
        {
          encoding: "utf8",
          input: `
            update public.improvement_suggestions
            set status = 'under_review', submitted_at = now() - interval '10 days'
            where organisation_id = :'fixture_org'::uuid
              and id = :'fixture_suggestion'::uuid
              and status = 'submitted'
            returning status;
          `,
        },
      ).trim();
      expect(updatedStatus).toBe(state);
    }
  };
  await seedSuggestion("Old label review", "under_review");
  await seedSuggestion("New label review", "submitted");
  await seedSuggestion("Unsubmitted label draft", "draft");

  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const ownerMembershipId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find(
    (entry) => entry.organisation_id === fixture.organisationId,
  )?.membership_id;
  if (!ownerMembershipId) throw new Error("No test owner membership");
  const resolveSite = async (name: string) => {
    const site = await owner
      .from("organisation_units")
      .select("id")
      .eq("organisation_id", fixture.organisationId)
      .eq("name", name)
      .eq("unit_type", "site")
      .single();
    if (site.error) throw site.error;
    return site.data.id;
  };
  const [primarySiteId, secondarySiteId] = await Promise.all([
    resolveSite(fixture.siteName),
    resolveSite("Exeter Bakery"),
  ]);
  const seedAction = async (
    title: string,
    siteId: string,
    assigned = false,
  ) => {
    const action = await owner.rpc("create_action", {
      target_title: title,
      target_unit_id: siteId,
      target_due_at: ago(5),
    });
    if (action.error || !action.data)
      throw action.error ?? new Error("No action");
    if (assigned) {
      const assignment = await owner.rpc("set_action_assignee", {
        target_action_id: action.data,
        target_membership_id: ownerMembershipId,
      });
      if (assignment.error) throw assignment.error;
    }
  };
  await seedAction("My overdue packing action", primarySiteId, true);
  await seedAction("Unassigned overdue packing action", primarySiteId);
  await seedAction("Outside-scope overdue action", secondarySiteId);

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const selectedScope = workspace.getByTestId("leanai-workspace-scope");
  if ((await selectedScope.textContent())?.trim() !== fixture.siteName) {
    await selectPlatformActiveSite(page, fixture.siteName);
  }
  await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
    fixture.siteName,
  );
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = workspace.getByRole("button", { name: "Approve & Create" });
  const next = workspace.getByRole("button", { name: "Next", exact: true });
  const sendAnswers = workspace.getByRole("button", { name: "Send answers" });

  await test.step("LeanAI answers scoped overdue counts from live fixtures", async () => {
    await ask(
      "thanks. Can you tell me how many overdue suggestions do I have?",
    );
    await expect(
      workspace.getByText(
        /Past your programme review target: 1\. Your suggestions awaiting review: 2\./,
      ),
    ).toBeVisible({ timeout: 45_000 });
    await expect(
      workspace.getByText(/Site statuses: 1 submitted, 1 under review\./),
    ).toBeVisible();
    await expect(
      workspace.getByText(/does not provide an overdue count/i),
    ).toHaveCount(0);

    await ask("How many overdue actions are there, and how many are mine?");
    await expect(
      workspace.getByText(
        /Site overdue actions: 2\. Your overdue assigned actions: 1\./,
      ),
    ).toBeVisible({ timeout: 45_000 });
  });

  await ask("leanai-e2e-suggestion: Help submit a packing suggestion.");
  await expect(workspace.getByText("Step 1 of 3")).toBeVisible({
    timeout: 45_000,
  });
  await workspace.getByRole("button", { name: "LeanAI packing ideas" }).click();
  await next.click();
  await workspace
    .getByRole("button", { name: "LeanAI packing safety" })
    .click();
  await next.click();
  await workspace
    .getByLabel("Your answer")
    .fill("Paper labels tear during packing.");
  await sendAnswers.click();
  await expect(approve).toBeEnabled({ timeout: 45_000 });
  await expect(
    workspace.getByText(/My answers:.*LeanAI packing ideas/s),
  ).toBeVisible();
  await expect(
    workspace.getByText(version.data.id, { exact: false }),
  ).toHaveCount(0);
  await expect(
    workspace.getByRole("button", { name: "Which area needs help?" }),
  ).toHaveCount(0);
  const suggestionTitle = "Use durable labels in packing";
  const suggestionsBefore = await owner
    .from("improvement_suggestions")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", fixture.organisationId)
    .eq("title", suggestionTitle);
  if (suggestionsBefore.error) throw suggestionsBefore.error;
  expect(suggestionsBefore.count).toBe(0);
  await approve.click();
  const suggestionLink = workspace
    .getByRole("region", { name: "Suggestion submitted" })
    .getByRole("link", { name: "Open suggestion" });
  await expect(suggestionLink).toHaveAttribute(
    "href",
    /\/platform\/suggestions\/[0-9a-f-]+$/i,
    { timeout: 30_000 },
  );
  await expect(
    workspace.getByText("Suggestion submitted", { exact: true }),
  ).toBeVisible();
  const savedSuggestion = await owner
    .from("improvement_suggestions")
    .select("programme_version_id, category_id, submitted_at")
    .eq("organisation_id", fixture.organisationId)
    .eq("title", suggestionTitle)
    .single();
  if (savedSuggestion.error) throw savedSuggestion.error;
  expect(savedSuggestion.data).toMatchObject({
    programme_version_id: version.data.id,
    category_id: category.data,
    submitted_at: expect.any(String),
  });
  await test.step("Photo follow-up deduplicates the note and opens the submitted record", async () => {
    const createdHref = await suggestionLink.getAttribute("href");
    expect(createdHref).toMatch(/^\/platform\/suggestions\/[0-9a-f-]+$/i);
    await ask("I want to upload a picture");
    const nextStep = workspace.getByRole("region", {
      name: "Suggested next step",
    });
    await expect(nextStep.getByRole("link")).toHaveAttribute(
      "href",
      createdHref!,
      {
        timeout: 45_000,
      },
    );
    await expect(
      workspace.getByText(/(photos|evidence) while a suggestion is a draft/i),
    ).toBeVisible();
    await expect(
      workspace.getByText(/can.t upload a photo from chat/i),
    ).toHaveCount(1);
  });
  await suggestionLink.click();
  await expect(page).toHaveURL(/\/platform\/suggestions\/[0-9a-f-]+$/i);
  await expect(
    page
      .getByTestId("platform-main")
      .getByText(suggestionTitle, { exact: true })
      .first(),
  ).toBeVisible();

  await page.goto("/platform/leanai");
  await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
    fixture.siteName,
  );
  await ask("leanai-e2e-action: Help create a packing action.");
  await workspace
    .getByLabel("Your answer")
    .fill("Inspect the packing label printer", { timeout: 45_000 });
  await next.click();
  await workspace.getByRole("button", { name: "High", exact: true }).click();
  await sendAnswers.click();
  await expect(approve).toBeEnabled({ timeout: 45_000 });
  await approve.click();
  const actionLink = workspace.getByRole("link", { name: "Open action" });
  await expect(actionLink).toHaveAttribute(
    "href",
    /\/platform\/actions\/[0-9a-f-]+$/i,
    { timeout: 30_000 },
  );
  await expect(
    workspace.getByText("Action created", { exact: true }),
  ).toBeVisible();
  const createdAction = await owner
    .from("actions")
    .select("priority, unit_id")
    .eq("organisation_id", fixture.organisationId)
    .eq("title", "Inspect the packing label printer")
    .single();
  if (createdAction.error) throw createdAction.error;
  expect(createdAction.data.priority).toBe("high");
  const assignedSite = await owner
    .from("organisation_units")
    .select("name")
    .eq("id", createdAction.data.unit_id)
    .single();
  if (assignedSite.error) throw assignedSite.error;
  expect(assignedSite.data.name).toBe(fixture.siteName);
  await actionLink.click();
  await expect(page).toHaveURL(/\/platform\/actions\/[0-9a-f-]+$/i);
  await expect(
    page
      .getByTestId("platform-main")
      .getByText("Inspect the packing label printer", { exact: true })
      .first(),
  ).toBeVisible();
  await seedAction("LeanAI packing action to complete", primarySiteId);
  await seedAction("LeanAI packing action to reschedule", primarySiteId);
  const readAction = async (title: string) => {
    const r = await owner
      .from("actions")
      .select("id,status,due_at,version")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", title)
      .single();
    if (r.error) throw r.error;
    return r.data;
  };
  await page.goto("/platform/leanai");
  await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
    fixture.siteName,
  );
  const updateApprove = workspace.getByRole("button", {
    name: "Approve & Update",
  });
  const doneTitle = "LeanAI packing action to complete";
  const beforeDone = await readAction(doneTitle);
  await ask("leanai-e2e-action-update done");
  await expect(updateApprove).toBeEnabled({ timeout: 45000 });
  expect(await readAction(doneTitle)).toEqual(beforeDone);
  await updateApprove.click();
  await expect(
    workspace.getByRole("region", { name: "Action updated" }),
  ).toBeVisible({ timeout: 30000 });
  expect(await readAction(doneTitle)).toMatchObject({
    id: beforeDone.id,
    status: "completed",
    version: beforeDone.version + 1,
  });
  await expect(updateApprove).toHaveCount(0);
  await page.reload();
  await expect(
    workspace.getByText(/Earlier conversation restored/),
  ).toBeVisible();
  await expect(
    workspace
      .getByRole("list", { name: "Messages" })
      .getByText(/leanai-e2e-action-update done/),
  ).toBeVisible();
  await expect(updateApprove).toHaveCount(0);
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await page.reload();
  await expect(
    workspace.getByRole("heading", { name: "What do you want to work on?" }),
  ).toBeVisible();
  await expect(
    workspace.getByText(/Earlier conversation restored/),
  ).toHaveCount(0);
  const dueTitle = "LeanAI packing action to reschedule";
  const beforeDue = await readAction(dueTitle);
  await ask("leanai-e2e-action-update reschedule");
  await expect(updateApprove).toBeEnabled({ timeout: 45000 });
  expect(await readAction(dueTitle)).toEqual(beforeDue);
  await updateApprove.click();
  await expect(
    workspace.getByRole("region", { name: "Action updated" }),
  ).toBeVisible({ timeout: 30000 });
  const afterDue = await readAction(dueTitle);
  expect(afterDue.id).toBe(beforeDue.id);
  expect(new Date(afterDue.due_at!).toISOString()).toBe(
    "2027-01-08T12:00:00.000Z",
  );
  const assigned = await owner
    .from("action_assignees")
    .select("membership_id")
    .eq("action_id", beforeDue.id);
  if (assigned.error) throw assigned.error;
  expect(assigned.data).toEqual([{ membership_id: ownerMembershipId }]);
  await expect(updateApprove).toHaveCount(0);
});

test("LeanAI guides blank site setup and creates areas only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(180_000);
  const databaseUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(databaseUrl.hostname);
  // The provisioned local fixture has no paid site limit. Give it its own
  // third site: both of the fixture's default sites already have children.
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

  const siteName = "Deserts Deluxe E2E";
  const site = await owner.rpc("create_organisation_unit", {
    target_organisation_id: fixture.organisationId,
    target_parent_unit_id: null,
    unit_code: "deserts-deluxe-e2e",
    unit_name: siteName,
    unit_type: "site",
  });
  if (site.error || !site.data)
    throw site.error ?? new Error("Blank site was not created");
  const siteId = site.data;
  const childUnits = () =>
    owner
      .from("organisation_units")
      .select("name, unit_type, parent_unit_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("parent_unit_id", siteId)
      .order("name");

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  await selectPlatformActiveSite(page, siteName);

  const workspace = page.getByTestId("leanai-workspace");
  await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
    siteName,
  );
  const readiness = workspace.getByRole("region", {
    name: `Site setup readiness · ${siteName}`,
  });
  await expect(readiness).toBeVisible();
  await expect(
    readiness.getByText(/Next prerequisite: Site structure/i),
  ).toBeVisible();
  await expect(
    readiness
      .getByText("Site structure (site)", { exact: true })
      .locator("..")
      .getByText("Missing", { exact: true }),
  ).toBeVisible();
  await expect(workspace.getByText(/No outstanding setup steps/i)).toHaveCount(
    0,
  );
  await workspace
    .getByRole("button", { name: "Check site setup order" })
    .click();

  await expect(workspace.getByText("Step 1 of 2")).toBeVisible({
    timeout: 45_000,
  });
  await workspace.getByLabel("Your answer").fill("Packing, Oven");
  await workspace.getByRole("button", { name: "Next", exact: true }).click();
  await workspace.getByRole("button", { name: "Area", exact: true }).click();
  await workspace.getByRole("button", { name: "Send answers" }).click();
  const approve = workspace.getByRole("button", { name: "Approve & Create" });
  await expect(approve).toBeEnabled({ timeout: 45_000 });
  await expect(
    workspace.getByText(`Review new areas for ${siteName}`, { exact: true }),
  ).toBeVisible();

  const beforeApproval = await childUnits();
  if (beforeApproval.error) throw beforeApproval.error;
  expect(beforeApproval.data).toEqual([]);

  await approve.click();
  await expect(
    workspace.getByText("Areas created", { exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    workspace.getByRole("link", { name: "Open organisation structure" }),
  ).toHaveAttribute("href", "/platform/settings/structure");
  const created = await childUnits();
  if (created.error) throw created.error;
  expect(created.data).toEqual(
    ["Oven", "Packing"].map((name) => ({
      name,
      unit_type: "area",
      parent_unit_id: siteId,
    })),
  );

  await page.reload();
  await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
    siteName,
  );
  await workspace.getByRole("button", { name: "New conversation" }).click();
  // The rest of the fixture still has no people assigned to the new site.
  await expect(readiness.getByText(/Next prerequisite: People/i)).toBeVisible();
  await expect(
    readiness.getByText(/Next prerequisite: Site structure/i),
  ).toHaveCount(0);
  // A ready site remains eligible for explicit hierarchy expansion.
  for (const name of ["Operations", "Site Support"]) {
    const { error } = await owner.rpc("create_organisation_unit", {
      target_organisation_id: fixture.organisationId,
      target_parent_unit_id: siteId,
      unit_code: "hierarchy-" + name.toLowerCase().replace(" ", "-"),
      unit_name: name,
      unit_type: "department",
    });
    if (error) throw error;
  }
  await page.reload();
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await workspace
    .getByRole("textbox", { name: "Ask LeanAI" })
    .fill("leanai-e2e-hierarchy");
  await workspace.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    workspace.getByText(`Review site structure for ${siteName}`, {
      exact: true,
    }),
  ).toBeVisible({ timeout: 45000 });
  const descendants = (parent: string) =>
    owner
      .from("organisation_units")
      .select("id,name,unit_type,parent_unit_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("parent_unit_id", parent);
  const direct = await descendants(siteId);
  if (direct.error) throw direct.error;
  const operations = direct.data.find((row) => row.name === "Operations");
  expect(operations).toBeTruthy();
  const before = await descendants(operations!.id);
  if (before.error) throw before.error;
  expect(before.data).toEqual([]);
  await workspace.getByRole("button", { name: "Approve & Create" }).click();
  await expect(
    workspace.getByText("Areas created", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  const after = await descendants(operations!.id);
  if (after.error) throw after.error;
  expect(after.data).toEqual([
    {
      id: expect.any(String),
      name: "Mixing",
      unit_type: "area",
      parent_unit_id: operations!.id,
    },
  ]);
  const mixing = after.data[0]!;
  const lines = await descendants(mixing.id);
  if (lines.error) throw lines.error;
  expect(lines.data).toEqual([
    {
      id: expect.any(String),
      name: "Line 1",
      unit_type: "line",
      parent_unit_id: mixing.id,
    },
  ]);
  await expect(
    workspace.getByRole("button", { name: "Approve & Create" }),
  ).toHaveCount(0);

  const updateNames = [
    "Preparation",
    "Production",
    "Primary Packing",
    "Secondary Packing",
    "Warehouse & Logistics",
  ];
  for (const [index, name] of updateNames.entries()) {
    const { error } = await owner.rpc("create_organisation_unit", {
      target_organisation_id: fixture.organisationId,
      target_parent_unit_id: operations!.id,
      unit_code: "update-area-" + index,
      unit_name: name,
      unit_type: "area",
    });
    if (error) throw error;
  }
  await page.reload();
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await workspace
    .getByRole("textbox", { name: "Ask LeanAI" })
    .fill("leanai-e2e-unit-update");
  await workspace.getByRole("button", { name: "Send", exact: true }).click();
  const updateApprove = workspace.getByRole("button", {
    name: "Approve & Update",
  });
  await expect(updateApprove).toBeEnabled({ timeout: 45000 });
  await expect(
    workspace.getByText("Area → Department", { exact: true }),
  ).toHaveCount(5);
  const beforeUpdate = await descendants(operations!.id);
  if (beforeUpdate.error) throw beforeUpdate.error;
  expect(
    beforeUpdate.data
      .filter((r) => updateNames.includes(r.name))
      .every((r) => r.unit_type === "area"),
  ).toBe(true);
  await updateApprove.click();
  await expect(
    workspace.getByText("Site structure updated", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  const afterUpdate = await descendants(operations!.id);
  if (afterUpdate.error) throw afterUpdate.error;
  expect(afterUpdate.data.filter((r) => updateNames.includes(r.name))).toEqual(
    expect.arrayContaining(
      beforeUpdate.data
        .filter((r) => updateNames.includes(r.name))
        .map((r) => ({ ...r, unit_type: "department" })),
    ),
  );
  expect(afterUpdate.data.length).toBe(beforeUpdate.data.length);
  await expect(updateApprove).toHaveCount(0);
});

test("LeanAI publishes starter setup in chat only after explicit approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300_000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const orgId = fixture.organisationId;
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    const { data, error } = await owner.rpc(name, args);
    if (error) throw error;
    return data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  await rpc("ensure_problem_solving_methods_provisioned");
  // CI methodology remains missing so the Step 9 starter can be approved
  // before the categories; only published methodologies count as ready.
  const maturityKey = LEH_OPERATIONAL_EXCELLENCE_STANDARD_KEY;
  const modelId = await rpc("create_maturity_model_draft_from_definition", {
    target_declared_template_key: maturityKey,
    target_definition: buildMaturityQuickStartDefinition(
      requireCanonicalMaturityTemplate(maturityKey),
    ),
  });
  const maturityVersion = await owner
    .from("maturity_model_versions")
    .select("id")
    .eq("model_id", modelId)
    .single();
  if (maturityVersion.error) throw maturityVersion.error;
  await rpc("publish_maturity_model_version", {
    target_model_version_id: maturityVersion.data.id,
  });

  const siteName = "Deserts Deluxe E2E";
  const siteId = await rpc("create_organisation_unit", {
    target_organisation_id: orgId,
    target_parent_unit_id: null,
    unit_code: "deserts-deluxe-e2e",
    unit_name: siteName,
    unit_type: "site",
  });
  const areaIds: string[] = [];
  for (const name of ["Packing", "Oven"]) {
    areaIds.push(
      await rpc("create_organisation_unit", {
        target_organisation_id: orgId,
        target_parent_unit_id: siteId,
        unit_code: `de-starter-${name.toLowerCase()}`,
        unit_name: name,
        unit_type: "area",
      }),
    );
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  await selectPlatformActiveSite(page, siteName);

  const workspace = page.getByTestId("leanai-workspace");
  const readiness = workspace.getByRole("region", {
    name: `Site setup readiness · ${siteName}`,
  });
  const approve = workspace.getByRole("button", { name: "Approve & Create" });
  const reload = async () => {
    await page.reload();
    await expect(workspace.getByTestId("leanai-workspace-scope")).toHaveText(
      siteName,
    );
    await workspace.getByRole("button", { name: "New conversation" }).click();
    await expect(readiness).toBeVisible();
  };
  const ask = async (kind: string) => {
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill(`leanai-e2e-starter ${kind}`);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const records = async (
    table: string,
    nameColumn: string,
    names: string[],
  ) => {
    const { data, error } = await owner
      .from(table)
      .select("*")
      .eq("organisation_id", orgId)
      .in(nameColumn, names);
    if (error) throw error;
    return data;
  };
  const approveSetup = async (
    title: string,
    link: string,
    href: string | RegExp,
  ) => {
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    await approve.click();
    const result = workspace.getByRole("region", { name: title, exact: true });
    await expect(result).toBeVisible({ timeout: 30_000 });
    await expect(result.getByRole("link", { name: link })).toHaveAttribute(
      "href",
      href,
    );
  };
  const noLongerOutstanding = async (label: string) => {
    await reload();
    // The readiness card only lists outstanding steps.
    await expect(readiness.getByText(label, { exact: true })).toHaveCount(0);
  };

  await test.step("Publish the CI methodology starter only after approval", async () => {
    await ask("methodology");
    await workspace
      .getByRole("button", {
        name: "DMAIC: Define, Measure, Analyze, Improve, Control",
        exact: true,
      })
      .click({ timeout: 45000 });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(
      await records("ci_project_methodologies", "code", ["dmaic"]),
    ).toEqual([]);
    await approveSetup(
      "CI methodology published",
      "Open CI methodology",
      /\/platform\/projects\/methodologies\/[a-f0-9-]+$/,
    );
    const rows = await records("ci_project_methodologies", "code", ["dmaic"]);
    expect(rows).toHaveLength(1);
    const version = await owner
      .from("ci_project_methodology_versions")
      .select("id,status,version_number")
      .eq("methodology_id", rows[0].id)
      .single();
    if (version.error) throw version.error;
    expect(version.data).toMatchObject({
      status: "published",
      version_number: 1,
    });
    const phases = await owner
      .from("ci_project_methodology_phases")
      .select("title,phase_key,display_order")
      .eq("methodology_version_id", version.data.id)
      .order("display_order");
    if (phases.error) throw phases.error;
    expect(phases.data).toEqual(
      ["Define", "Measure", "Analyze", "Improve", "Control"].map(
        (title, index) => ({
          title,
          phase_key: `dmaic-${index + 1}`,
          display_order: index + 1,
        }),
      ),
    );
    await reload();
  });

  await test.step("Create only the approved organisation-wide categories", async () => {
    await expect(
      readiness.getByText("CI foundations (organisation)", { exact: true }),
    ).toBeVisible();
    await ask("categories");
    await workspace
      .getByLabel("Your answer")
      .fill("Foundation Safety, Foundation Quality");
    await workspace.getByRole("button", { name: "Send answers" }).click();
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    const names = ["Foundation Quality", "Foundation Safety"];
    expect(await records("suggestion_categories", "name", names)).toEqual([]);
    await approveSetup(
      "Suggestion categories created",
      "Open Suggestion programmes",
      "/platform/suggestions/programmes",
    );
    const rows = await records("suggestion_categories", "name", names);
    expect(rows.map(({ name, status }) => [name, status]).sort()).toEqual(
      names.map((name) => [name, "active"]),
    );
    await noLongerOutstanding("CI foundations (organisation)");
  });

  await test.step("Publish the approved organisation-wide programme", async () => {
    const names = ["E2E Improvement Suggestions"];
    await expect(
      readiness.getByText("Suggestion programme (site)", { exact: true }),
    ).toBeVisible();
    await ask("programme");
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    expect(await records("suggestion_programmes", "name", names)).toEqual([]);
    await approveSetup(
      "Suggestion programme published",
      "Open Suggestion programmes",
      "/platform/suggestions/programmes",
    );
    const rows = await records("suggestion_programmes", "name", names);
    expect(rows).toHaveLength(1);
    const version = await owner
      .from("suggestion_programme_versions")
      .select("lifecycle, review_target_days, applicable_unit_id")
      .eq("programme_id", rows[0].id)
      .single();
    if (version.error) throw version.error;
    expect(version.data).toEqual({
      lifecycle: "published",
      review_target_days: 10,
      applicable_unit_id: null,
    });
    await noLongerOutstanding("Suggestion programme (site)");
  });

  for (const starter of [
    {
      kind: "5s",
      readinessLabel: "5S standards",
      name: "LEH Workplace 5S Standard",
      table: "five_s_standards",
      versions: "five_s_standard_versions",
      applicable: "five_s_standard_applicable_units",
      parent: "standard_id",
      statusTitle: "5S standard published",
      link: "Open 5S standard",
      path: "/platform/5s/standards/",
    },
    {
      kind: "gemba",
      readinessLabel: "Gemba definitions",
      name: "LEH Operational Gemba Walk",
      table: "gemba_definitions",
      versions: "gemba_definition_versions",
      applicable: "gemba_definition_applicable_units",
      parent: "definition_id",
      statusTitle: "Gemba walk definition published",
      link: "Open Gemba definition",
      path: "/platform/gemba/definitions/",
    },
  ]) {
    await test.step(`Publish ${starter.kind} only for the approved site areas`, async () => {
      const label = `${starter.readinessLabel} (site)`;
      await expect(readiness.getByText(label, { exact: true })).toBeVisible();
      await ask(starter.kind);
      await expect(approve).toBeEnabled({ timeout: 45_000 });
      expect(
        await records(starter.table, "display_name", [starter.name]),
      ).toEqual([]);
      await approveSetup(
        starter.statusTitle,
        starter.link,
        new RegExp(`^${starter.path}[a-f0-9-]+$`),
      );
      const rows = await records(starter.table, "display_name", [starter.name]);
      expect(rows).toHaveLength(1);
      const version = await owner
        .from(starter.versions)
        .select("*")
        .eq(starter.parent, rows[0].id)
        .single();
      if (version.error) throw version.error;
      expect(version.data.status).toBe("published");
      if (starter.kind === "5s") {
        expect(version.data).toMatchObject({ target_threshold_percent: 85 });
      }
      const links = await owner
        .from(starter.applicable)
        .select("unit_id")
        .eq(starter.parent, rows[0].id);
      if (links.error) throw links.error;
      expect(links.data.map(({ unit_id }) => unit_id).sort()).toEqual(
        [...areaIds].sort(),
      );
      await expect(
        workspace.getByRole("link", { name: starter.link, exact: true }),
      ).toHaveAttribute("href", `${starter.path}${rows[0].id}`);
      await noLongerOutstanding(label);
    });
  }
  for (const activity of [
    {
      kind: "five-s",
      table: "five_s_audits",
      title: "5S audit started",
      link: "Open 5S audit",
      path: "/platform/5s/audits/",
    },
    {
      kind: "gemba",
      table: "gemba_walks",
      title: "Gemba walk started",
      link: "Open Gemba walk",
      path: "/platform/gemba/walks/",
    },
  ]) {
    await test.step(`Start ${activity.kind} only on approval`, async () => {
      const askStart = async () => {
        await workspace
          .getByRole("textbox", { name: "Ask LeanAI" })
          .fill(`leanai-e2e-step11 ${activity.kind}`);
        await workspace
          .getByRole("button", { name: "Send", exact: true })
          .click();
        await workspace
          .getByRole("button", { name: "Packing", exact: true })
          .click({ timeout: 45000 });
        await expect(approve).toBeEnabled({ timeout: 45000 });
      };
      await askStart();
      expect(await records(activity.table, "unit_id", [areaIds[0]!])).toEqual(
        [],
      );
      await approveSetup(
        activity.title,
        activity.link,
        new RegExp(`^${activity.path}[a-f0-9-]+$`),
      );
      const rows = await records(activity.table, "unit_id", [areaIds[0]!]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: "in_progress",
        site_unit_id: siteId,
      });
      await reload();
      if (activity.kind === "gemba") {
        await askStart();
        await approveSetup(
          activity.title,
          activity.link,
          `${activity.path}${rows[0].id}`,
        );
        expect(
          await records(activity.table, "unit_id", [areaIds[0]!]),
        ).toHaveLength(1);
        await reload();
      }
    });
  }
});

test("LeanAI Step 6B creates starters and a site invitation only on approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300_000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const orgId = fixture.organisationId;
  const email = `leanai-6b-${randomUUID()}@example.test`;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const siteName = "Deserts Deluxe 6B E2E";
  const siteId = await rpc("create_organisation_unit", {
    target_organisation_id: orgId,
    target_parent_unit_id: null,
    unit_code: "deserts-deluxe-6b",
    unit_name: siteName,
    unit_type: "site",
  });
  for (const name of ["Packing", "Oven"]) {
    await rpc("create_organisation_unit", {
      target_organisation_id: orgId,
      target_parent_unit_id: siteId,
      unit_code: `deserts-6b-${name.toLowerCase()}`,
      unit_name: name,
      unit_type: "area",
    });
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  await selectPlatformActiveSite(page, siteName);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  await expect(scope).toHaveText(siteName);
  const approve = workspace.getByRole("button", { name: "Approve & Create" });
  async function ask(kind: string) {
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill(`leanai-e2e-6b ${kind}`);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
    await expect(approve).toBeEnabled({ timeout: 45_000 });
  }
  async function records(table: string) {
    const result = await owner
      .from(table)
      .select("*")
      .eq("organisation_id", orgId);
    if (result.error) throw result.error;
    return result.data;
  }
  async function complete(
    title: string | RegExp,
    link: string,
    href: string | RegExp,
  ) {
    await approve.click();
    const region = workspace.getByRole("region", { name: title, exact: true });
    await expect(region).toBeVisible({ timeout: 40_000 });
    await expect(region.getByRole("link", { name: link })).toHaveAttribute(
      "href",
      href,
    );
  }
  async function reload() {
    await page.reload();
    await expect(scope).toHaveText(siteName);
    await workspace.getByRole("button", { name: "New conversation" }).click();
  }

  await test.step("Publish the canonical maturity framework on approval", async () => {
    await ask("maturity");
    expect(await records("maturity_models")).toEqual([]);
    await complete(
      "Maturity framework published",
      "Open Maturity framework",
      /^\/platform\/maturity\/models\/[a-f0-9-]+$/,
    );
    const models = await records("maturity_models");
    expect(models).toHaveLength(1);
    expect(models[0].display_name).toBe("LEH Operational Excellence Standard");
    expect(await records("maturity_model_versions")).toEqual([
      expect.objectContaining({ model_id: models[0].id, status: "published" }),
    ]);
    await reload();
  });
  await test.step("Start the site Maturity assessment only on approval", async () => {
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill("leanai-e2e-step10 assessment formal");
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
    await workspace
      .getByRole("button", { name: "Formal assessment", exact: true })
      .click({ timeout: 45_000 });
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    expect(await records("maturity_assessments")).toEqual([]);
    await complete(
      "Maturity assessment started",
      "Open Maturity assessment",
      /^\/platform\/maturity\/assessments\/[a-f0-9-]+$/,
    );
    expect(await records("maturity_assessments")).toEqual([
      expect.objectContaining({
        unit_id: siteId,
        site_unit_id: siteId,
        assessment_type: "formal",
        assessment_scope_type: "site",
        status: "in_progress",
      }),
    ]);
    await expect(approve).toHaveCount(0);
    await reload();
  });
  await test.step("Save the Skills starter as a draft on approval", async () => {
    await ask("skills");
    expect(await records("skill_setup_bundles")).toEqual([]);
    expect(await records("skills")).toEqual([]);
    await complete(
      "Skills starter draft saved",
      "Open Skills setup draft",
      /^\/platform\/skills\/setup\/drafts\/[a-f0-9-]+$/,
    );
    expect(await records("skill_setup_bundles")).toEqual([
      expect.objectContaining({
        status: "draft",
        template_key: "leh-general-manufacturing-skills",
      }),
    ]);
    const skills = await records("skills");
    expect(skills.length).toBeGreaterThan(0);
    expect(skills.every(({ status }) => status === "draft")).toBe(true);
    await expect(
      workspace.getByText(/Publishing requires at least one role requirement/),
    ).toBeVisible();
    expect(await records("skill_requirements")).toEqual([]);
    await reload();
  });
  await test.step("Publish Training after Skills on approval", async () => {
    await ask("training");
    expect(await records("training_setup_bundles")).toEqual([]);
    expect(await records("training_course_versions")).toEqual([]);
    await complete(
      "Training starter published",
      "Open Training setup draft",
      /^\/platform\/training\/setup\/drafts\/[a-f0-9-]+$/,
    );
    expect(await records("training_setup_bundles")).toEqual([
      expect.objectContaining({
        status: "published",
        template_key: "leh-manufacturing-training-starter",
      }),
    ]);
    const versions = await records("training_course_versions");
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.every(({ status }) => status === "published")).toBe(true);
    await reload();
  });
  await test.step("Issue exactly one invitation with only site-scoped grants", async () => {
    const byEmail = async () => {
      const result = await owner
        .from("organisation_invitations")
        .select("id,status")
        .eq("organisation_id", orgId)
        .eq("canonical_recipient", email);
      if (result.error) throw result.error;
      return result.data;
    };
    await ask(`people ${email}`);
    expect(await byEmail()).toEqual([]);
    await complete(
      /^Invitation (sent|created)$/,
      "Open people settings",
      "/platform/settings/people",
    );
    const invitations = await byEmail();
    expect(invitations).toEqual([
      expect.objectContaining({ status: "pending" }),
    ]);
    const result = await owner
      .from("organisation_invitation_grants")
      .select("scope_type,scope_unit_id")
      .eq("organisation_id", orgId)
      .eq("invitation_id", invitations[0]!.id);
    if (result.error) throw result.error;
    expect(result.data).toEqual(
      Array.from({ length: 2 }, () => ({
        scope_type: "unit_subtree",
        scope_unit_id: siteId,
      })),
    );
    expect(await page.content()).not.toContain("/invitations/");
    expect(await workspace.innerText()).not.toContain("/invitations/");
  });
});

test("LeanAI analyses temporary shop-floor attachments and creates approved Suggestion and Problem Solving drafts", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(180_000);
  const databaseUrl = new URL(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
  );
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(databaseUrl.hostname);

  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const settings = await owner.rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: true,
  });
  if (settings.error) throw settings.error;
  const programme = await owner.rpc("create_suggestion_programme_draft", {
    target_code: "leanai-packing-ideas",
    target_name: "LeanAI packing ideas",
  });
  if (programme.error) throw programme.error;
  const version = await owner
    .from("suggestion_programme_versions")
    .select("id")
    .eq("programme_id", programme.data)
    .eq("version_number", 1)
    .single();
  if (version.error) throw version.error;
  const published = await owner.rpc("publish_suggestion_programme_version", {
    target_programme_version_id: version.data.id,
  });
  if (published.error) throw published.error;
  const category = await owner.rpc("create_suggestion_category", {
    target_code: "leanai-packing-safety",
    target_name: "LeanAI packing safety",
  });
  if (category.error) throw category.error;

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName) {
    await selectPlatformActiveSite(page, fixture.siteName);
  }
  await expect(scope).toHaveText(fixture.siteName);
  const paperclip = workspace.getByRole("button", { name: "Attach context" });
  const attached = workspace.getByRole("list", { name: "Attached files" });
  async function chooseFiles(input: Parameters<FileChooser["setFiles"]>[0]) {
    // The actual picker proves the React handler is live, unlike injecting
    // files into an SSR input before its change handler is hydrated.
    let chooser: FileChooser | undefined;
    await expect(async () => {
      [chooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 2_000 }),
        paperclip.click({ timeout: 2_000 }),
      ]);
    }).toPass({ timeout: 15_000 });
    await chooser!.setFiles(input);
  }
  const textbox = workspace.getByRole("textbox", { name: "Ask LeanAI" });
  const send = workspace.getByRole("button", { name: "Send", exact: true });
  const messages = workspace
    .getByRole("list", { name: "Messages" })
    .getByRole("listitem");
  const endpoint = "/api/leanai/workspace-turn";
  const png = "tests/fixtures/maturity-evidence/sample.png";
  const csvMarker = "private-row-step-seven-24";
  const queryLocalFixture = (input: string) =>
    execFileSync(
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
        `fixture_org=${fixture.organisationId}`,
      ],
      {
        encoding: "utf8",
        input,
      },
    ).trim();
  const getRuns = () =>
    Number(
      queryLocalFixture(
        "select count(*) from public.ai_runs where organisation_id = :'fixture_org'::uuid;",
      ),
    );
  const countSuggestions = async () => {
    const result = await owner
      .from("improvement_suggestions")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", fixture.organisationId);
    if (result.error || result.count == null) {
      throw result.error ?? new Error("No suggestion count");
    }
    return result.count;
  };

  await test.step("Accept the PNG and CSV in the workspace multipart turn", async () => {
    await chooseFiles([
      { name: "sample.png", mimeType: "image/png", buffer: readFileSync(png) },
      {
        name: "defects.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(`defect,count\n${csvMarker},12\n`),
      },
    ]);
    await expect(attached.getByText(/sample\.(png|jpe?g)/)).toBeVisible();
    await expect(attached.getByText("defects.csv")).toBeVisible();
    await textbox.fill("leanai-e2e-attach describe");
    const [response] = await Promise.all([
      page.waitForResponse(
        (reply) =>
          new URL(reply.url()).pathname === endpoint &&
          reply.request().method() === "POST",
        { timeout: 50_000 },
      ),
      send.click(),
    ]);
    expect(response.status()).toBe(200);
    await expect(
      workspace.getByText(
        /Attachments received:.*sample\.(png|jpe?g) \(image\).*defects\.csv \(text/,
      ),
    ).toBeVisible({ timeout: 45_000 });
    const storedUser = queryLocalFixture(`
      select content from public.ai_messages
      where organisation_id = :'fixture_org'::uuid and role = 'user'
      order by created_at desc limit 1;
    `);
    expect(storedUser).toMatch(
      /^leanai-e2e-attach describe\n+\[Attached:.*defects\.csv.*\]$/,
    );
    expect(storedUser).not.toContain(csvMarker);
    expect(storedUser).not.toContain("base64,");
    const storedAssistant = queryLocalFixture(`
      select content from public.ai_messages
      where organisation_id = :'fixture_org'::uuid
        and role = 'assistant' and structured_payload is null
      order by created_at desc limit 1;
    `);
    expect(storedAssistant).toBe(
      "Attachments were reviewed for that turn. The analysis is not saved.",
    );
    await expect(messages).toHaveCount(2);
    await expect(
      workspace.getByText(/\[Attached:.*defects\.csv/),
    ).toBeVisible();
    await expect(workspace.getByText(csvMarker, { exact: false })).toHaveCount(
      0,
    );
  });

  await test.step("Draft from a photo and write the suggestion only after approval", async () => {
    const before = await countSuggestions();
    await chooseFiles(png);
    await expect(attached.getByText(/sample\.(png|jpe?g)/)).toBeVisible();
    await textbox.fill("leanai-e2e-attach suggestion");
    await send.click();
    const approve = workspace.getByRole("button", { name: "Approve & Create" });
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    await expect(
      workspace.getByText(/Nothing is saved until you click Approve & Create/),
    ).toBeVisible();
    expect(await countSuggestions()).toBe(before);
    await approve.click();
    const link = workspace
      .getByRole("region", { name: "Suggestion submitted" })
      .getByRole("link", { name: "Open suggestion" });
    await expect(link).toHaveAttribute(
      "href",
      /\/platform\/suggestions\/[0-9a-f-]+$/i,
      { timeout: 30_000 },
    );
    expect(await countSuggestions()).toBe(before + 1);
    const href = await link.getAttribute("href");
    const saved = await owner
      .from("improvement_suggestions")
      .select("title, programme_version_id, category_id, submitted_at")
      .eq("id", href!.split("/").at(-1))
      .single();
    if (saved.error) throw saved.error;
    expect(saved.data).toMatchObject({
      title: "Improve packing label durability",
      programme_version_id: version.data.id,
      category_id: category.data,
      submitted_at: expect.any(String),
    });
  });

  await test.step("Create a Problem Solving draft from a photo only after approval, without evidence", async () => {
    const title = "Step 9 photo packing defect";
    const before = await owner
      .from("problem_solving_cases")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", fixture.organisationId)
      .eq("title", title);
    expect(before.error).toBeNull();
    expect(before.count).toBe(0);

    await chooseFiles(png);
    await expect(attached.getByText(/sample\.(png|jpe?g)/)).toBeVisible();
    await textbox.fill("leanai-e2e-attach case");
    await send.click();
    const approve = workspace.getByRole("button", { name: "Approve & Create" });
    await expect(approve).toBeEnabled({ timeout: 45_000 });
    await expect(workspace.getByText(/not saved as evidence/)).toBeVisible();
    const unapproved = await owner
      .from("problem_solving_cases")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", fixture.organisationId)
      .eq("title", title);
    expect(unapproved.error).toBeNull();
    expect(unapproved.count).toBe(0);

    await approve.click();
    const link = workspace.getByRole("link", {
      name: "Open Problem Solving case",
      exact: true,
    });
    await expect(link).toHaveAttribute(
      "href",
      /\/platform\/problem-solving\/[a-f0-9-]+$/,
      { timeout: 30_000 },
    );
    const href = await link.getAttribute("href");
    const saved = await owner
      .from("problem_solving_cases")
      .select("id,title,status,priority")
      .eq("id", href!.split("/").at(-1))
      .single();
    if (saved.error) throw saved.error;
    expect(saved.data).toMatchObject({
      title,
      status: "draft",
      priority: "high",
    });
    const evidence = await owner
      .from("problem_solving_evidence_links")
      .select("id", { count: "exact", head: true })
      .eq("problem_solving_case_id", saved.data.id);
    expect(evidence.error).toBeNull();
    expect(evidence.count).toBe(0);
    const storedAssistant = queryLocalFixture(`
      select content from public.ai_messages
      where organisation_id = :'fixture_org'::uuid and role = 'assistant'
      order by created_at desc limit 1;
    `);
    expect(storedAssistant).toBe(
      "Attachments were reviewed for that turn. The analysis is not saved.",
    );
  });

  await test.step("Reject unsupported and oversized files without a run or assistant reply", async () => {
    const before = getRuns();
    const beforeMessages = await messages.count();
    await chooseFiles({
      name: "report.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4"),
    });
    await expect(
      workspace.getByText(/not supported|unsupported/i),
    ).toBeVisible();
    await chooseFiles({
      name: "huge.png",
      mimeType: "image/png",
      // Deliberately undecodable, so the original cannot be resized.
      buffer: Buffer.alloc(1_600_000),
    });
    await expect(
      workspace.getByText(/1\.5\s*M[Bb]|too large|file size/i),
    ).toBeVisible();
    // Exercise backend limits directly too; client validation is not the trust boundary.
    const result = await page.evaluate(
      async ({ endpoint, oversized }) => {
        const form = new FormData();
        form.append(
          "payload",
          JSON.stringify({
            pathname: "/platform/leanai",
            message: "leanai-e2e-attach describe",
          }),
        );
        form.append(
          "files",
          new File([new Uint8Array(oversized)], "huge.png", {
            type: "image/png",
          }),
        );
        const response = await fetch(endpoint, { method: "POST", body: form });
        return response.json();
      },
      { endpoint, oversized: 1_600_000 },
    );
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringMatching(/1\.5\s*M[Bb]|too large|file size/i),
    });
    await expect(messages).toHaveCount(beforeMessages);
    expect(getRuns()).toBe(before);
  });
});

test("LeanAI creates Problem Solving and CI Project drafts only on approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(360_000);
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
  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const memberId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find((m) => m.organisation_id === fixture.organisationId)?.membership_id;
  expect(memberId).toBeTruthy();
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  for (const kind of ["case", "project"] as const) {
    await ask("leanai-e2e-step8 " + kind);
    await workspace
      .getByRole("button", { name: "High", exact: true })
      .click({ timeout: 45000 });
    const approve = workspace.getByRole("button", { name: "Approve & Create" });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    const table = kind === "case" ? "problem_solving_cases" : "ci_projects";
    const title =
      kind === "case"
        ? "Step 8 packing defect"
        : "Step 8 reduce packing rework";
    const before = await owner
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", fixture.organisationId)
      .eq("title", title);
    expect(before.error).toBeNull();
    expect(before.count).toBe(0);
    await approve.click();
    const label =
      kind === "case" ? "Open Problem Solving case" : "Open CI Project";
    const link = workspace.getByRole("link", { name: label, exact: true });
    await expect(link).toHaveAttribute(
      "href",
      kind === "case"
        ? /\/platform\/problem-solving\/[a-f0-9-]+$/
        : /\/platform\/projects\/[a-f0-9-]+$/,
      { timeout: 30000 },
    );
    if (kind === "case") {
      const created = await owner
        .from("problem_solving_cases")
        .select("id,status,organisation_unit_id,owner_membership_id,priority")
        .eq("organisation_id", fixture.organisationId)
        .eq("title", title)
        .single();
      if (created.error) throw created.error;
      expect(created.data).toMatchObject({
        status: "draft",
        organisation_unit_id: site.data.id,
        owner_membership_id: memberId,
        priority: "high",
      });
    } else {
      const created = await owner
        .from("ci_projects")
        .select("id,status,unit_id,priority")
        .eq("organisation_id", fixture.organisationId)
        .eq("title", title)
        .single();
      if (created.error) throw created.error;
      expect(created.data).toMatchObject({
        status: "draft",
        unit_id: site.data.id,
        priority: "high",
      });
      const assignment = await owner
        .from("ci_project_team_assignments")
        .select("membership_id")
        .eq("project_id", created.data.id)
        .eq("team_role", "owner")
        .is("valid_to", null)
        .single();
      if (assignment.error) throw assignment.error;
      expect(assignment.data.membership_id).toBe(memberId);
    }
  }
  await test.step("Add proposed containment to the created case only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,updated_at")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error) throw ps.error;
    const description = "Quarantine the affected batch";
    const readContainments = async () => {
      const result = await owner
        .from("problem_solving_containments")
        .select("id,description,rationale,status,created_by_membership_id")
        .eq("problem_solving_case_id", ps.data.id);
      if (result.error) throw result.error;
      return result.data;
    };
    await ask("leanai-e2e-problem-solving-create-containment");
    await expect(
      workspace
        .getByText("Which Problem Solving case is this containment for?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-containment target: Step 8 packing defect",
    );
    await expect(
      workspace
        .getByText("What containment should be added?", { exact: true })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-containment target: Step 8 packing defect description: " +
        description,
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readContainments()).toEqual([]);
    await approve.click();
    const created = workspace.getByRole("region", {
      name: "Containment added",
    });
    await expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + ps.data.id, {
      timeout: 30000,
    });
    const saved = await readContainments();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      description,
      rationale: null,
      status: "proposed",
      created_by_membership_id: memberId,
    });
    await expect(approve).toHaveCount(0);
    expect(await readContainments()).toEqual(saved);
    const after = await owner
      .from("problem_solving_cases")
      .select("status,updated_at")
      .eq("id", ps.data.id)
      .single();
    expect(after.error).toBeNull();
    expect(after.data).toMatchObject({
      status: ps.data.status,
      updated_at: ps.data.updated_at,
    });
  });
  await test.step("Add unverified current condition item to the created case only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,updated_at")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error) throw ps.error;
    const statement = "Filler seal leaks during start-up";
    const readItems = async () => {
      const result = await owner
        .from("problem_solving_current_condition_items")
        .select(
          "id,statement,category,status,created_by_membership_id,verified_at,supersedes_item_id",
        )
        .eq("case_id", ps.data.id);
      if (result.error) throw result.error;
      return result.data;
    };
    await ask("leanai-e2e-problem-solving-create-current-condition-item");
    await expect(
      workspace
        .getByText(
          "Which Problem Solving case is this current condition item for?",
          {
            exact: true,
          },
        )
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-current-condition-item target: Step 8 packing defect",
    );
    await expect(
      workspace
        .getByText("Which current condition category?", { exact: true })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-current-condition-item target: Step 8 packing defect category: observation",
    );
    await expect(
      workspace
        .getByText("What current condition statement should be added?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-current-condition-item target: Step 8 packing defect category: observation statement: " +
        statement,
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readItems()).toEqual([]);
    await approve.click();
    const created = workspace.getByRole("region", {
      name: "Current condition item added",
    });
    await expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + ps.data.id, {
      timeout: 30000,
    });
    const saved = await readItems();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      statement,
      category: "observation",
      status: "active",
      created_by_membership_id: memberId,
      verified_at: null,
      supersedes_item_id: null,
    });
    await expect(approve).toHaveCount(0);
    expect(await readItems()).toEqual(saved);
    const after = await owner
      .from("problem_solving_cases")
      .select("status,updated_at")
      .eq("id", ps.data.id)
      .single();
    expect(after.error).toBeNull();
    expect(after.data).toMatchObject({
      status: ps.data.status,
      updated_at: ps.data.updated_at,
    });
  });
  await test.step("Add proposed hypothesis to the created case only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,updated_at")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error) throw ps.error;
    const statement = "Worn seal may cause leakage";
    const readItems = async () => {
      const result = await owner
        .from("problem_solving_hypotheses")
        .select(
          "id,statement,category,status,created_by_membership_id,verified_at,parent_hypothesis_id,rationale",
        )
        .eq("problem_solving_case_id", ps.data.id);
      if (result.error) throw result.error;
      return result.data;
    };
    await ask("leanai-e2e-problem-solving-create-hypothesis");
    await expect(
      workspace
        .getByText("Which Problem Solving case is this hypothesis for?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-hypothesis target: Step 8 packing defect",
    );
    await expect(
      workspace
        .getByText("What hypothesis statement should be added?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-hypothesis target: Step 8 packing defect statement: " +
        statement,
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readItems()).toEqual([]);
    await approve.click();
    const created = workspace.getByRole("region", {
      name: "Hypothesis added",
    });
    await expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + ps.data.id, {
      timeout: 30000,
    });
    const saved = await readItems();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      statement,
      category: null,
      rationale: null,
      status: "proposed",
      created_by_membership_id: memberId,
      verified_at: null,
      parent_hypothesis_id: null,
    });
    await expect(approve).toHaveCount(0);
    expect(await readItems()).toEqual(saved);
    const after = await owner
      .from("problem_solving_cases")
      .select("status,updated_at")
      .eq("id", ps.data.id)
      .single();
    expect(after.error).toBeNull();
    expect(after.data).toMatchObject({
      status: ps.data.status,
      updated_at: ps.data.updated_at,
    });
  });
  await test.step("Activate a separate draft case only after approval", async () => {
    const provision = await owner.rpc(
      "ensure_problem_solving_methods_provisioned",
    );
    if (provision.error) throw provision.error;
    const version = await owner
      .from("problem_solving_method_versions")
      .select("id,method_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("status", "published")
      .order("id")
      .limit(1)
      .single();
    if (version.error) throw version.error;
    const method = await owner
      .from("problem_solving_methods")
      .select("name")
      .eq("id", version.data.method_id)
      .single();
    if (method.error) throw method.error;
    const first = await owner
      .from("problem_solving_method_stages")
      .select("id,title")
      .eq("method_version_id", version.data.id)
      .order("display_order")
      .limit(1)
      .single();
    if (first.error) throw first.error;
    const title = "Step 27 activation fixture";
    const draft = await owner.rpc("create_problem_solving_case_draft", {
      target_title: title,
      target_organisation_unit_id: site.data.id,
      target_method_version_id: version.data.id,
    });
    if (draft.error) throw draft.error;
    const read = async () => {
      const result = await owner
        .from("problem_solving_cases")
        .select("status,method_version_id,current_method_stage_id,activated_at")
        .eq("id", draft.data)
        .single();
      if (result.error) throw result.error;
      return result.data;
    };
    await ask("leanai-e2e-problem-solving-activate target: " + title);
    await expect(
      workspace
        .getByText("Which Problem Solving method should this case use?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-activate target: " +
        title +
        " method: " +
        method.data.name,
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Update",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect((await read()).status).toBe("draft");
    await approve.click();
    const card = workspace.getByRole("region", { name: "Case activated" });
    await expect(
      card.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + draft.data, {
      timeout: 30000,
    });
    expect(await read()).toMatchObject({
      status: "active",
      method_version_id: version.data.id,
      current_method_stage_id: first.data.id,
      activated_at: expect.any(String),
    });
    await expect(approve).toHaveCount(0);
  });
  await test.step("Reject draft countermeasure then add proposed countermeasure to the activated case only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,method_version_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error) throw ps.error;
    const title = "Replace the worn seal";
    const readItems = async () => {
      const result = await owner
        .from("problem_solving_countermeasures")
        .select(
          "id,title,description,rationale,status,proposed_by_membership_id",
        )
        .eq("problem_solving_case_id", ps.data.id);
      if (result.error) throw result.error;
      return result.data;
    };
    await ask(
      "leanai-e2e-problem-solving-create-countermeasure target: Step 8 packing defect title: " +
        title,
    );
    await expect(
      workspace
        .getByText(
          /Only an active Problem Solving case can accept countermeasures/,
        )
        .last(),
    ).toBeVisible({ timeout: 45000 });
    expect(await readItems()).toEqual([]);
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toHaveCount(0);
    // Explicit fixture activation via product RPC, not chat, to exercise the
    // active-only gate. This is the disposable E2E database.
    if (!ps.data.method_version_id) {
      const provision = await owner.rpc(
        "ensure_problem_solving_methods_provisioned",
      );
      if (provision.error) throw provision.error;
    }
    let methods = owner
      .from("problem_solving_method_versions")
      .select("method_id")
      .eq("organisation_id", fixture.organisationId);
    methods = ps.data.method_version_id
      ? methods.eq("id", ps.data.method_version_id)
      : methods.eq("status", "published");
    const method = await methods.order("id").limit(1).single();
    if (method.error) throw method.error;
    const activation = await owner.rpc("activate_problem_solving_case", {
      target_case_id: ps.data.id,
      target_method_id: method.data.method_id,
    });
    if (activation.error) throw activation.error;
    expect(activation.data).toBe(true);
    const before = await owner
      .from("problem_solving_cases")
      .select("status,updated_at,current_method_stage_id")
      .eq("id", ps.data.id)
      .single();
    if (before.error) throw before.error;
    expect(before.data.status).toBe("active");
    await ask("leanai-e2e-problem-solving-create-countermeasure");
    await expect(
      workspace
        .getByText("Which Problem Solving case is this countermeasure for?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-countermeasure target: Step 8 packing defect",
    );
    await expect(
      workspace
        .getByText("What countermeasure title should be added?", {
          exact: true,
        })
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await ask(
      "leanai-e2e-problem-solving-create-countermeasure target: Step 8 packing defect title: " +
        title,
    );
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readItems()).toEqual([]);
    await approve.click();
    const created = workspace.getByRole("region", {
      name: "Countermeasure added",
    });
    await expect(
      created.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + ps.data.id, {
      timeout: 30000,
    });
    const saved = await readItems();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      title,
      description: null,
      rationale: null,
      status: "proposed",
      proposed_by_membership_id: memberId,
    });
    await expect(approve).toHaveCount(0);
    expect(await readItems()).toEqual(saved);
    const after = await owner
      .from("problem_solving_cases")
      .select("status,updated_at,current_method_stage_id")
      .eq("id", ps.data.id)
      .single();
    expect(after.error).toBeNull();
    expect(after.data).toEqual(before.data);
  });
  await test.step("Move an active case stage only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,method_version_id,current_method_stage_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error || !ps.data.method_version_id)
      throw Error("Missing pinned case");
    const stages = await owner
      .from("problem_solving_method_stages")
      .select("id,title")
      .eq("method_version_id", ps.data.method_version_id)
      .order("display_order");
    if (stages.error) throw stages.error;
    const next = stages.data.find(
      (r) => r.id !== ps.data.current_method_stage_id,
    );
    if (!next) throw Error("Missing second stage");
    await ask(
      "leanai-e2e-problem-solving-move-stage target: Step 8 packing defect stage: " +
        next.title,
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Update",
      exact: true,
    });
    await expect(approve).toBeVisible();
    const before = await owner
      .from("problem_solving_cases")
      .select("current_method_stage_id")
      .eq("id", ps.data.id)
      .single();
    expect(before.data?.current_method_stage_id).toEqual(
      ps.data.current_method_stage_id,
    );
    await approve.click();
    await expect(
      workspace.getByRole("region", { name: "Stage moved" }),
    ).toBeVisible();
    const after = await owner
      .from("problem_solving_cases")
      .select("current_method_stage_id,status")
      .eq("id", ps.data.id)
      .single();
    expect(after.data).toEqual({
      current_method_stage_id: next.id,
      status: "active",
    });
    await expect(approve).toHaveCount(0);
  });
  await test.step("Create a linked Problem Solving action only after approval", async () => {
    const ps = await owner
      .from("problem_solving_cases")
      .select("id,status,current_method_stage_id")
      .eq("organisation_id", fixture.organisationId)
      .eq("title", "Step 8 packing defect")
      .single();
    if (ps.error) throw ps.error;
    const parent = await owner
      .from("problem_solving_countermeasures")
      .select("id,title")
      .eq("problem_solving_case_id", ps.data.id)
      .eq("title", "Replace the worn seal")
      .single();
    if (parent.error) throw parent.error;
    const readLinks = async () => {
      const r = await owner
        .from("problem_solving_action_context")
        .select(
          "action_id,context_role,countermeasure_id,containment_id,sustainment_item_id",
        )
        .eq("problem_solving_case_id", ps.data.id);
      if (r.error) throw r.error;
      return r.data;
    };
    const before = await readLinks();
    await ask(
      "leanai-e2e-problem-solving-create-action target: Step 8 packing defect role: countermeasure item: Replace the worn seal title: Arrange seal replacement",
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readLinks()).toEqual(before);
    await approve.click();
    await expect(
      workspace.getByRole("region", { name: "Problem Solving action created" }),
    ).toBeVisible({ timeout: 30000 });
    const after = await readLinks();
    expect(after).toHaveLength(before.length + 1);
    const link = after.find(
      (x) => !before.some((y) => x.action_id === y.action_id),
    )!;
    expect(link).toMatchObject({
      context_role: "countermeasure",
      countermeasure_id: parent.data.id,
      containment_id: null,
      sustainment_item_id: null,
    });
    const action = await owner
      .from("actions")
      .select("title,priority")
      .eq("id", link.action_id)
      .single();
    expect(action.data).toMatchObject({
      title: "Arrange seal replacement",
      priority: "normal",
    });
    await expect(approve).toHaveCount(0);
  });
});

test("LeanAI plans, completes and cancels hypothesis tests only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(180_000);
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
  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const memberId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find((m) => m.organisation_id === fixture.organisationId)?.membership_id;
  expect(memberId).toBeTruthy();
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const caseTitle = "Step 28 seal leak";
  const draft = await owner.rpc("create_problem_solving_case_draft", {
    target_title: caseTitle,
    target_organisation_unit_id: site.data.id,
  });
  if (draft.error) throw draft.error;
  const caseId = draft.data;
  const statement = "Seal wear increases leakage";
  const otherStatement = "Incorrect torque causes leakage";
  const hypothesis = await owner.rpc("create_hypothesis", {
    target_problem_solving_case_id: caseId,
    target_statement: statement,
  });
  if (hypothesis.error) throw hypothesis.error;
  const other = await owner.rpc("create_hypothesis", {
    target_problem_solving_case_id: caseId,
    target_statement: otherStatement,
  });
  if (other.error) throw other.error;
  const cancelQuestion = "Does adjusting torque prevent leakage?";
  const seededPending = await owner.rpc("create_hypothesis_test", {
    target_hypothesis_id: other.data,
    target_test_question: cancelQuestion,
    target_expected_result: "No leakage at correct torque",
    target_method: "Compare torque settings",
  });
  if (seededPending.error) throw seededPending.error;
  const readTests = async () => {
    const result = await owner
      .from("problem_solving_hypothesis_tests")
      .select(
        "id,hypothesis_id,problem_solving_case_id,test_question,expected_result,method,owner_membership_id,created_by_membership_id,planned_date,completed_date,completed_by_membership_id,actual_result,conclusion,cancelled_at,cancelled_by_membership_id,cancelled_reason,voided_at",
      )
      .eq("organisation_id", fixture.organisationId)
      .eq("problem_solving_case_id", caseId)
      .order("id");
    if (result.error) throw result.error;
    return result.data;
  };
  const readHypothesis = async (id: string) => {
    const result = await owner
      .from("problem_solving_hypotheses")
      .select("status")
      .eq("id", id)
      .single();
    if (result.error) throw result.error;
    return result.data.status;
  };
  const readCase = async () => {
    const result = await owner
      .from("problem_solving_cases")
      .select("status,current_method_stage_id")
      .eq("id", caseId)
      .single();
    if (result.error) throw result.error;
    return result.data;
  };
  const caseBefore = await readCase();
  expect(caseBefore.status).toBe("draft");
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const question = "Does replacing the seal stop leakage?";
  const expectedResult = "Leakage stops";
  const method = "Observe ten starts";
  const actualResult = "No leakage observed in ten starts";
  const cancellationReason = "Torque equipment unavailable";
  let createdId: string;
  await test.step("Plan one test after approval without changing the other pending test", async () => {
    const before = await readTests();
    expect(before).toHaveLength(1);
    expect(await readHypothesis(hypothesis.data)).toBe("proposed");
    await ask(
      `Create hypothesis test on ${caseTitle} for ${statement}; test: ${question}; expected: ${expectedResult}; method: ${method}.\n` +
        "leanai-e2e-ps-hypothesis-test-create " +
        [caseTitle, statement, question, expectedResult, method].join("|"),
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Create",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readTests()).toEqual(before);
    expect(await readHypothesis(hypothesis.data)).toBe("proposed");
    await approve.click();
    const card = workspace.getByRole("region", {
      name: "Hypothesis test created",
    });
    await expect(
      card.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + caseId, {
      timeout: 30000,
    });
    const after = await readTests();
    expect(after).toHaveLength(2);
    const created = after.find((row) => row.hypothesis_id === hypothesis.data);
    expect(created).toBeTruthy();
    createdId = created!.id;
    expect(created).toMatchObject({
      hypothesis_id: hypothesis.data,
      problem_solving_case_id: caseId,
      test_question: question,
      expected_result: expectedResult,
      method,
      owner_membership_id: memberId,
      created_by_membership_id: memberId,
      planned_date: null,
      completed_date: null,
      cancelled_at: null,
      voided_at: null,
    });
    expect(await readHypothesis(hypothesis.data)).toBe("testing");
    expect(after.find((row) => row.id === seededPending.data)).toEqual(
      before[0],
    );
    await expect(approve).toHaveCount(0);
    expect(await readTests()).toEqual(after);
  });

  await test.step("Record the result of only the selected pending test", async () => {
    const before = await readTests();
    await ask(
      `Complete hypothesis test on ${caseTitle} for ${statement}; test: ${question}; result: ${actualResult}; conclusion: supports.\n` +
        "leanai-e2e-ps-hypothesis-test-complete " +
        [caseTitle, statement, question, actualResult, "supports"].join("|"),
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Update",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readTests()).toEqual(before);
    await approve.click();
    const card = workspace.getByRole("region", {
      name: "Hypothesis test completed",
    });
    await expect(
      card.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + caseId, {
      timeout: 30000,
    });
    const after = await readTests();
    expect(after).toHaveLength(2);
    expect(after.find((row) => row.id === createdId)).toMatchObject({
      actual_result: actualResult,
      conclusion: "supports",
      completed_date: expect.any(String),
      completed_by_membership_id: memberId,
      cancelled_at: null,
      voided_at: null,
    });
    expect(after.find((row) => row.id === seededPending.data)).toEqual(
      before.find((row) => row.id === seededPending.data),
    );
    expect(await readHypothesis(hypothesis.data)).toBe("testing");
    await expect(approve).toHaveCount(0);
    expect(await readTests()).toEqual(after);
  });

  await test.step("Cancel the other pending test without deleting or completing it", async () => {
    const before = await readTests();
    await ask(
      `Cancel hypothesis test on ${caseTitle} for ${otherStatement}; test: ${cancelQuestion}; reason: ${cancellationReason}.\n` +
        "leanai-e2e-ps-hypothesis-test-cancel " +
        [caseTitle, otherStatement, cancelQuestion, cancellationReason].join(
          "|",
        ),
    );
    const approve = workspace.getByRole("button", {
      name: "Approve & Cancel Test",
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await readTests()).toEqual(before);
    await approve.click();
    const card = workspace.getByRole("region", {
      name: "Hypothesis test cancelled",
    });
    await expect(
      card.getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + caseId, {
      timeout: 30000,
    });
    const after = await readTests();
    expect(after).toHaveLength(2);
    expect(after.find((row) => row.id === seededPending.data)).toMatchObject({
      cancelled_at: expect.any(String),
      cancelled_by_membership_id: memberId,
      cancelled_reason: cancellationReason,
      completed_date: null,
      actual_result: null,
      conclusion: null,
      voided_at: null,
    });
    expect(after.find((row) => row.id === createdId)).toEqual(
      before.find((row) => row.id === createdId),
    );
    expect(await readHypothesis(other.data)).toBe("testing");
    await expect(approve).toHaveCount(0);
    expect(await readTests()).toEqual(after);
  });
  expect(await readCase()).toEqual(caseBefore);
});

test("LeanAI records six Problem Solving decisions only after explicit approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(300_000);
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
  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const memberId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find((m) => m.organisation_id === fixture.organisationId)?.membership_id;
  expect(memberId).toBeTruthy();
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const caseTitle = "Step 29 seal investigation";
  const draft = await owner.rpc("create_problem_solving_case_draft", {
    target_title: caseTitle,
    target_organisation_unit_id: site.data.id,
    target_severity: "minor",
  });
  if (draft.error) throw draft.error;
  const caseId = draft.data;
  const provision = await owner.rpc(
    "ensure_problem_solving_methods_provisioned",
  );
  if (provision.error) throw provision.error;
  const method = await owner
    .from("problem_solving_method_versions")
    .select("method_id")
    .eq("organisation_id", fixture.organisationId)
    .eq("status", "published")
    .order("id")
    .limit(1)
    .single();
  if (method.error) throw method.error;
  const activate = await owner.rpc("activate_problem_solving_case", {
    target_case_id: caseId,
    target_method_id: method.data.method_id,
  });
  if (activate.error) throw activate.error;
  expect(activate.data).toBe(true);
  const cause = "Worn seal causes leakage";
  const rejectedCause = "Torque causes leakage";
  const hypothesis = await owner.rpc("create_hypothesis", {
    target_problem_solving_case_id: caseId,
    target_statement: cause,
  });
  if (hypothesis.error) throw hypothesis.error;
  const other = await owner.rpc("create_hypothesis", {
    target_problem_solving_case_id: caseId,
    target_statement: rejectedCause,
  });
  if (other.error) throw other.error;
  const testResult = await owner.rpc("create_hypothesis_test", {
    target_hypothesis_id: hypothesis.data,
    target_test_question: "Does seal replacement stop leakage?",
    target_expected_result: "Leakage stops",
    target_method: "Observe ten starts",
  });
  if (testResult.error) throw testResult.error;
  const completeTest = await owner.rpc("complete_hypothesis_test", {
    target_hypothesis_test_id: testResult.data,
    target_actual_result: "No leakage after replacement",
    target_conclusion: "supports",
  });
  if (completeTest.error) throw completeTest.error;
  expect(completeTest.data).toBe(true);
  const itemStatement = "Seal surface is worn";
  const item = await owner.rpc("create_current_condition_item", {
    target_case_id: caseId,
    target_category: "observation",
    target_statement: itemStatement,
  });
  if (item.error) throw item.error;
  const selectedTitle = "Replace seal";
  const rejectedTitle = "Increase torque";
  const selected = await owner.rpc("create_countermeasure", {
    target_case_id: caseId,
    target_title: selectedTitle,
  });
  if (selected.error) throw selected.error;
  const rejected = await owner.rpc("create_countermeasure", {
    target_case_id: caseId,
    target_title: rejectedTitle,
  });
  if (rejected.error) throw rejected.error;

  const read = async () => {
    const [cases, hypotheses, items, countermeasures, links, tests] =
      await Promise.all([
        owner
          .from("problem_solving_cases")
          .select("status,current_method_stage_id")
          .eq("id", caseId)
          .single(),
        owner
          .from("problem_solving_hypotheses")
          .select(
            "id,status,verified_by_membership_id,verification_rationale,rejected_by_membership_id,rejection_rationale",
          )
          .eq("problem_solving_case_id", caseId)
          .order("id"),
        owner
          .from("problem_solving_current_condition_items")
          .select(
            "id,status,verified_at,verified_by_membership_id,verification_rationale",
          )
          .eq("case_id", caseId)
          .order("id"),
        owner
          .from("problem_solving_countermeasures")
          .select(
            "id,status,selected_by_membership_id,selected_rationale,rejected_by_membership_id,rejected_rationale",
          )
          .eq("problem_solving_case_id", caseId)
          .order("id"),
        owner
          .from("problem_solving_countermeasure_cause_links")
          .select("countermeasure_id,hypothesis_id,created_by_membership_id")
          .in("countermeasure_id", [selected.data, rejected.data])
          .order("id"),
        owner
          .from("problem_solving_hypothesis_tests")
          .select("id,updated_at,completed_date,actual_result,conclusion")
          .eq("problem_solving_case_id", caseId)
          .order("id"),
      ]);
    for (const result of [
      cases,
      hypotheses,
      items,
      countermeasures,
      links,
      tests,
    ])
      if (result.error) throw result.error;
    if (
      !cases.data ||
      !hypotheses.data ||
      !items.data ||
      !countermeasures.data ||
      !links.data ||
      !tests.data
    )
      throw new Error("Decision fixture rows could not be read.");
    return {
      cases: cases.data,
      hypotheses: hypotheses.data,
      items: items.data,
      countermeasures: countermeasures.data,
      links: links.data,
      tests: tests.data,
    };
  };
  const caseBefore = await read();
  expect(caseBefore.cases.status).toBe("active");
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const decide = async (
    intent: string,
    mode: string,
    fields: string[],
    approval: string,
    status: string,
  ) => {
    const before = await read();
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill(
        `${intent} on ${caseTitle}: ${fields[0]}; ${mode === "link-causes" ? "cause" : "reason"}: ${fields[1]}\n` +
          "leanai-e2e-ps-decision-" +
          mode +
          " " +
          [caseTitle, ...fields].join("|"),
      );
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
    const approve = workspace.getByRole("button", {
      name: approval,
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    expect(await read()).toEqual(before);
    await approve.click();
    await expect(
      workspace
        .getByRole("region", { name: status })
        .getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + caseId, {
      timeout: 30000,
    });
    await expect(approve).toHaveCount(0);
    const after = await read();
    expect(after.cases).toEqual(before.cases);
    expect(after.tests).toEqual(before.tests);
    return { before, after };
  };
  await test.step("Verify the tested hypothesis", async () => {
    const rationale = "Ten starts showed no leakage after changing the seal";
    const { before, after } = await decide(
      "Verify cause",
      "verify-cause",
      [cause, rationale],
      "Approve & Verify Cause",
      "Cause verified",
    );
    expect(
      after.hypotheses.find((row) => row.id === hypothesis.data),
    ).toMatchObject({
      status: "verified",
      verified_by_membership_id: memberId,
      verification_rationale: rationale,
    });
    expect(after.hypotheses.find((row) => row.id === other.data)).toEqual(
      before.hypotheses.find((row) => row.id === other.data),
    );
    expect(after.items).toEqual(before.items);
    expect(after.countermeasures).toEqual(before.countermeasures);
    expect(after.links).toEqual(before.links);
  });
  await test.step("Reject the unrelated hypothesis", async () => {
    const rationale = "Torque readings remained within specification";
    const { before, after } = await decide(
      "Reject cause hypothesis",
      "reject-cause",
      [rejectedCause, rationale],
      "Approve & Reject Cause",
      "Cause rejected",
    );
    expect(after.hypotheses.find((row) => row.id === other.data)).toMatchObject(
      {
        status: "rejected",
        rejected_by_membership_id: memberId,
        rejection_rationale: rationale,
      },
    );
    expect(after.hypotheses.find((row) => row.id === hypothesis.data)).toEqual(
      before.hypotheses.find((row) => row.id === hypothesis.data),
    );
    expect(after.items).toEqual(before.items);
    expect(after.countermeasures).toEqual(before.countermeasures);
    expect(after.links).toEqual(before.links);
  });
  await test.step("Verify the current condition without superseding it", async () => {
    const rationale = "Visual inspection confirms the worn surface";
    const { before, after } = await decide(
      "Verify current condition item",
      "verify-item",
      [itemStatement, rationale],
      "Approve & Verify Item",
      "Current condition item verified",
    );
    expect(after.items.find((row) => row.id === item.data)).toMatchObject({
      status: "active",
      verified_at: expect.any(String),
      verified_by_membership_id: memberId,
      verification_rationale: rationale,
    });
    expect(after.hypotheses).toEqual(before.hypotheses);
    expect(after.countermeasures).toEqual(before.countermeasures);
    expect(after.links).toEqual(before.links);
  });
  await test.step("Link the verified cause without selecting the countermeasure", async () => {
    const { before, after } = await decide(
      "Link countermeasure causes",
      "link-causes",
      [selectedTitle, cause],
      "Approve & Link Causes",
      "Countermeasure causes linked",
    );
    expect(after.links).toEqual([
      ...before.links,
      {
        countermeasure_id: selected.data,
        hypothesis_id: hypothesis.data,
        created_by_membership_id: memberId,
      },
    ]);
    expect(after.countermeasures).toEqual(before.countermeasures);
    expect(after.hypotheses).toEqual(before.hypotheses);
    expect(after.items).toEqual(before.items);
  });
  await test.step("Select only the proposed countermeasure with the linked cause", async () => {
    const rationale = "Replacement stopped the leakage in the trial";
    const { before, after } = await decide(
      "Select countermeasure",
      "select-countermeasure",
      [selectedTitle, rationale],
      "Approve & Select Countermeasure",
      "Countermeasure selected",
    );
    expect(
      after.countermeasures.find((row) => row.id === selected.data),
    ).toMatchObject({
      status: "selected",
      selected_by_membership_id: memberId,
      selected_rationale: rationale,
    });
    expect(
      after.countermeasures.find((row) => row.id === rejected.data),
    ).toEqual(before.countermeasures.find((row) => row.id === rejected.data));
    expect(after.hypotheses).toEqual(before.hypotheses);
    expect(after.items).toEqual(before.items);
    expect(after.links).toEqual(before.links);
  });
  await test.step("Reject only the remaining proposed countermeasure", async () => {
    const rationale = "Additional torque does not address seal wear";
    const { before, after } = await decide(
      "Reject countermeasure",
      "reject-countermeasure",
      [rejectedTitle, rationale],
      "Approve & Reject Countermeasure",
      "Countermeasure rejected",
    );
    expect(
      after.countermeasures.find((row) => row.id === rejected.data),
    ).toMatchObject({
      status: "rejected",
      rejected_by_membership_id: memberId,
      rejected_rationale: rationale,
    });
    expect(
      after.countermeasures.find((row) => row.id === selected.data),
    ).toEqual(before.countermeasures.find((row) => row.id === selected.data));
    expect(after.hypotheses).toEqual(before.hypotheses);
    expect(after.items).toEqual(before.items);
    expect(after.links).toEqual(before.links);
  });
});

test("LeanAI updates a Problem Solving case, records sustainment and closes only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(300_000);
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
  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const memberId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find((m) => m.organisation_id === fixture.organisationId)?.membership_id;
  if (!memberId) throw new Error("Missing fixture membership");
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const caseTitle = "Step 30 seal reliability";
  const initialProblem = "The packing line has repeated seal leakage.";
  const initialTarget = "No more than 3 leaks in 100 starts.";
  const draft = await owner.rpc("create_problem_solving_case_draft", {
    target_title: caseTitle,
    target_organisation_unit_id: site.data.id,
    target_problem_statement: initialProblem,
    target_target_condition: initialTarget,
    target_severity: "minor",
  });
  if (draft.error) throw draft.error;
  const caseId = draft.data;
  const provision = await owner.rpc(
    "ensure_problem_solving_methods_provisioned",
  );
  if (provision.error) throw provision.error;
  const method = await owner
    .from("problem_solving_method_versions")
    .select("method_id")
    .eq("organisation_id", fixture.organisationId)
    .eq("status", "published")
    .order("id")
    .limit(1)
    .single();
  if (method.error) throw method.error;
  const activate = await owner.rpc("activate_problem_solving_case", {
    target_case_id: caseId,
    target_method_id: method.data.method_id,
  });
  if (activate.error) throw activate.error;
  expect(activate.data).toBe(true);

  const standardised = "Use the documented seal inspection checklist";
  const initialMonitoring = "Inspect at the beginning of every shift";
  const reviewDate = "2099-01-15";
  const sustain = await owner.rpc("upsert_problem_solving_sustain_plan", {
    target_case_id: caseId,
    target_sustain_plan_standardised: standardised,
    target_sustain_plan_owner_membership_id: memberId,
    target_sustain_plan_monitoring: initialMonitoring,
    target_sustain_plan_review_date: reviewDate,
  });
  if (sustain.error) throw sustain.error;
  expect(sustain.data).toBe(true);
  const containmentDescription = "Segregate leaking packages";
  const containment = await owner.rpc("create_containment", {
    target_problem_solving_case_id: caseId,
    target_description: containmentDescription,
  });
  if (containment.error) throw containment.error;
  const read = async () => {
    const [caseRow, lessons, containments, history] = await Promise.all([
      owner
        .from("problem_solving_cases")
        .select(
          "status,method_version_id,current_method_stage_id,problem_statement,target_condition,sustain_plan_standardised,sustain_plan_owner_membership_id,sustain_plan_monitoring,sustain_plan_review_date,closure_outcome,closure_rationale,closed_at,closed_by_membership_id,transferred_to_reference,updated_at",
        )
        .eq("id", caseId)
        .single(),
      owner
        .from("problem_solving_lessons_learned")
        .select(
          "id,what_happened,what_learned,standardise,apply_elsewhere,notes,created_by_membership_id",
        )
        .eq("case_id", caseId)
        .order("id"),
      owner
        .from("problem_solving_containments")
        .select("id,description,status")
        .eq("problem_solving_case_id", caseId)
        .order("id"),
      owner
        .from("problem_solving_status_history")
        .select("id,from_status,to_status,changed_by_membership_id,rationale")
        .eq("case_id", caseId)
        .order("id"),
    ]);
    for (const result of [caseRow, lessons, containments, history])
      if (result.error) throw result.error;
    if (!caseRow.data || !lessons.data || !containments.data || !history.data)
      throw new Error("Case fixture rows could not be read.");
    return {
      caseRow: caseRow.data,
      lessons: lessons.data,
      containments: containments.data,
      history: history.data,
    };
  };
  const baseline = await read();
  expect(baseline.caseRow).toMatchObject({
    status: "active",
    problem_statement: initialProblem,
    target_condition: initialTarget,
  });
  expect(baseline.lessons).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);

  const decide = async (
    intent: string,
    mode: string,
    fields: string[],
    approval: string,
    status: string,
    expectedWarnings: string[] = [],
  ) => {
    const before = await read();
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill(
        (mode === "close"
          ? `Close ${caseTitle} as transferred: ${fields[1]}`
          : mode === "target-condition"
            ? `${intent} on ${caseTitle}`
            : mode === "lessons-learned"
              ? `Record lessons learned on ${caseTitle}: ${fields[0]}; learned: ${fields[1]}; notes: ${fields[4]}`
              : `${mode === "sustain-plan" ? "Update the sustain plan" : intent} on ${caseTitle}: ${mode === "sustain-plan" ? fields[2] : fields[0]}`) +
          "\nleanai-e2e-ps-case-" +
          mode +
          " " +
          [caseTitle, ...fields].join("|"),
      );
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
    const approve = workspace.getByRole("button", {
      name: approval,
      exact: true,
    });
    await expect(approve).toBeEnabled({ timeout: 45000 });
    for (const warning of expectedWarnings)
      await expect(
        workspace.getByText(warning, { exact: false }).last(),
      ).toBeVisible();
    expect(await read()).toEqual(before);
    await approve.click();
    await expect(
      workspace
        .getByRole("region", { name: status })
        .getByRole("link", { name: "Open Problem Solving case" }),
    ).toHaveAttribute("href", "/platform/problem-solving/" + caseId, {
      timeout: 30000,
    });
    await expect(approve).toHaveCount(0);
    const after = await read();
    expect(after.containments).toEqual(before.containments);
    expect(after.caseRow.method_version_id).toBe(
      before.caseRow.method_version_id,
    );
    expect(after.caseRow.current_method_stage_id).toBe(
      before.caseRow.current_method_stage_id,
    );
    if (mode !== "close") {
      expect(after.caseRow.status).toBe(before.caseRow.status);
      expect(after.history).toEqual(before.history);
    }
    if (mode !== "lessons-learned")
      expect(after.lessons).toEqual(before.lessons);
    return { before, after };
  };
  await test.step("Replace the problem statement without changing the target", async () => {
    const problem = "Seal leakage occurs on the first start after changeover.";
    const { before, after } = await decide(
      "Please update the problem statement",
      "problem-statement",
      [problem, "s", ""],
      "Approve & Update Problem Statement",
      "Problem statement updated",
      [initialProblem, problem],
    );
    expect(after.caseRow).toEqual({
      ...before.caseRow,
      problem_statement: problem,
      updated_at: after.caseRow.updated_at,
    });
  });
  await test.step("Replace a single phrase in the target condition", async () => {
    const { before, after } = await decide(
      "Change the target condition by replacing 3 leaks with 1 leak",
      "target-condition",
      ["1 leak", "r", "3 leaks"],
      "Approve & Update Target Condition",
      "Target condition updated",
      [initialTarget, "No more than 1 leak in 100 starts."],
    );
    expect(after.caseRow).toEqual({
      ...before.caseRow,
      target_condition: "No more than 1 leak in 100 starts.",
      updated_at: after.caseRow.updated_at,
    });
  });
  await test.step("Update monitoring while preserving the existing sustain plan", async () => {
    const monitoring = "Check each changeover and audit the records weekly";
    const { before, after } = await decide(
      "Update the sustain plan monitoring",
      "sustain-plan",
      ["", "", monitoring, ""],
      "Approve & Save Sustain Plan",
      "Sustain plan saved",
      [initialMonitoring, monitoring],
    );
    expect(after.caseRow).toEqual({
      ...before.caseRow,
      sustain_plan_monitoring: monitoring,
      updated_at: after.caseRow.updated_at,
    });
    expect(after.caseRow).toMatchObject({
      sustain_plan_standardised: standardised,
      sustain_plan_owner_membership_id: memberId,
      sustain_plan_review_date: reviewDate,
    });
  });
  await test.step("Record one lesson with user text and optional fields", async () => {
    const happened = "The new seal was damaged during changeover";
    const learned = "An inspection at changeover catches the damage early";
    const notes = "Review the checklist in the next audit";
    const { before, after } = await decide(
      "Record lessons learned",
      "lessons-learned",
      [happened, learned, "", "", notes],
      "Approve & Record Lessons Learned",
      "Lessons learned recorded",
      [happened, learned],
    );
    expect(after.caseRow).toEqual(before.caseRow);
    expect(after.lessons).toHaveLength(1);
    expect(after.lessons[0]).toMatchObject({
      what_happened: happened,
      what_learned: learned,
      standardise: null,
      apply_elsewhere: null,
      notes,
      created_by_membership_id: memberId,
    });
  });
  await test.step("Close with a transferred outcome and leave containment unchanged", async () => {
    const rationale = "Further investigation belongs in the engineering review";
    const { before, after } = await decide(
      "Close the case as transferred",
      "close",
      ["transferred", rationale],
      "Approve & Close Case",
      "Case closed",
      [
        "This will close the case.",
        "It does not send the case to another person or system.",
        containmentDescription,
        "Closing the case will not release these containments.",
      ],
    );
    expect(after.caseRow).toEqual({
      ...before.caseRow,
      status: "closed",
      closure_outcome: "transferred",
      closure_rationale: rationale,
      closed_at: expect.any(String),
      closed_by_membership_id: memberId,
      updated_at: after.caseRow.updated_at,
    });
    const inserted = after.history.filter(
      (row) => !before.history.some((old) => old.id === row.id),
    );
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      from_status: "active",
      to_status: "closed",
      changed_by_membership_id: memberId,
      rationale: "transferred: " + rationale,
    });
  });
});

test("LeanAI 5S audit writes require separate approvals and completion is explicit", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(300_000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
    bodminPackingName: "Packing",
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const orgId = fixture.organisationId;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const member = await rpc("get_own_membership_profile", {});
  if (!member?.membership_id) throw new Error("Missing owner membership");
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const packing = await owner
    .from("organisation_units")
    .select("id,name")
    .eq("organisation_id", orgId)
    .eq("name", fixture.bodminPackingName)
    .single();
  if (packing.error) throw packing.error;
  const area = packing.data.name;
  const areaId = packing.data.id;
  const standard = "Step 31 5S Standard";
  const standardId = await rpc("create_five_s_standard_draft", {
    target_display_name: standard,
    target_threshold_percent: 85,
    target_unit_ids: [areaId],
  });
  const version = await owner
    .from("five_s_standard_versions")
    .select("id,template_version_id")
    .eq("organisation_id", orgId)
    .eq("standard_id", standardId)
    .single();
  if (version.error) throw version.error;
  const section = "Sort";
  const sectionId = await rpc("add_five_s_section", {
    target_standard_version_id: version.data.id,
    target_title: section,
    target_position: 1,
  });
  const question = "Is the work area tidy?";
  const unanswered = "Are storage locations labelled?";
  const questionIds: string[] = [];
  for (const [index, prompt] of [question, unanswered].entries()) {
    questionIds.push(
      await rpc("add_five_s_question", {
        target_standard_version_id: version.data.id,
        target_section_id: sectionId,
        target_question_type: "yes_no",
        target_prompt: prompt,
        target_position: index + 1,
        target_is_required: true,
        target_allows_not_applicable: false,
        target_contributes_to_score: true,
        target_scoring_metadata: {
          type: "yes_no",
          yes_value: 100,
          no_value: 0,
        },
        target_weight: 1,
      }),
    );
  }
  await rpc("publish_five_s_standard_version", {
    target_standard_version_id: version.data.id,
  });
  const audits = async () => {
    const result = await owner
      .from("five_s_audits")
      .select("*")
      .eq("organisation_id", orgId)
      .eq("unit_id", areaId)
      .order("id");
    if (result.error) throw result.error;
    return result.data;
  };

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (request: string, mode: string, args: string[]) => {
    await workspace
      .getByRole("textbox", { name: "Ask LeanAI" })
      .fill(request + ": leanai-e2e-5s-audit-" + mode + " " + args.join("|"));
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = async (
    approval: string,
    status: string,
    href: string | RegExp,
  ) => {
    const button = workspace.getByRole("button", {
      name: approval,
      exact: true,
    });
    await expect(button).toBeEnabled({ timeout: 45000 });
    await button.click();
    await expect(
      workspace
        .getByRole("region", { name: status, exact: true })
        .getByRole("link", { name: "Open 5S audit" }),
    ).toHaveAttribute("href", href, { timeout: 30000 });
    await expect(button).toHaveCount(0);
  };
  await test.step("Start a new unscheduled audit only after approval", async () => {
    expect(await audits()).toEqual([]);
    await ask("Start a 5S audit using " + standard + " in " + area, "start", [
      standard,
      area,
      "",
    ]);
    await expect(
      workspace.getByRole("button", {
        name: "Approve & Start 5S Audit",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 45000 });
    expect(await audits()).toEqual([]);
    await approve(
      "Approve & Start 5S Audit",
      "5S audit started",
      /^\/platform\/5s\/audits\/[a-f0-9-]+$/,
    );
  });

  const started = await audits();
  expect(started).toHaveLength(1);
  const audit = started[0]!;
  const auditId = audit.id;
  const href = "/platform/5s/audits/" + auditId;
  expect(audit).toMatchObject({
    status: "in_progress",
    unit_id: areaId,
    site_unit_id: site.data.id,
    standard_version_id: version.data.id,
    auditor_membership_id: member.membership_id,
    schedule_occurrence_id: null,
  });
  const read = async () => {
    const [rows, submissions, answers, findings, contexts, scores, actions] =
      await Promise.all([
        audits(),
        owner
          .from("template_submissions")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("id", audit.submission_id),
        owner
          .from("template_answers")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("submission_id", audit.submission_id)
          .order("id"),
        owner
          .from("five_s_audit_findings")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("audit_id", auditId)
          .order("id"),
        owner
          .from("five_s_action_context")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("audit_id", auditId)
          .order("id"),
        owner
          .from("five_s_audit_score_snapshots")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("audit_id", auditId)
          .order("id"),
        owner
          .from("actions")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("source_resource_id", auditId)
          .order("id"),
      ]);
    for (const result of [
      submissions,
      answers,
      findings,
      contexts,
      scores,
      actions,
    ])
      if (result.error) throw result.error;
    return {
      audits: rows,
      submissions: submissions.data!,
      answers: answers.data!,
      findings: findings.data!,
      contexts: contexts.data!,
      scores: scores.data!,
      actions: actions.data!,
    };
  };
  const first = await read();
  expect(first.submissions).toHaveLength(1);
  expect(first.submissions[0]).toMatchObject({ status: "draft" });
  expect(first.answers).toEqual([]);

  const decide = async (
    request: string,
    mode: string,
    args: string[],
    approval: string,
    status: string,
    preview: string[] = [],
  ) => {
    const before = await read();
    await ask(request, mode, args);
    await expect(
      workspace.getByRole("button", { name: approval, exact: true }),
    ).toBeEnabled({ timeout: 45000 });
    for (const text of preview)
      await expect(
        workspace.getByText(text, { exact: false }).last(),
      ).toBeVisible();
    expect(await read()).toEqual(before);
    await approve(approval, status, href);
    return { before, after: await read() };
  };

  await test.step("Answer a pinned question only after approval", async () => {
    const { before, after } = await decide(
      "Answer the question in the " +
        area +
        ' audit "' +
        question +
        '" with yes',
      "answer",
      [area, question, "yes", ""],
      "Approve & Save 5S Answer",
      "5S answer saved",
      ["Not answered", question],
    );
    expect(after.answers).toHaveLength(1);
    expect(after.answers[0]).toMatchObject({
      question_id: questionIds[0],
      submission_id: audit.submission_id,
      is_not_applicable: false,
      text_value: "yes",
      number_value: null,
      date_value: null,
      json_value: null,
    });
    expect(after).toEqual({ ...before, answers: after.answers });
  });

  const observation = "Unused boxes remain at the assembly bench";
  await test.step("Record a finding without raising an action", async () => {
    const { before, after } = await decide(
      "Record a finding in the " +
        area +
        " audit under " +
        section +
        ' for "' +
        question +
        '": ' +
        observation,
      "finding",
      [area, observation, section, question, "", "", ""],
      "Approve & Record 5S Finding",
      "5S finding recorded",
      [observation],
    );
    expect(after.findings).toHaveLength(1);
    expect(after.findings[0]).toMatchObject({
      audit_id: auditId,
      observation,
      section_id: sectionId,
      question_id: questionIds[0],
      action_required: true,
      created_by_membership_id: member.membership_id,
    });
    expect(after).toEqual({ ...before, findings: after.findings });
  });

  const title = "Remove unused boxes";
  const due = "2099-01-15";
  await test.step("Raise a linked action for the caller only after approval", async () => {
    const { before, after } = await decide(
      "Raise an action in the " +
        area +
        " audit linked to the finding " +
        observation +
        ", assigned to me and due " +
        due +
        ", titled " +
        title,
      "action",
      [area, title, "", "me", due, "", "", "", observation],
      "Approve & Create 5S Action",
      "5S action created",
      [title],
    );
    expect(after.actions).toHaveLength(1);
    const action = after.actions[0]!;
    expect(action).toMatchObject({
      title,
      status: "open",
      priority: "normal",
      unit_id: areaId,
      source_resource_id: auditId,
      created_by_membership_id: member.membership_id,
    });
    expect(new Date(action.due_at).toISOString()).toBe(due + "T12:00:00.000Z");
    expect(action.idempotency_key).toMatch(
      new RegExp("^five_s:" + member.membership_id + ":.+$"),
    );
    expect(after.contexts).toHaveLength(1);
    expect(after.contexts[0]).toMatchObject({
      audit_id: auditId,
      action_id: action.id,
      section_id: sectionId,
      question_id: questionIds[0],
      finding_id: before.findings[0]!.id,
    });
    const assignee = await owner
      .from("action_assignees")
      .select("membership_id")
      .eq("organisation_id", orgId)
      .eq("action_id", action.id);
    if (assignee.error) throw assignee.error;
    expect(assignee.data).toEqual([{ membership_id: member.membership_id }]);
    expect(after).toEqual({
      ...before,
      actions: after.actions,
      contexts: after.contexts,
    });
  });

  await test.step("Refuse a negated completion request", async () => {
    const before = await read();
    await ask("Don't complete the " + area + " audit", "complete", [area]);
    await expect(
      workspace
        .getByText(
          /ask explicitly|clear request|explicit request|explicitly ask/i,
        )
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await expect(
      workspace.getByRole("button", {
        name: "Approve & Complete 5S Audit",
        exact: true,
      }),
    ).toHaveCount(0);
    expect(await read()).toEqual(before);
  });

  await test.step("Warn about an unanswered question before completing", async () => {
    const { before, after } = await decide(
      "Complete the " + area + " audit",
      "complete",
      [area],
      "Approve & Complete 5S Audit",
      "5S audit completed",
      [
        unanswered,
        "This will complete the 5S audit and save its final score. The completed audit's answers, findings, actions and evidence can no longer be changed.",
      ],
    );
    expect(after.audits).toHaveLength(1);
    expect(after.audits[0]).toMatchObject({
      id: auditId,
      status: "completed",
      standard_version_id: version.data.id,
      standard_name_snapshot: standard,
      unit_name_snapshot: area,
      target_percent: 85,
    });
    expect(after.audits[0]!.overall_score_percent).not.toBeNull();
    expect(after.audits[0]!.completed_at).not.toBeNull();
    expect(after.submissions[0]).toMatchObject({ status: "completed" });
    expect(after.scores).toHaveLength(1);
    expect(after.scores[0]).toMatchObject({
      audit_id: auditId,
      section_id: sectionId,
    });
    expect(after.answers).toEqual(before.answers);
    expect(after.findings).toEqual(before.findings);
    expect(after.actions).toEqual(before.actions);
    expect(after.contexts).toEqual(before.contexts);
  });
});

test("LeanAI Gemba walk writes require separate approvals and required answers", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires local Supabase");
  test.setTimeout(300_000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
    bodminPackingName: "Packing",
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const orgId = fixture.organisationId;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const member = await rpc("get_own_membership_profile", {});
  if (!member?.membership_id) throw new Error("Missing owner membership");
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const packing = await owner
    .from("organisation_units")
    .select("id,name")
    .eq("organisation_id", orgId)
    .eq("name", fixture.bodminPackingName)
    .single();
  if (packing.error) throw packing.error;
  const area = packing.data.name;
  const areaId = packing.data.id;
  const definition = "Step 32 Gemba Definition";
  const definitionId = await rpc("create_gemba_definition_draft", {
    target_display_name: definition,
    target_unit_ids: [areaId],
  });
  const version = await owner
    .from("gemba_definition_versions")
    .select("id,template_version_id")
    .eq("organisation_id", orgId)
    .eq("definition_id", definitionId)
    .single();
  if (version.error) throw version.error;
  const section = "Workplace";
  const sectionId = await rpc("add_gemba_section", {
    target_definition_version_id: version.data.id,
    target_title: section,
    target_position: 1,
  });
  const question = "What is the condition of the bench?";
  const optional = "What else needs attention?";
  const questionId = await rpc("add_gemba_question", {
    target_definition_version_id: version.data.id,
    target_section_id: sectionId,
    target_question_type: "long_text",
    target_prompt: question,
    target_position: 1,
    target_is_required: true,
    target_allows_not_applicable: false,
  });
  await rpc("add_gemba_question", {
    target_definition_version_id: version.data.id,
    target_section_id: sectionId,
    target_question_type: "long_text",
    target_prompt: optional,
    target_position: 2,
    target_is_required: false,
    target_allows_not_applicable: true,
  });
  await rpc("publish_gemba_definition_version", {
    target_definition_version_id: version.data.id,
  });
  const walks = async () => {
    const result = await owner
      .from("gemba_walks")
      .select("*")
      .eq("organisation_id", orgId)
      .eq("unit_id", areaId)
      .order("id");
    if (result.error) throw result.error;
    return result.data!;
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (request: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(request);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const button = (label: string) =>
    workspace.getByRole("button", { name: label, exact: true });
  const approve = async (
    approval: string,
    status: string,
    href: string | RegExp,
  ) => {
    await expect(button(approval)).toBeEnabled({ timeout: 45000 });
    await button(approval).click();
    const card = workspace.getByRole("region", { name: status, exact: true });
    await expect(
      card.getByRole("link", { name: "Open Gemba walk" }),
    ).toHaveAttribute("href", href, { timeout: 30000 });
    await expect(button(approval)).toHaveCount(0);
    return card;
  };
  await test.step("Start an unscheduled Gemba walk only after approval", async () => {
    expect(await walks()).toEqual([]);
    await ask("Start a Gemba walk using " + definition + " in " + area);
    await expect(button("Approve & Start Gemba Walk")).toBeEnabled({
      timeout: 45000,
    });
    expect(await walks()).toEqual([]);
    await approve(
      "Approve & Start Gemba Walk",
      "Gemba walk started",
      /^\/platform\/gemba\/walks\/[a-f0-9-]+$/,
    );
  });
  const started = await walks();
  expect(started).toHaveLength(1);
  const walk = started[0]!;
  const walkId = walk.id;
  const href = "/platform/gemba/walks/" + walkId;
  expect(walk).toMatchObject({
    status: "in_progress",
    unit_id: areaId,
    site_unit_id: site.data.id,
    definition_version_id: version.data.id,
    leader_membership_id: member.membership_id,
    schedule_occurrence_id: null,
    definition_name_snapshot: null,
    unit_name_snapshot: null,
  });
  const read = async () => {
    const [rows, submissions, answers, observations, contexts, actions] =
      await Promise.all([
        walks(),
        owner
          .from("template_submissions")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("id", walk.submission_id),
        owner
          .from("template_answers")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("submission_id", walk.submission_id)
          .order("id"),
        owner
          .from("gemba_walk_observations")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("walk_id", walkId)
          .order("id"),
        owner
          .from("gemba_action_context")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("walk_id", walkId)
          .order("id"),
        owner
          .from("actions")
          .select("*")
          .eq("organisation_id", orgId)
          .eq("source_resource_id", walkId)
          .order("id"),
      ]);
    for (const result of [
      submissions,
      answers,
      observations,
      contexts,
      actions,
    ]) {
      if (result.error) throw result.error;
    }
    return {
      walks: rows,
      submissions: submissions.data!,
      answers: answers.data!,
      observations: observations.data!,
      contexts: contexts.data!,
      actions: actions.data!,
    };
  };
  const first = await read();
  expect(first.submissions).toHaveLength(1);
  expect(first.submissions[0]).toMatchObject({ status: "draft" });
  expect(first.answers).toEqual([]);

  await test.step("Refuse completion while required prompts are unanswered", async () => {
    const before = await read();
    await ask("Complete the " + area + " Gemba walk");
    await expect(
      workspace
        .getByText(
          /required.*unanswered|unanswered.*required|answer.*required/i,
        )
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await expect(
      workspace.getByText(question, { exact: false }).last(),
    ).toBeVisible();
    await expect(button("Approve & Complete Gemba Walk")).toHaveCount(0);
    expect(await read()).toEqual(before);
  });

  const decide = async (
    request: string,
    approval: string,
    status: string,
    preview: string[] = [],
  ) => {
    const before = await read();
    await ask(request);
    await expect(button(approval)).toBeEnabled({ timeout: 45000 });
    for (const text of preview) {
      await expect(
        workspace.getByText(text, { exact: false }).last(),
      ).toBeVisible();
    }
    expect(await read()).toEqual(before);
    const card = await approve(approval, status, href);
    return { before, after: await read(), card };
  };
  const answer = "Bench is tidy";
  await test.step("Save the required prompt answer without creating an observation", async () => {
    const { before, after } = await decide(
      "Answer the question in the " +
        area +
        ' Gemba walk "' +
        question +
        '" with ' +
        answer,
      "Approve & Save Gemba Answer",
      "Gemba answer saved",
      ["Not answered", question, answer],
    );
    expect(after.answers).toHaveLength(1);
    expect(after.answers[0]).toMatchObject({
      question_id: questionId,
      submission_id: walk.submission_id,
      is_not_applicable: false,
      text_value: answer,
      number_value: null,
      date_value: null,
      json_value: null,
    });
    expect(after).toEqual({ ...before, answers: after.answers });
  });
  const observation = "Unused boxes remain at the bench";
  await test.step("Record an observation with explicit type and pinned prompt link", async () => {
    const { before, after } = await decide(
      "Record an issue observation in the " +
        area +
        " Gemba walk under " +
        section +
        ' for "' +
        question +
        '": ' +
        observation,
      "Approve & Record Gemba Observation",
      "Gemba observation recorded",
      [observation],
    );
    expect(after.observations).toHaveLength(1);
    expect(after.observations[0]).toMatchObject({
      walk_id: walkId,
      observation_text: observation,
      observation_type: "issue",
      section_id: sectionId,
      question_id: questionId,
      created_by_membership_id: member.membership_id,
    });
    expect(after.observations[0]!.client_request_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(after.observations[0]!.client_request_id).not.toBe(questionId);
    expect(after).toEqual({ ...before, observations: after.observations });
  });

  const title = "Remove unused boxes";
  const due = "2099-01-15";
  await test.step("Create a linked follow-up action only after approval", async () => {
    const { before, after } = await decide(
      "Raise an action in the " +
        area +
        " Gemba walk linked to the observation " +
        observation +
        ", assigned to me and due " +
        due +
        ", titled " +
        title,
      "Approve & Create Gemba Action",
      "Gemba action created",
      [title],
    );
    expect(after.actions).toHaveLength(1);
    const action = after.actions[0]!;
    expect(action).toMatchObject({
      title,
      status: "open",
      priority: "normal",
      unit_id: areaId,
      source_resource_id: walkId,
      created_by_membership_id: member.membership_id,
    });
    expect(new Date(action.due_at).toISOString()).toBe(due + "T12:00:00.000Z");
    expect(action.idempotency_key).toMatch(
      new RegExp("^gemba:" + member.membership_id + ":.+$"),
    );
    expect(after.contexts).toHaveLength(1);
    expect(after.contexts[0]).toMatchObject({
      walk_id: walkId,
      action_id: action.id,
      section_id: sectionId,
      question_id: questionId,
      observation_id: before.observations[0]!.id,
    });
    const assignees = await owner
      .from("action_assignees")
      .select("membership_id")
      .eq("organisation_id", orgId)
      .eq("action_id", action.id);
    if (assignees.error) throw assignees.error;
    expect(assignees.data).toEqual([{ membership_id: member.membership_id }]);
    expect(after).toEqual({
      ...before,
      actions: after.actions,
      contexts: after.contexts,
    });
  });

  await test.step("Refuse a negated completion request", async () => {
    const before = await read();
    await ask("Don’t complete the " + area + " Gemba walk");
    await expect(
      workspace
        .getByText(
          /ask explicitly|clear request|explicit request|explicitly ask/i,
        )
        .last(),
    ).toBeVisible({ timeout: 45000 });
    await expect(button("Approve & Complete Gemba Walk")).toHaveCount(0);
    expect(await read()).toEqual(before);
  });

  const summary = "Follow-up action agreed";
  await test.step("Warn about optional unanswered prompts and show the saved summary", async () => {
    const { before, after, card } = await decide(
      "Complete the " + area + " Gemba walk with summary " + summary,
      "Approve & Complete Gemba Walk",
      "Gemba walk completed",
      [
        optional,
        "This will complete the Gemba walk. Completed walks cannot be edited.",
      ],
    );
    expect(after.walks).toHaveLength(1);
    expect(after.walks[0]).toMatchObject({
      id: walkId,
      status: "completed",
      definition_version_id: version.data.id,
      definition_name_snapshot: definition,
      unit_name_snapshot: area,
      summary_notes: summary,
      completed_at: expect.any(String),
    });
    expect(after.submissions[0]).toMatchObject({ status: "completed" });
    expect(after.answers).toEqual(before.answers);
    expect(after.observations).toEqual(before.observations);
    expect(after.actions).toEqual(before.actions);
    expect(after.contexts).toEqual(before.contexts);
    await expect(
      card.getByText(definition + " · " + area, { exact: false }),
    ).toBeVisible();
    await expect(
      card.getByText("Summary: " + summary, { exact: false }),
    ).toBeVisible();
  });
});

test("LeanAI reads Maturity and requires approval for each change", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(480000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const orgId = fixture.organisationId;

  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const siteName = "West Bakery";
  await rpc("create_organisation_unit", {
    target_organisation_id: orgId,
    target_parent_unit_id: null,
    unit_code: "west-bakery",
    unit_name: siteName,
    unit_type: "site",
  });
  const modelId = await rpc("create_maturity_model_draft", {
    target_display_name: "Factory Practice Standard",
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
    target_question_type: "yes_no",
    target_prompt: "Are the checks posted?",
    target_position: 1,
    target_is_required: true,
  });
  await rpc("link_criterion_question", {
    target_criterion_id: criterionId,
    target_question_id: questionId,
    target_contributes_to_score: true,
    target_scoring_metadata: { type: "yes_no", yes_value: 5, no_value: 1 },
  });
  await rpc("set_maturity_model_version_assessment_scopes", {
    target_model_version_id: versionId,
    target_scope_types: ["site"],
  });
  await rpc("publish_maturity_model_version", {
    target_model_version_id: versionId,
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  await selectPlatformActiveSite(page, siteName);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  await expect(scope).toHaveText(siteName);

  const send = async (text: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(text);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const buttons = [
    "Approve & Start Maturity Assessment",
    "Approve & Save Maturity Answer",
    "Approve & Save Maturity Note",
    "Approve & Create Maturity Action",
    "Approve & Complete Self-Assessment",
    "Approve & Submit Maturity Assessment",
  ];
  const titles = [
    "Maturity assessment started",
    "Maturity answer saved",
    "Maturity note saved",
    "Maturity action created",
    "Self-assessment completed",
    "Maturity assessment submitted",
  ];
  const approve = async (i: number) => {
    const button = workspace.getByRole("button", {
      name: buttons[i]!,
      exact: true,
    });
    await button.click({ timeout: 45000 });
    await expect(
      workspace.getByRole("region", { name: titles[i]!, exact: true }).last(),
    ).toBeVisible({ timeout: 45000 });
  };
  const messages = [
    "Start a self maturity assessment at West Bakery using Factory Practice Standard",
    'Answer the self maturity assessment question "Are the checks posted?" with Yes',
    "Start a formal maturity assessment at West Bakery using Factory Practice Standard",
    'Answer the formal maturity assessment question "Are the checks posted?" with Yes',
    'Answer the self maturity assessment question "Are the checks posted?"',
    "My answers: 1) What is your Maturity answer (Yes or No)? → No",
    "Add a criterion note for Visible standards in the self maturity assessment: Review at handover",
    "Raise an action for Visible standards in the self maturity assessment: Post the checks",
    "Complete the self maturity assessment",
    "Submit the formal maturity assessment",
    "Don't submit the formal maturity assessment",
    "Start a self maturity assessment at West Bakery Line 1 using Factory Practice Standard",
    "Start a maturity assessment at West Bakery using Factory Practice Standard",
  ];
  await send(messages[12]!);
  await expect(
    workspace
      .getByText("Which Maturity assessment type?", { exact: false })
      .last(),
  ).toBeVisible({ timeout: 45000 });
  await send("My answers: 1) Which Maturity assessment type? → Cancel");
  await expect(workspace.getByText("Maturity request cancelled.")).toBeVisible({
    timeout: 45000,
  });
  await send(messages[11]!);
  await expect(workspace.getByText(/part of a longer name/)).toBeVisible({
    timeout: 45000,
  });
  await expect(
    workspace.getByRole("button", { name: buttons[0]! }),
  ).toHaveCount(0);
  await send(messages[0]!);
  await approve(0);
  await send(messages[4]!);
  await expect(
    workspace.getByText(/What is your Maturity answer/).last(),
  ).toBeVisible({ timeout: 45000 });
  await send(messages[5]!);
  await approve(1);
  await send("Show my self maturity assessment");
  await expect(
    workspace.getByText(/1 of 1 required questions answered/),
  ).toBeVisible({ timeout: 45000 });
  await send(messages[6]!);
  await approve(2);
  await send(messages[7]!);
  await approve(3);
  await send(messages[8]!);
  await approve(4);
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await send(messages[2]!);
  await approve(0);
  await send(messages[3]!);
  await approve(1);
  await send(messages[10]!);
  await expect(
    workspace.getByText(/one explicit Maturity request/),
  ).toBeVisible({ timeout: 45000 });
  await expect(
    workspace.getByRole("button", { name: buttons[5]! }),
  ).toHaveCount(0);
  await send(messages[9]!);
  await approve(5);
});

test("LeanAI assigns a CI Project team member and completes a phase only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(360000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const title = "Step 34 packing improvement";
  const projectId = await rpc("create_improvement_project", {
    target_title: title,
    target_unit_id: site.data.id,
    target_problem_statement: "Packing rework is too high.",
    target_objective: "Reduce unnecessary packing rework.",
  });
  const methodologyId = await rpc("create_ci_project_methodology_draft", {
    target_name: "Step 34 methodology",
    target_code: "step34",
  });
  const version = await owner
    .from("ci_project_methodology_versions")
    .select("id")
    .eq("methodology_id", methodologyId)
    .single();
  if (version.error) throw version.error;
  for (const [index, phase] of ["Define", "Improve"].entries())
    await rpc("add_ci_project_methodology_phase", {
      target_methodology_version_id: version.data.id,
      target_phase_key: phase.toLowerCase(),
      target_title: phase,
      target_display_order: index + 1,
    });
  await rpc("publish_ci_project_methodology_version", {
    target_methodology_version_id: version.data.id,
  });
  await rpc("update_ci_project_draft", {
    target_project_id: projectId,
    target_methodology_version_id: version.data.id,
    target_title: title,
    target_problem_statement: "Packing rework is too high.",
    target_objective: "Reduce unnecessary packing rework.",
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const sponsorCount = async () => {
    const result = await owner
      .from("ci_project_team_assignments")
      .select("id", { count: "exact", head: true })
      .eq("project_id", projectId)
      .eq("team_role", "sponsor")
      .is("valid_to", null);
    expect(result.error).toBeNull();
    return result.count;
  };
  await ask("Add me to " + title + " as sponsor");
  const assign = workspace.getByRole("button", {
    name: "Approve & Add Team Member",
    exact: true,
  });
  await expect(assign).toBeEnabled({ timeout: 45000 });
  expect(await sponsorCount()).toBe(0);
  await assign.click();
  await expect(
    workspace.getByText("Project team member added", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await sponsorCount()).toBe(1);
  // Prepare the active project through the existing product lifecycle, never through LeanAI.
  await rpc("submit_project", { target_project_id: projectId });
  await rpc("approve_project", { target_project_id: projectId });
  await rpc("start_project", { target_project_id: projectId });
  const phaseStates = async () => {
    const result = await owner
      .from("ci_project_phases")
      .select("title_snapshot,status")
      .eq("project_id", projectId)
      .order("display_order");
    if (result.error) throw result.error;
    return result.data;
  };
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Complete the Define phase of " + title);
  const complete = workspace.getByRole("button", {
    name: "Approve & Complete Phase",
    exact: true,
  });
  await expect(complete).toBeEnabled({ timeout: 45000 });
  expect(await phaseStates()).toEqual([
    { title_snapshot: "Define", status: "in_progress" },
    { title_snapshot: "Improve", status: "not_started" },
  ]);
  await complete.click();
  await expect(
    workspace.getByText("Project phase completed", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await phaseStates()).toEqual([
    { title_snapshot: "Define", status: "completed" },
    { title_snapshot: "Improve", status: "in_progress" },
  ]);
});

test("LeanAI submits, approves, returns and starts a CI Project only after explicit approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(360000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const title = "Step 35 packing improvement";
  const projectId = await rpc("create_improvement_project", {
    target_title: title,
    target_unit_id: site.data.id,
    target_problem_statement: "Packing rework is too high.",
    target_objective: "Reduce unnecessary packing rework.",
  });
  const methodologyId = await rpc("create_ci_project_methodology_draft", {
    target_name: "Step 35 methodology",
    target_code: "step35",
  });
  const version = await owner
    .from("ci_project_methodology_versions")
    .select("id")
    .eq("methodology_id", methodologyId)
    .single();
  if (version.error) throw version.error;
  for (const [index, phase] of ["Define", "Improve"].entries())
    await rpc("add_ci_project_methodology_phase", {
      target_methodology_version_id: version.data.id,
      target_phase_key: phase.toLowerCase(),
      target_title: phase,
      target_display_order: index + 1,
    });
  await rpc("publish_ci_project_methodology_version", {
    target_methodology_version_id: version.data.id,
  });
  await rpc("update_ci_project_draft", {
    target_project_id: projectId,
    target_methodology_version_id: version.data.id,
    target_title: title,
    target_problem_statement: "Packing rework is too high.",
    target_objective: "Reduce unnecessary packing rework.",
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const status = async () => {
    const row = await owner
      .from("ci_projects")
      .select("status")
      .eq("id", projectId)
      .single();
    if (row.error) throw row.error;
    return row.data.status;
  };
  await ask("Hi, could you submit the charter for " + title + " please?");
  const submitButton = workspace.getByRole("button", {
    name: "Approve & Submit Charter",
    exact: true,
  });
  await expect(submitButton).toBeEnabled({ timeout: 45000 });
  expect(await status()).toBe("draft");
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Submit the charter for " + title + ". Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't make that change/)).toBeVisible(
    { timeout: 45000 },
  );
  await expect(submitButton).toHaveCount(0);
  expect(await status()).toBe("draft");
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Submit the charter for Step 35 missing project");
  await expect(workspace.getByText(/Which CI Project/).first()).toBeVisible({
    timeout: 45000,
  });
  await ask("Actually use " + title);
  await expect(submitButton).toBeEnabled({ timeout: 45000 });
  expect(await status()).toBe("draft");
  for (const [request, button, card, before, after] of [
    [
      "Submit the charter for " + title,
      "Approve & Submit Charter",
      "Project charter submitted",
      "draft",
      "submitted",
    ],
    [
      "Return " + title + " to draft",
      "Approve & Return to Draft",
      "Project returned to draft",
      "submitted",
      "draft",
    ],
    [
      "Submit the charter for " + title,
      "Approve & Submit Charter",
      "Project charter submitted",
      "draft",
      "submitted",
    ],
    [
      "Approve " + title,
      "Approve & Approve Project",
      "Project approved",
      "submitted",
      "approved",
    ],
    [
      "Return " + title + " to draft",
      "Approve & Return to Draft",
      "Project returned to draft",
      "approved",
      "draft",
    ],
    [
      "Submit the charter for " + title,
      "Approve & Submit Charter",
      "Project charter submitted",
      "draft",
      "submitted",
    ],
    [
      "Approve " + title,
      "Approve & Approve Project",
      "Project approved",
      "submitted",
      "approved",
    ],
    [
      "Start " + title,
      "Approve & Start Project",
      "Project started",
      "approved",
      "active",
    ],
    [
      "Can we put " + title + " on hold?",
      "Approve & Put On Hold",
      "Project put on hold",
      "active",
      "on_hold",
    ],
    [
      "Resume " + title + ".",
      "Approve & Resume Project",
      "Project resumed",
      "on_hold",
      "active",
    ],
    [
      "Complete " + title + ": Scrap reduced by 20%.",
      "Approve & Complete Project",
      "Project completed",
      "active",
      "completed",
    ],
  ] as const) {
    await workspace.getByRole("button", { name: "New conversation" }).click();
    await ask(request);
    const approval = workspace.getByRole("button", {
      name: button,
      exact: true,
    });
    await expect(approval).toBeEnabled({ timeout: 45000 });
    expect(await status()).toBe(before);
    await approval.click();
    await expect(workspace.getByText(card, { exact: true })).toBeVisible({
      timeout: 45000,
    });
    expect(await status()).toBe(after);
  }
  const cancelTitle = "Step 36 cancellation fixture";
  const cancelId = await rpc("create_improvement_project", {
    target_title: cancelTitle,
    target_unit_id: site.data.id,
    target_problem_statement: "Cancellation fixture proposal",
    target_objective: "Confirm cancellation",
  });
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Cancel " + cancelTitle + ". Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't make that change/)).toBeVisible(
    { timeout: 45000 },
  );
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Cancel Step 36 missing project");
  await expect(workspace.getByText(/Which CI Project/).first()).toBeVisible({
    timeout: 45000,
  });
  await ask("Actually use " + cancelTitle);
  const cancelApproval = workspace.getByRole("button", {
    name: "Approve & Cancel Project",
    exact: true,
  });
  await expect(cancelApproval).toBeEnabled({ timeout: 45000 });
  await cancelApproval.click();
  await expect(
    workspace.getByText("Project cancelled", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  const cancelled = await owner
    .from("ci_projects")
    .select("status")
    .eq("id", cancelId)
    .single();
  expect(cancelled.data?.status).toBe("cancelled");
});

test("LeanAI submits a Benefit forecast, starts realisation and marks realised only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const setupRpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await setupRpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("unit_type", "site")
    .eq("name", fixture.siteName)
    .single();
  if (site.error) throw site.error;
  const auth = await owner.auth.getUser();
  if (auth.error || !auth.data.user)
    throw auth.error ?? new Error("No fixture owner");
  const member = await owner
    .from("organisation_memberships")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("user_id", auth.data.user.id)
    .single();
  if (member.error) throw member.error;
  const title = "Step 37 delivery improvement";
  // Setup only, confined to the disposable local organisation. None of these
  // setup/validation operations is exposed by LeanAI.
  const benefitId = await setupRpc("create_benefit_draft", {
    target_organisational_unit_id: site.data.id,
    target_title: title,
    target_description: "Improve on-time delivery",
    target_benefit_class: "non_financial",
    target_non_financial_type: "delivery",
    target_is_standalone_initiative: true,
    target_owner_membership_id: member.data.id,
  });
  await setupRpc("update_benefit_draft", {
    target_benefit_id: benefitId,
    target_title: title,
    target_description: "Improve on-time delivery",
    target_benefit_class: "non_financial",
    target_non_financial_type: "delivery",
    target_is_standalone_initiative: true,
    target_baseline_description: "Baseline on-time rate",
    target_baseline_measure_value: 82,
    target_baseline_measure_unit: "percent",
  });
  const forecast = await setupRpc("create_benefit_forecast_draft", {
    target_benefit_id: benefitId,
    target_realisation_pattern: "one_off",
    target_forecast_start_date: "2026-01-01",
    target_forecast_end_date: "2026-12-31",
    target_target_measure_value: 95,
    target_target_measure_unit: "percent",
    target_target_date: "2026-12-31",
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const fresh = async () =>
    workspace.getByRole("button", { name: "New conversation" }).click();
  const versionState = async () => {
    const row = await owner
      .from("benefit_forecast_versions")
      .select("lifecycle")
      .eq("id", forecast)
      .single();
    if (row.error) throw row.error;
    return row.data.lifecycle;
  };
  const benefitState = async () => {
    const row = await owner
      .from("improvement_benefits")
      .select("status")
      .eq("id", benefitId)
      .single();
    if (row.error) throw row.error;
    return row.data.status;
  };
  await ask("Hi, could you submit the forecast for " + title + " please?");
  const submit = workspace.getByRole("button", {
    name: "Approve & Submit Forecast",
    exact: true,
  });
  await expect(submit).toBeEnabled({ timeout: 45000 });
  expect(await versionState()).toBe("draft");
  await fresh();
  await ask("Submit the forecast for " + title + ". Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't make that change/)).toBeVisible(
    { timeout: 45000 },
  );
  expect(await versionState()).toBe("draft");
  await fresh();
  await ask("Submit the forecast for Step 37 missing benefit");
  await expect(workspace.getByText(/Which Benefit/).first()).toBeVisible({
    timeout: 45000,
  });
  await ask("Actually use " + title);
  await expect(submit).toBeEnabled({ timeout: 45000 });
  expect(await versionState()).toBe("draft");
  await submit.click();
  await expect(
    workspace.getByText("Benefit forecast submitted", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await versionState()).toBe("submitted");
  // The ordinary Benefit-page validation workflow is fixture preparation,
  // explicitly outside the new assistant path. No forecast-approval RPC used.
  await setupRpc("submit_benefit", {
    target_benefit_id: benefitId,
    target_ci_validator_membership_id: member.data.id,
  });
  await setupRpc("record_benefit_validation", {
    target_benefit_id: benefitId,
    target_validation_role: "ci",
    target_decision: "approve",
    target_rationale: "Disposable E2E fixture validation",
  });
  await fresh();
  await ask("Can we start realisation for " + title + "?");
  const start = workspace.getByRole("button", {
    name: "Approve & Start Realisation",
    exact: true,
  });
  await expect(start).toBeEnabled({ timeout: 45000 });
  expect(await benefitState()).toBe("approved");
  await start.click();
  await expect(
    workspace.getByText("Benefit realisation started", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await benefitState()).toBe("realising");
  await fresh();
  await ask("Mark " + title + " as realised.");
  const mark = workspace.getByRole("button", {
    name: "Approve & Mark Realised",
    exact: true,
  });
  await expect(mark).toBeEnabled({ timeout: 45000 });
  expect(await benefitState()).toBe("realising");
  await mark.click();
  await expect(
    workspace.getByText("Benefit marked realised", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await benefitState()).toBe("realised");
});

test("LeanAI returns, withdraws and cancels Benefits only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const setupRpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await setupRpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("unit_type", "site")
    .eq("name", fixture.siteName)
    .single();
  if (site.error) throw site.error;
  const auth = await owner.auth.getUser();
  if (auth.error || !auth.data.user)
    throw auth.error ?? new Error("No fixture owner");
  const member = await owner
    .from("organisation_memberships")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("user_id", auth.data.user.id)
    .single();
  if (member.error) throw member.error;
  const title = "Step 38 delivery improvement";
  const cancelTitle = "Step 38 duplicate improvement";
  // Fixture setup only in the disposable local organisation. These ordinary
  // Benefit-page preparation RPCs are not exposed by LeanAI's Step 38 path.
  const createDraft = (targetTitle: string) =>
    setupRpc("create_benefit_draft", {
      target_organisational_unit_id: site.data.id,
      target_title: targetTitle,
      target_description: "Improve on-time delivery",
      target_benefit_class: "non_financial",
      target_non_financial_type: "delivery",
      target_is_standalone_initiative: true,
      target_owner_membership_id: member.data.id,
    });
  const benefitId = await createDraft(title);
  const cancelId = await createDraft(cancelTitle);
  await setupRpc("update_benefit_draft", {
    target_benefit_id: benefitId,
    target_title: title,
    target_description: "Improve on-time delivery",
    target_benefit_class: "non_financial",
    target_non_financial_type: "delivery",
    target_is_standalone_initiative: true,
    target_baseline_description: "Baseline on-time rate",
    target_baseline_measure_value: 82,
    target_baseline_measure_unit: "percent",
  });
  const forecast = await setupRpc("create_benefit_forecast_draft", {
    target_benefit_id: benefitId,
    target_realisation_pattern: "one_off",
    target_forecast_start_date: "2026-01-01",
    target_forecast_end_date: "2026-12-31",
    target_target_measure_value: 95,
    target_target_measure_unit: "percent",
    target_target_date: "2026-12-31",
  });
  await setupRpc("submit_benefit_forecast", {
    target_forecast_version_id: forecast,
  });
  await setupRpc("submit_benefit", {
    target_benefit_id: benefitId,
    target_ci_validator_membership_id: member.data.id,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const fresh = async () =>
    workspace.getByRole("button", { name: "New conversation" }).click();
  const state = async (id: string) => {
    const result = await owner
      .from("improvement_benefits")
      .select("status")
      .eq("id", id)
      .single();
    if (result.error) throw result.error;
    return result.data.status;
  };
  const forecastState = async () => {
    const result = await owner
      .from("benefit_forecast_versions")
      .select("lifecycle, submitted_at")
      .eq("id", forecast)
      .single();
    if (result.error) throw result.error;
    return result.data;
  };
  const activeAssignments = async () => {
    const result = await owner
      .from("benefit_validation_assignments")
      .select("id")
      .eq("benefit_id", benefitId)
      .eq("status", "active");
    if (result.error) throw result.error;
    return result.data.length;
  };

  await ask("Hi, could you return Step 38 missing benefit to draft please?");
  await expect(workspace.getByText(/Which Benefit/).first()).toBeVisible({
    timeout: 45000,
  });
  await ask("Actually use " + title);
  const ret = workspace.getByRole("button", {
    name: "Approve & Return Benefit to Draft",
    exact: true,
  });
  await expect(ret).toBeEnabled({ timeout: 45000 });
  expect(await state(benefitId)).toBe("submitted");
  expect((await forecastState()).lifecycle).toBe("submitted");
  expect(await activeAssignments()).toBeGreaterThan(0);
  await ret.click();
  await expect(
    workspace.getByText("Benefit returned to draft", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await state(benefitId)).toBe("draft");
  expect(await forecastState()).toEqual({
    lifecycle: "draft",
    submitted_at: null,
  });
  expect(await activeAssignments()).toBe(0);

  await fresh();
  await ask("Can we withdraw " + title + "?");
  const withdraw = workspace.getByRole("button", {
    name: "Approve & Withdraw Benefit",
    exact: true,
  });
  await expect(withdraw).toBeEnabled({ timeout: 45000 });
  expect(await state(benefitId)).toBe("draft");
  await ask("Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't make that change/)).toBeVisible(
    { timeout: 45000 },
  );
  expect(await state(benefitId)).toBe("draft");

  await fresh();
  await ask("Withdraw " + title + ".");
  await expect(withdraw).toBeEnabled({ timeout: 45000 });
  expect(await state(benefitId)).toBe("draft");
  await withdraw.click();
  await expect(
    workspace.getByText("Benefit withdrawn", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await state(benefitId)).toBe("withdrawn");

  await fresh();
  await ask("Withdraw " + cancelTitle);
  await expect(withdraw).toBeEnabled({ timeout: 45000 });
  expect(await state(cancelId)).toBe("draft");
  // The named cancel action is distinct from cancelling the pending request.
  await ask("Cancel the " + cancelTitle + " benefit;");
  const cancel = workspace.getByRole("button", {
    name: "Approve & Cancel Benefit",
    exact: true,
  });
  await expect(cancel).toBeEnabled({ timeout: 45000 });
  expect(await state(cancelId)).toBe("draft");
  await cancel.click();
  await expect(
    workspace.getByText("Benefit cancelled", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await state(cancelId)).toBe("cancelled");
});

test("LeanAI updates exactly one Draft CI Project charter field after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const title = "Step 39 packing improvement";
  const otherTitle = "Step 39 other improvement";
  const create = (name: string) =>
    rpc("create_improvement_project", {
      target_title: name,
      target_unit_id: site.data.id,
      target_problem_statement: "Packing rework is too high.",
      target_objective: "Reduce unnecessary packing rework.",
    });
  const projectId = await create(title);
  const otherId = await create(otherTitle);
  const state = async (id: string) => {
    const row = await owner
      .from("ci_projects")
      .select(
        "title, status, problem_statement, objective, scope_in, scope_out, baseline_summary, target_summary, expected_impact_summary, constraints_risks, sustainment_expectation, methodology_version_id, planned_start_date, planned_end_date, priority",
      )
      .eq("id", id)
      .single();
    if (row.error) throw row.error;
    return row.data;
  };
  const before = await state(projectId);
  const beforeOther = await state(otherId);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const fresh = async () =>
    workspace.getByRole("button", { name: "New conversation" }).click();
  const approve = workspace.getByRole("button", {
    name: "Approve & Update Charter",
    exact: true,
  });
  const value = "Reduce scrap to 5%: check results, thanks.";
  await ask(
    "Hi, could you update the objective of " + title + " to " + value + "?",
  );
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await state(projectId)).toEqual(before);
  expect(await state(otherId)).toEqual(beforeOther);
  await ask("Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't make that change/)).toBeVisible(
    {
      timeout: 45000,
    },
  );
  expect(await state(projectId)).toEqual(before);

  await fresh();
  await ask("Set the objective of Step 39 missing improvement to " + value);
  await expect(workspace.getByText(/Which CI Project/).first()).toBeVisible({
    timeout: 45000,
  });
  await ask("Actually use " + otherTitle);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await state(projectId)).toEqual(before);
  expect(await state(otherId)).toEqual(beforeOther);
  await approve.click();
  await expect(
    workspace.getByText("Project charter updated", { exact: true }),
  ).toBeVisible({
    timeout: 45000,
  });
  expect(await state(projectId)).toEqual(before);
  expect(await state(otherId)).toEqual({ ...beforeOther, objective: value });

  await fresh();
  const renamed = "Step 39 renamed improvement";
  await ask("Rename " + title + " to " + renamed);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await state(projectId)).toEqual(before);
  await approve.click();
  await expect(
    workspace.getByText("Project charter updated", { exact: true }),
  ).toBeVisible({
    timeout: 45000,
  });
  expect(await state(projectId)).toEqual({ ...before, title: renamed });
});

test("LeanAI guides, corrects and approves exactly one CI Project success measure", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const title = "Step 40 packing improvement";
  const otherTitle = "Step 40 other improvement";
  const create = (name: string) =>
    rpc("create_improvement_project", {
      target_title: name,
      target_unit_id: site.data.id,
      target_problem_statement: "Packing waste is too high.",
      target_objective: "Reduce unnecessary packing waste.",
    });
  const projectId = await create(title);
  const otherId = await create(otherTitle);
  const measures = async (id: string) => {
    const result = await owner
      .from("ci_project_metrics")
      .select(
        "metric_key, display_name, unit_label, baseline_value, target_value",
      )
      .eq("organisation_id", fixture.organisationId)
      .eq("project_id", id);
    if (result.error) throw result.error;
    return result.data;
  };
  const expectNoMeasures = async () => {
    expect(await measures(projectId)).toEqual([]);
    expect(await measures(otherId)).toEqual([]);
  };
  await expectNoMeasures();
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = workspace.getByRole("button", {
    name: "Approve & Add Measure",
    exact: true,
  });
  await ask("Can we add a success measure?");
  await expect(
    workspace
      .getByText(/Which CI Project should I add the success measure to/)
      .first(),
  ).toBeVisible({ timeout: 45000 });
  await expectNoMeasures();
  await ask(title);
  await expect(
    workspace
      .getByText(/What should the success measure on .* be called/)
      .first(),
  ).toBeVisible({ timeout: 45000 });
  await expectNoMeasures();
  await workspace.getByLabel("Your answer").fill("Packing waste per shift");
  await workspace.getByRole("button", { name: "Send answers" }).click();
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expectNoMeasures();
  await ask("Cancel that, thanks");
  await expect(
    workspace.getByText(
      /OK, I won't (?:make that change|add a success measure)/,
    ),
  ).toBeVisible({ timeout: 45000 });
  await expectNoMeasures();

  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask(
    "Hi, could you add a metric called Packing waste per shift to " +
      title +
      ", unit kg, baseline 4.5, target -3?",
  );
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expectNoMeasures();
  await ask("Actually use " + otherTitle);
  await expect(
    workspace.getByText(new RegExp("· " + otherTitle + "$")).last(),
  ).toBeVisible({ timeout: 45000 });
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expectNoMeasures();
  await approve.click();
  await expect(
    workspace.getByText("Success measure added", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await measures(projectId)).toEqual([]);
  expect(await measures(otherId)).toEqual([
    {
      metric_key: expect.stringMatching(/^metric-\d+-[a-z0-9]{6}$/),
      display_name: "Packing waste per shift",
      unit_label: "kg",
      baseline_value: 4.5,
      target_value: -3,
    },
  ]);
  await expect(
    workspace.getByRole("link", { name: "Open CI Project" }).last(),
  ).toHaveAttribute("href", "/platform/projects/" + otherId);

  // A joined name is not silently accepted as a single measure.
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Add a success measure called Scrap rate and Defects to " + title);
  await expect(
    workspace
      .getByText(
        /Should I add .*Scrap rate and Defects.* as one success measure/,
      )
      .first(),
  ).toBeVisible({ timeout: 45000 });
  expect(await measures(projectId)).toEqual([]);
  await expect(approve).toHaveCount(0);
  await workspace
    .getByRole("button", { name: "No, add them one at a time", exact: true })
    .click();
  await workspace.getByRole("button", { name: "Send answers" }).click();
  await expect(
    workspace.getByText(/Add one success measure per request/),
  ).toBeVisible({ timeout: 45000 });
  expect(await measures(projectId)).toEqual([]);

  // A labelled optional answer can arrive before the required name.
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Add a success measure to " + title);
  await expect(
    workspace
      .getByText(/What should the success measure on .* be called/)
      .last(),
  ).toBeVisible({ timeout: 45000 });
  await ask("Set target to 10");
  await expect(
    workspace
      .getByText(/What should the success measure on .* be called/)
      .last(),
  ).toBeVisible({ timeout: 45000 });
  await workspace
    .getByLabel("Your answer")
    .last()
    .fill("Scrap rate and Defects");
  await workspace.getByRole("button", { name: "Send answers" }).last().click();
  await expect(
    workspace
      .getByText(
        /Should I add .*Scrap rate and Defects.* as one success measure/,
      )
      .first(),
  ).toBeVisible({ timeout: 45000 });
  await workspace
    .getByRole("button", { name: "Yes, one measure", exact: true })
    .click();
  await workspace.getByRole("button", { name: "Send answers" }).last().click();
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await measures(projectId)).toEqual([]);
  await approve.click();
  await expect(
    workspace.getByText("Success measure added", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  expect(await measures(projectId)).toEqual([
    {
      metric_key: expect.stringMatching(/^metric-\d+-[a-z0-9]{6}$/),
      display_name: "Scrap rate and Defects",
      unit_label: null,
      baseline_value: null,
      target_value: 10,
    },
  ]);
});

test("LeanAI records exactly one append-only CI Project measurement after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const result = await owner.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const methodologyId = await rpc("create_ci_project_methodology_draft", {
    target_name: "Step 41 methodology",
    target_code: "step41",
  });
  const version = await owner
    .from("ci_project_methodology_versions")
    .select("id")
    .eq("methodology_id", methodologyId)
    .single();
  if (version.error) throw version.error;
  await rpc("add_ci_project_methodology_phase", {
    target_methodology_version_id: version.data.id,
    target_phase_key: "define",
    target_title: "Define",
    target_display_order: 1,
  });
  await rpc("publish_ci_project_methodology_version", {
    target_methodology_version_id: version.data.id,
  });
  const title = "Step 41 packing improvement";
  const otherTitle = "Step 41 other improvement";
  const name = "Packing waste per hour";
  const create = async (projectTitle: string) => {
    const projectId = await rpc("create_improvement_project", {
      target_title: projectTitle,
      target_unit_id: site.data.id,
      target_problem_statement: "Packing waste is too high.",
      target_objective: "Reduce packing waste.",
    });
    await rpc("update_ci_project_draft", {
      target_project_id: projectId,
      target_methodology_version_id: version.data.id,
    });
    const metricId = await rpc("create_ci_project_metric", {
      target_project_id: projectId,
      target_metric_key: "packing-waste",
      target_display_name: name,
      target_unit_label: "kg",
      target_baseline_value: 7,
      target_target_value: 4,
    });
    await rpc("submit_project", { target_project_id: projectId });
    await rpc("approve_project", { target_project_id: projectId });
    await rpc("start_project", { target_project_id: projectId });
    return { projectId, metricId };
  };
  const first = await create(title);
  const second = await create(otherTitle);
  const records = async (metricId: string) => {
    const result = await owner
      .from("ci_project_metric_measurements")
      .select("measured_value, measured_at, note")
      .eq("organisation_id", fixture.organisationId)
      .eq("metric_id", metricId);
    if (result.error) throw result.error;
    return result.data;
  };
  const expectNoMeasurements = async () => {
    expect(await records(first.metricId)).toEqual([]);
    expect(await records(second.metricId)).toEqual([]);
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = workspace.getByRole("button", {
    name: "Approve & Record Measurement",
    exact: true,
  });
  await ask("Can we record a measurement?");
  await expect(
    workspace.getByText(/Which CI Project is the measurement for/).first(),
  ).toBeVisible({ timeout: 45000 });
  await expectNoMeasurements();
  await ask(title);
  await expect(
    workspace.getByText(/Which success measure on/).first(),
  ).toBeVisible({ timeout: 45000 });
  await expectNoMeasurements();
  await ask(name);
  await expect(
    workspace.getByText(/What value should I record for/).first(),
  ).toBeVisible({ timeout: 45000 });
  await workspace.getByLabel("Your answer").fill("4.5");
  await workspace.getByRole("button", { name: "Send answers" }).click();
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expect(
    workspace.getByText(
      /A recorded measurement cannot be edited or removed afterwards/,
    ),
  ).toBeVisible();
  await expectNoMeasurements();
  await ask("Cancel that, thanks");
  await expect(workspace.getByText(/OK, I won't/)).toBeVisible({
    timeout: 45000,
  });
  await expectNoMeasurements();

  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask(
    "Hi, could you record a measurement of -3.25 for " +
      name +
      " on " +
      title +
      " on 2020-12-30?",
  );
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expectNoMeasurements();
  await ask("Actually use " + otherTitle);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await expect(
    workspace.getByText(new RegExp("· " + otherTitle + "$")).last(),
  ).toBeVisible({
    timeout: 45000,
  });
  await expectNoMeasurements();
  await approve.click();
  await expect(
    workspace.getByText(/Measurement recorded/i).first(),
  ).toBeVisible({ timeout: 45000 });
  expect(await records(first.metricId)).toEqual([]);
  const saved = await records(second.metricId);
  expect(saved).toHaveLength(1);
  expect(saved[0]?.measured_value).toBe(-3.25);
  expect(new Date(saved[0]!.measured_at).toISOString()).toBe(
    "2020-12-30T12:00:00.000Z",
  );
  expect(saved[0]?.note).toBeNull();
  await expect(
    workspace.getByRole("link", { name: "Open CI Project" }).last(),
  ).toHaveAttribute("href", "/platform/projects/" + second.projectId);
  await expect(approve).toHaveCount(0);
  expect(await records(second.metricId)).toEqual(saved);

  // Pending approvals support grounded date/value replacements, but not notes.
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Record a measurement of 4.5 for " + name + " on " + title);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  await ask("Add a note: checked");
  await expect(
    workspace.getByText(/The pending measurement has no note/),
  ).toBeVisible({ timeout: 45000 });
  await expect(approve).toBeEnabled();
  expect(await records(first.metricId)).toEqual([]);
  await ask("on 2020-12-20");
  const replacement = workspace.getByText(
    /The new measurement proposal replaces your previous proposal/,
  );
  await expect(replacement).toBeVisible({ timeout: 45000 });
  await expect(approve).toHaveCount(1);
  await expect(approve).toBeEnabled();
  await ask("7.");
  await expect(
    workspace
      .getByText(/Enter the measured value as a number, such as 7 or 4\.5/)
      .first(),
  ).toBeVisible({ timeout: 45000 });
  await expect(replacement).toHaveCount(1);
  await expect(approve).toBeEnabled();
  expect(await records(first.metricId)).toEqual([]);
  await ask("6.25");
  await expect(replacement).toHaveCount(2, { timeout: 45000 });
  await expect(approve).toHaveCount(1);
  await expect(approve).toBeEnabled();
  expect(await records(first.metricId)).toEqual([]);
  await approve.click();
  await expect(
    workspace.getByText(/Measurement recorded/i).first(),
  ).toBeVisible({ timeout: 45000 });
  const changed = await records(first.metricId);
  expect(changed).toHaveLength(1);
  expect(changed[0]?.measured_value).toBe(6.25);
  expect(new Date(changed[0]!.measured_at).toISOString()).toBe(
    "2020-12-20T12:00:00.000Z",
  );
  expect(changed[0]?.note).toBeNull();
  expect(await records(second.metricId)).toEqual(saved);
});

test("LeanAI adds exactly one training session participant only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const r = await owner.rpc(name, args);
    if (r.error) throw r.error;
    return r.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const course = await rpc("create_training_course_draft", {
    target_name: "Step 43 Fire safety",
    target_code: "step43-fire",
  });
  const version = await owner
    .from("training_course_versions")
    .select("id")
    .eq("course_id", course)
    .eq("status", "draft")
    .single();
  if (version.error) throw version.error;
  await rpc("publish_training_course_version", {
    target_course_version_id: version.data.id,
  });
  const title = "Step 43 Fire safety refresher";
  const session = await rpc("create_training_session", {
    target_course_version_id: version.data.id,
    target_title: title,
    target_organisational_unit_id: site.data.id,
    target_capacity: 5,
  });
  const records = async () => {
    const r = await owner
      .from("training_session_participants")
      .select("id,status")
      .eq("session_id", session);
    if (r.error) throw r.error;
    return r.data;
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = workspace.getByRole("button", {
    name: "Approve & Add Participant",
    exact: true,
  });
  await ask("Add me to the " + title + " training session");
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await records()).toEqual([]);
  await ask("Cancel that");
  await expect(workspace.getByText(/OK, I won't/)).toBeVisible({
    timeout: 45000,
  });
  expect(await records()).toEqual([]);
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Invite me to " + title);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await records()).toEqual([]);
  await approve.click();
  await expect(
    workspace.getByText("Training participant added", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  await expect(
    workspace.getByRole("link", { name: "Open training session" }),
  ).toBeVisible();
  expect(await records()).toEqual([
    expect.objectContaining({ status: "invited" }),
  ]);
});

test("LeanAI removes exactly one training session participant only after approval", async ({
  page,
}) => {
  test.skip(!hasSupabaseE2e, "Requires the local Supabase stack");
  test.setTimeout(300000);
  const fixture = await ensureSkillsAuthoringOrganisation({
    aiSubscription: true,
    uniqueOwner: true,
  });
  const owner = await skillsAuthoringOwner(fixture.organisationId, fixture);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const r = await owner.rpc(name, args);
    if (r.error) throw r.error;
    return r.data;
  };
  await rpc("update_organisation_ai_settings", {
    target_ai_enabled: true,
    target_monthly_token_ceiling: 100000,
    target_web_search_enabled: false,
  });
  const site = await owner
    .from("organisation_units")
    .select("id")
    .eq("organisation_id", fixture.organisationId)
    .eq("name", fixture.siteName)
    .eq("unit_type", "site")
    .single();
  if (site.error) throw site.error;
  const course = await rpc("create_training_course_draft", {
    target_name: "Step 44 Fire safety",
    target_code: "step44-fire",
  });
  const version = await owner
    .from("training_course_versions")
    .select("id")
    .eq("course_id", course)
    .eq("status", "draft")
    .single();
  if (version.error) throw version.error;
  await rpc("publish_training_course_version", {
    target_course_version_id: version.data.id,
  });
  const title = "Step 44 Fire safety refresher";
  const session = await rpc("create_training_session", {
    target_course_version_id: version.data.id,
    target_title: title,
    target_organisational_unit_id: site.data.id,
    target_capacity: 5,
  });
  const records = async () => {
    const r = await owner
      .from("training_session_participants")
      .select("id,status")
      .eq("session_id", session);
    if (r.error) throw r.error;
    return r.data;
  };
  const membership = await owner.rpc("list_my_eligible_organisations");
  if (membership.error) throw membership.error;
  const ownerMembershipId = (
    membership.data as Array<{ organisation_id: string; membership_id: string }>
  ).find(
    (entry) => entry.organisation_id === fixture.organisationId,
  )?.membership_id;
  if (!ownerMembershipId) throw new Error("No test owner membership");
  await rpc("add_training_session_participant", {
    target_session_id: session,
    target_membership_id: ownerMembershipId,
  });
  const invited = await records();
  expect(invited).toEqual([expect.objectContaining({ status: "invited" })]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginAsOnboardingUser(page, fixture, {
    organisationName: fixture.organisationName,
  });
  await page.goto("/platform/leanai");
  await expandDesktopSidebarIfCollapsed(page);
  const workspace = page.getByTestId("leanai-workspace");
  const scope = workspace.getByTestId("leanai-workspace-scope");
  if ((await scope.textContent())?.trim() !== fixture.siteName)
    await selectPlatformActiveSite(page, fixture.siteName);
  await expect(scope).toHaveText(fixture.siteName);
  const ask = async (message: string) => {
    await workspace.getByRole("textbox", { name: "Ask LeanAI" }).fill(message);
    await workspace.getByRole("button", { name: "Send", exact: true }).click();
  };
  const approve = workspace.getByRole("button", {
    name: "Approve & Remove Participant",
    exact: true,
  });
  await ask("Remove me from the " + title + " training session");
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await records()).toEqual(invited);
  await ask("Cancel that");
  await expect(workspace.getByText(/OK, I won't/)).toBeVisible({
    timeout: 45000,
  });
  expect(await records()).toEqual(invited);
  await workspace.getByRole("button", { name: "New conversation" }).click();
  await ask("Please remove me from " + title);
  await expect(approve).toBeEnabled({ timeout: 45000 });
  expect(await records()).toEqual(invited);
  await approve.click();
  await expect(
    workspace.getByText("Training participant removed", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  await expect(
    workspace.getByRole("link", { name: "Open training session" }),
  ).toBeVisible();
  expect(await records()).toEqual([
    { id: invited[0]!.id, status: "cancelled" },
  ]);
});
