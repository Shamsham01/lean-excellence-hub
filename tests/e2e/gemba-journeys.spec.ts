import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { signInAsDemoUser } from "./helpers/demo-auth";
import { chooseFirstApplicableUnit } from "./helpers/applicable-units";
import {
  clickGembaCompleteWalk,
  expectNoGembaCompleteWalk,
} from "./helpers/responsive-complete-control";
import {
  clickExecutionStartSubmit,
  expectExecutionHeaderLayout,
  selectFirstExecutionUnit,
} from "./helpers/execution-unit-select";
import {
  openGembaAddPrompt,
  openGembaAddSection,
} from "./helpers/form-dialogs";
import {
  expectGembaBrowserHistoryPrompt,
  expectGembaPromptHeading,
  fillGembaWalkNotesExpectSaved,
  navigateGembaPrompt,
} from "./helpers/gemba-walk-navigation";
import { DEMO_GEMBA_DEFINITION } from "../../scripts/demo-seed/constants";

const hasSupabaseE2e = process.env.E2E_WITH_SUPABASE === "1";

test.describe("Milestone 6 Gemba journeys", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(60_000);

  test.skip(
    !hasSupabaseE2e,
    "Requires E2E_WITH_SUPABASE=1 and demo seed applied (npm run db:reset && npm run db:seed-demo)",
  );

  test("admin: overview and definition detail", async ({ page }) => {
    await signInAsDemoUser(page, "admin");
    await page.goto("/platform/gemba");

    await expect(
      page.getByRole("heading", { name: "Gemba walks" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Walks in progress" }),
    ).toBeVisible();
    await page.getByTestId("gemba-analytics-insights-toggle").click();
    await expect(page.getByText("Completed walks")).toBeVisible();

    await page.getByRole("link", { name: "Definitions" }).click();
    await expect(page).toHaveURL(/\/platform\/gemba\/definitions/);
    await expect(page.getByText(DEMO_GEMBA_DEFINITION.name)).toBeVisible();

    await page.getByRole("link", { name: DEMO_GEMBA_DEFINITION.name }).click();
    await expect(
      page.getByRole("heading", { name: DEMO_GEMBA_DEFINITION.name }),
    ).toBeVisible();
    await expectExecutionHeaderLayout(page, {
      managementTestId: "gemba-management-actions",
      executionTestId: "gemba-execution-actions",
      unitSelectTestId: "gemba-unit-select",
      submitTestId: "gemba-start-walk",
    });
    await selectFirstExecutionUnit(page, "gemba-unit-select");
    await expect(page.getByTestId("gemba-start-walk-open")).toBeEnabled();
  });

  test("admin: walk history shows completed demo walk", async ({ page }) => {
    await signInAsDemoUser(page, "admin");
    await page.goto("/platform/gemba/history");
    await expect(
      page.getByRole("heading", { name: "Gemba history" }),
    ).toBeVisible();
    await expect(page.getByText(DEMO_GEMBA_DEFINITION.name)).toBeVisible();
  });

  test("admin: walk notes persist across navigation, refresh, and complete", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsDemoUser(page, "admin");
    await page.goto("/platform/gemba/definitions");
    await page.getByRole("link", { name: "Manual", exact: true }).click();

    const name = `E2E Gemba Notes ${Date.now()}`;
    const firstPrompt = `What abnormal condition is visible? ${Date.now()}`;
    const secondPrompt = `What help does the team need? ${Date.now()}`;
    const typedNotes = "Typed floor observation from packing.";
    const filledNotes = `${typedNotes} Pasted follow-up: labels drifting.`;

    await page.getByLabel("Name").fill(name);
    await chooseFirstApplicableUnit(page);
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    await openGembaAddSection(page);
    await page.getByLabel("Section title").fill("Safety");
    await page.getByRole("button", { name: "Add section" }).click();
    await expect(page.getByTestId("authoring-section")).toContainText("Safety");

    await openGembaAddPrompt(page);
    await page.getByTestId("gemba-question-prompt").fill(firstPrompt);
    await page.getByRole("button", { name: "Add prompt" }).click();
    await expect(page.getByTestId("gemba-add-prompt-dialog")).toBeHidden({
      timeout: 15_000,
    });
    await expect(page.getByTestId("authoring-question")).toHaveCount(1);

    await openGembaAddPrompt(page);
    await page.getByTestId("gemba-question-prompt").fill(secondPrompt);
    await page.getByRole("button", { name: "Add prompt" }).click();
    await expect(page.getByTestId("gemba-add-prompt-dialog")).toBeHidden({
      timeout: 15_000,
    });
    await expect(page.getByTestId("authoring-question")).toHaveCount(2);

    await page.getByTestId("publish-gemba-definition").click();
    await expect(page.getByText(/v1 · published/i)).toBeVisible();

    await selectFirstExecutionUnit(page, "gemba-unit-select");
    await clickExecutionStartSubmit(page, "gemba-start-walk");
    await expect(page).toHaveURL(/\/platform\/gemba\/walks\//);
    await expect(page.getByTestId("gemba-walk-workspace")).toBeVisible();
    await expect(page).toHaveURL(/prompt=/, { timeout: 15_000 });
    await expectGembaPromptHeading(page, firstPrompt);

    const notes = page.getByTestId("gemba-walk-notes");
    await expect(notes).toBeVisible();
    await notes.click();
    await notes.pressSequentially(typedNotes);
    await expect(notes).toHaveValue(typedNotes);
    await notes.fill(filledNotes);
    await expect(notes).toHaveValue(filledNotes);
    await fillGembaWalkNotesExpectSaved(page, filledNotes);

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: secondPrompt }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: firstPrompt }),
    ).toBeVisible();
    await expect(notes).toHaveValue(filledNotes);

    const walkUrl = page.url();
    await page.reload();
    await expect(page.getByTestId("gemba-walk-notes")).toHaveValue(filledNotes);

    await page.goto("/platform/gemba");
    await expect(page.getByTestId("gemba-overview-page")).toBeVisible();
    const overviewResumeLink = page
      .getByTestId("gemba-active-walk-list")
      .getByRole("link")
      .filter({ hasText: name });
    await expect(overviewResumeLink).toBeVisible();
    await expect(overviewResumeLink).toContainText("Resume walk");

    await page.goto("/platform/gemba/history");
    await expect(page.getByTestId("gemba-history-page")).toBeVisible();
    const historyResumeLink = page
      .getByTestId("gemba-history-active-walk-list")
      .getByRole("link")
      .filter({ hasText: name });
    await expect(historyResumeLink).toBeVisible();
    await expect(historyResumeLink).toContainText("Resume walk");

    await page.goto(walkUrl);
    await expect(page.getByTestId("gemba-walk-notes")).toHaveValue(filledNotes);

    await clickGembaCompleteWalk(page);
    await expect(
      page.getByTestId("gemba-completion-required-unanswered"),
    ).toHaveText("Required prompts unanswered: 1");
    await expect(page.getByTestId("gemba-confirm-complete")).toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();

    await navigateGembaPrompt(page, "Next", secondPrompt);
    await fillGembaWalkNotesExpectSaved(page, "Second prompt notes.");

    await clickGembaCompleteWalk(page);
    await expect(
      page.getByTestId("gemba-completion-required-unanswered"),
    ).toHaveText("Required prompts unanswered: 0");
    await page.getByTestId("gemba-confirm-complete").click();
    await expect(
      page.getByRole("heading", { name: "Gemba walk summary" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "History" }).click();
    await expect(
      page.getByRole("heading", { name: "Gemba history" }),
    ).toBeVisible();
    await expect(page.getByText(name)).toBeVisible();
    await page.getByRole("link", { name }).click();
    await expect(
      page.getByRole("heading", { name: "Gemba walk summary" }),
    ).toBeVisible();
  });

  test("admin: observations, prompt resume, cleanup, and completed summary", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsDemoUser(page, "admin");
    await page.goto("/platform/gemba/definitions");
    await page.getByRole("link", { name: "Manual", exact: true }).click();

    const name = `E2E Gemba Observations ${Date.now()}`;
    const firstPrompt = `What abnormal condition is visible? ${Date.now()}`;
    const secondPrompt = `What help does the team need? ${Date.now()}`;
    const firstNotes = "Question 1 notes stay intact through observation work.";
    const observationText =
      "Packing labels are drifting on lane two during changeover.";
    const editedText =
      "Packing labels drift during changeover and need a visual standard.";
    const secondObservation = "Temporary second observation for deletion.";
    const bulkOne = "First bulk cleanup observation.";
    const bulkTwo = "Second bulk cleanup observation.";
    const summaryNotes = "Walk complete. One intentional observation remains.";

    await page.getByLabel("Name").fill(name);
    await chooseFirstApplicableUnit(page);
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    await openGembaAddSection(page);
    await page.getByLabel("Section title").fill("Safety");
    await page.getByRole("button", { name: "Add section" }).click();
    await expect(page.getByTestId("authoring-section")).toContainText("Safety");

    await openGembaAddPrompt(page);
    const promptDialog = page.getByTestId("gemba-add-prompt-dialog");
    await promptDialog.getByTestId("gemba-question-prompt").fill(firstPrompt);
    await promptDialog.getByRole("button", { name: "Add prompt" }).click();
    await expect(promptDialog).toBeHidden({
      timeout: 15_000,
    });
    await expect(page.getByTestId("authoring-question")).toHaveCount(1);
    await openGembaAddPrompt(page);
    await promptDialog.getByTestId("gemba-question-prompt").fill(secondPrompt);
    await promptDialog.getByRole("button", { name: "Add prompt" }).click();
    await expect(page.getByTestId("gemba-add-prompt-dialog")).toBeHidden({
      timeout: 15_000,
    });
    await page.getByTestId("publish-gemba-definition").click();
    await expect(page.getByText(/v1 · published/i)).toBeVisible();

    await selectFirstExecutionUnit(page, "gemba-unit-select");
    await clickExecutionStartSubmit(page, "gemba-start-walk");
    await expect(page.getByTestId("gemba-walk-workspace")).toBeVisible();
    await expect(page.getByTestId("gemba-walk-status")).toHaveText(
      "In progress",
    );
    await expect(page).toHaveURL(/prompt=/, { timeout: 15_000 });
    await expectGembaPromptHeading(page, firstPrompt);

    await fillGembaWalkNotesExpectSaved(page, firstNotes);
    const firstPromptUrl = page.url();

    await navigateGembaPrompt(page, "Next", secondPrompt);
    const secondPromptUrl = page.url();
    await expect(
      page.getByRole("button", { name: "Next", exact: true }),
    ).toBeDisabled();

    await expectGembaBrowserHistoryPrompt(
      page,
      "back",
      firstPrompt,
      firstPromptUrl,
    );
    await expectGembaBrowserHistoryPrompt(
      page,
      "forward",
      secondPrompt,
      secondPromptUrl,
    );

    await page.reload();
    await expect(page.getByRole("heading", { name: secondPrompt })).toBeVisible(
      { timeout: 15_000 },
    );

    const issuePill = page.getByRole("button", { name: "Issue", exact: true });
    await issuePill.click();
    await expect(issuePill).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("No action raised")).toBeVisible();
    await issuePill.click();
    await expect(issuePill).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("gemba-capture-observation").click();
    await page
      .getByTestId("gemba-observation-type-improvement_opportunity")
      .click();
    await expect(page.getByTestId("gemba-observation-list")).not.toContainText(
      observationText,
    );
    await expect(page.getByTestId("gemba-observation-save")).toBeDisabled();

    await page.getByTestId("gemba-observation-text").fill(observationText);
    await page.getByTestId("gemba-observation-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      observationText,
    );
    await expect(
      page
        .getByTestId("gemba-observation-list")
        .getByText("Improvement opportunity", { exact: true }),
    ).toBeVisible();

    await clickGembaCompleteWalk(page);
    await expect(
      page.getByTestId("gemba-completion-observation-count"),
    ).toContainText("Observations: 1");
    await expect(
      page.getByTestId("gemba-completion-observation-count"),
    ).toContainText("Improvement opportunity 1");
    await expect(
      page.getByTestId("gemba-completion-required-unanswered"),
    ).toHaveText("Required prompts unanswered: 1");
    await expect(page.getByTestId("gemba-confirm-complete")).toBeDisabled();
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.reload();
    await expect(
      page.getByRole("heading", { name: secondPrompt }),
    ).toBeVisible();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      observationText,
    );

    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByTestId("gemba-observation-edit-text").fill(editedText);
    await page.getByTestId("gemba-observation-edit-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      editedText,
    );

    const fixturePath = join(tmpdir(), "gemba-observation-evidence.txt");
    writeFileSync(fixturePath, "observation evidence fixture");
    const observationCard = page
      .getByRole("listitem")
      .filter({ hasText: editedText });
    await observationCard
      .getByTestId("evidence-file-input")
      .setInputFiles(fixturePath);
    await expect(observationCard.getByText("Evidence attached")).toBeVisible();
    await expect(
      observationCard.getByText("gemba-observation-evidence.txt"),
    ).toBeVisible();

    await page.getByTestId("gemba-capture-observation").click();
    await page.getByTestId("gemba-observation-type-issue").click();
    await page.getByTestId("gemba-observation-text").fill(secondObservation);
    await page.getByTestId("gemba-observation-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      secondObservation,
    );
    await page
      .getByRole("listitem")
      .filter({ hasText: secondObservation })
      .getByRole("button", { name: "Delete" })
      .click();
    await page.getByTestId("gemba-confirm-delete").click();
    await expect(page.getByTestId("gemba-observation-list")).not.toContainText(
      secondObservation,
    );

    await page.getByTestId("gemba-capture-observation").click();
    await page.getByTestId("gemba-observation-type-issue").click();
    await page.getByTestId("gemba-observation-text").fill(bulkOne);
    await page.getByTestId("gemba-observation-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      bulkOne,
    );

    await page.getByTestId("gemba-capture-observation").click();
    await page.getByTestId("gemba-observation-type-issue").click();
    await page.getByTestId("gemba-observation-text").fill(bulkTwo);
    await page.getByTestId("gemba-observation-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      bulkTwo,
    );

    await page
      .getByRole("listitem")
      .filter({ hasText: bulkOne })
      .getByRole("checkbox")
      .click();
    await page
      .getByRole("listitem")
      .filter({ hasText: bulkTwo })
      .getByRole("checkbox")
      .click();
    await page.getByTestId("gemba-delete-selected").click();
    await page.getByTestId("gemba-confirm-delete").click();
    await expect(page.getByTestId("gemba-observation-list")).not.toContainText(
      bulkOne,
    );
    await expect(page.getByTestId("gemba-observation-list")).not.toContainText(
      bulkTwo,
    );
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      editedText,
    );

    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: firstPrompt }),
    ).toBeVisible();
    await expect(page.getByTestId("gemba-walk-notes")).toHaveValue(firstNotes);

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: secondPrompt }),
    ).toBeVisible();
    await fillGembaWalkNotesExpectSaved(
      page,
      "Second prompt notes after observation cleanup.",
    );

    await clickGembaCompleteWalk(page);
    await expect(
      page.getByTestId("gemba-completion-observation-count"),
    ).toContainText("Observations: 1");
    await expect(
      page.getByTestId("gemba-completion-observation-count"),
    ).toContainText("Improvement opportunity 1");
    await expect(
      page.getByTestId("gemba-completion-required-unanswered"),
    ).toHaveText("Required prompts unanswered: 0");
    await page.getByTestId("gemba-summary-notes").fill(summaryNotes);
    await page.getByTestId("gemba-confirm-complete").click();
    await expect(
      page.getByRole("heading", { name: "Gemba walk summary" }),
    ).toBeVisible();
    await expect(page.getByTestId("gemba-walk-status")).toHaveText("Completed");
    await expect(page.getByTestId("gemba-summary-notes")).toHaveText(
      summaryNotes,
    );
    await expect(page.getByText("Improvement opportunity")).toBeVisible();
    await expect(page.getByText(editedText)).toBeVisible();
    await expect(page.getByText(bulkOne)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);

    await page.getByRole("link", { name: "History" }).click();
    await expect(page.getByText("Completed").first()).toBeVisible();
    await page.getByRole("link", { name }).click();
    await expect(page.getByText(editedText)).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  });

  test("admin: completing a prompt-scoped walk shows the summary and image evidence", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsDemoUser(page, "admin");
    await page.goto("/platform/gemba/definitions");
    await page.getByRole("link", { name: "Manual", exact: true }).click();

    const name = `E2E Gemba Prompt Complete ${Date.now()}`;
    const firstPrompt = `What abnormal condition is visible? ${Date.now()}`;
    const secondPrompt = `What help does the team need? ${Date.now()}`;
    const observationText = "Visual standard missing on the packing lane.";
    const summaryNotes =
      "Completed from the second prompt with photo evidence.";
    const fixtureDirectory = join(
      fileURLToPath(new URL(".", import.meta.url)),
      "../fixtures/maturity-evidence",
    );
    const imagePath = join(fixtureDirectory, "sample.webp");

    await page.getByLabel("Name").fill(name);
    await chooseFirstApplicableUnit(page);
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    await openGembaAddSection(page);
    await page.getByLabel("Section title").fill("Safety");
    await page.getByRole("button", { name: "Add section" }).click();
    await expect(page.getByTestId("authoring-section")).toContainText("Safety");

    await openGembaAddPrompt(page);
    const promptDialog = page.getByTestId("gemba-add-prompt-dialog");
    await promptDialog.getByTestId("gemba-question-prompt").fill(firstPrompt);
    await promptDialog.getByRole("button", { name: "Add prompt" }).click();
    await expect(promptDialog).toBeHidden({
      timeout: 15_000,
    });
    await expect(page.getByTestId("authoring-question")).toHaveCount(1);
    await openGembaAddPrompt(page);
    await promptDialog.getByTestId("gemba-question-prompt").fill(secondPrompt);
    await promptDialog.getByRole("button", { name: "Add prompt" }).click();
    await expect(page.getByTestId("gemba-add-prompt-dialog")).toBeHidden({
      timeout: 15_000,
    });
    await page.getByTestId("publish-gemba-definition").click();
    await expect(page.getByText(/v1 · published/i)).toBeVisible();

    await selectFirstExecutionUnit(page, "gemba-unit-select");
    await clickExecutionStartSubmit(page, "gemba-start-walk");
    await expect(page.getByTestId("gemba-walk-workspace")).toBeVisible();

    await fillGembaWalkNotesExpectSaved(page, "First prompt notes.");
    await navigateGembaPrompt(page, "Next", secondPrompt);

    const actionNotes = `Inspect the photographed obstruction ${Date.now()}`;
    await fillGembaWalkNotesExpectSaved(page, actionNotes);
    await page.getByTestId("evidence-file-input").setInputFiles(imagePath);
    await expect(page.getByText("Evidence attached")).toBeVisible();
    await expect(page.getByText("sample.webp")).toBeVisible();
    await expect(page.getByTestId("evidence-gallery")).toBeVisible();
    const photo = page
      .getByTestId(/^evidence-item-/)
      .filter({ hasText: "sample.webp" });
    const photoTestId = await photo.getAttribute("data-testid");
    if (!photoTestId)
      throw new Error("The uploaded photo has no attachment ID.");
    await page.getByTestId("gemba-raise-action").click();
    const dialog = page.getByTestId("actions-create-dialog");
    await expect(
      dialog.getByLabel("Title", { exact: false }).first(),
    ).toHaveValue(actionNotes);
    await expect(dialog.getByLabel("Description", { exact: true })).toHaveValue(
      actionNotes,
    );
    await expect(
      dialog.getByText("Observation evidence: sample.webp"),
    ).toBeVisible();
    await dialog
      .getByTestId("action-create-assignee")
      .selectOption({ index: 1 });
    await dialog.getByTestId("action-create-due").fill("2030-01-01");
    await dialog.getByTestId("actions-create-submit").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("gemba-observation-action-count")).toHaveText(
      "1 action",
    );

    const planner = await page.context().newPage();
    try {
      await planner.goto("/platform/actions");
      // Click the row's open button (not the row wrapper) so Playwright waits
      // until it is enabled after hydration before tapping it.
      await planner
        .getByTestId(/^action-planner-card-/)
        .filter({ hasText: actionNotes })
        .getByRole("button", { name: actionNotes })
        .click();
      await planner.getByRole("tab", { name: "Evidence" }).click();
      await expect(
        planner
          .getByTestId("action-detail-sheet-body")
          .getByTestId(photoTestId)
          .getByText("sample.webp", { exact: true }),
      ).toBeVisible();
    } finally {
      await planner.close();
    }

    await page.getByTestId("gemba-capture-observation").click();
    await page
      .getByTestId("gemba-observation-type-improvement_opportunity")
      .click();
    await page.getByTestId("gemba-observation-text").fill(observationText);
    await page.getByTestId("gemba-observation-save").click();
    await expect(page.getByTestId("gemba-observation-list")).toContainText(
      observationText,
    );

    await clickGembaCompleteWalk(page);
    await expect(
      page.getByTestId("gemba-completion-required-unanswered"),
    ).toHaveText("Required prompts unanswered: 0");
    await page.getByTestId("gemba-summary-notes").fill(summaryNotes);
    await page.getByTestId("gemba-confirm-complete").click();

    await expect(page.getByTestId("workspace-load-error")).toHaveCount(0);
    await expect(page.getByTestId("gemba-walk-summary")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Gemba walk summary" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/platform\/gemba\/walks\/[0-9a-f-]+$/i);
    expect(new URL(page.url()).searchParams.has("prompt")).toBe(false);
    await expect(page.getByTestId("gemba-walk-status")).toHaveText("Completed");
    await expect(page.getByTestId("gemba-summary-notes")).toHaveText(
      summaryNotes,
    );
    await expect(page.getByText(observationText)).toBeVisible();
    await expect(page.getByText("sample.webp")).toBeVisible();
    await expect(page.getByTestId("evidence-gallery")).toBeVisible();
    await expect(page.locator('[data-evidence-kind="image"]')).toBeVisible();
    await expectNoGembaCompleteWalk(page);
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("workspace-load-error")).toHaveCount(0);
    await expect(page.getByTestId("gemba-walk-summary")).toBeVisible();
    await expect(page.getByTestId("gemba-walk-status")).toHaveText("Completed");
    await expect(page.getByText("sample.webp")).toBeVisible();
    await expect(page.locator('[data-evidence-kind="image"]')).toBeVisible();
    await expectNoGembaCompleteWalk(page);
    expect(new URL(page.url()).searchParams.has("prompt")).toBe(false);
  });
});
