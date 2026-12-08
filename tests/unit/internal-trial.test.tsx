import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TrialAccessBanner } from "@/components/trial/trial-access-banner";
import { TrialSetupChecklist } from "@/components/trial/trial-setup-checklist";
import { trialGuidanceFacts } from "@/modules/trial/facts";
import type { ActiveOrganisationTrial } from "@/modules/trial/schema";
import { trialSubmitFailure } from "@/modules/trial/submit-result";

afterEach(() => {
  cleanup();
});

const trial: ActiveOrganisationTrial = {
  active: true,
  daysLeft: 12,
  expiresAt: "2026-12-20T00:00:00.000Z",
  leanAiCreditCap: 30000,
  nextStep: {
    done: false,
    key: "areas",
    label: "Areas and structure",
    route: "/onboarding/setup?step=structure",
  },
  planCode: "professional",
  readOnly: false,
  setup: [
    {
      done: true,
      key: "organisation_site",
      label: "Organisation and site details",
      route: "/onboarding/setup?step=organisation",
    },
    {
      done: false,
      key: "areas",
      label: "Areas and structure",
      route: "/onboarding/setup?step=structure",
    },
  ],
  siteLimit: 1,
  status: "provisioned",
};

describe("trial guidance", () => {
  it("tells LeanAI the next recorded step and does not invent one", () => {
    const facts = trialGuidanceFacts(trial);
    expect(facts.join("\n")).toContain(
      "Next setup step from recorded data: Areas and structure.",
    );
    expect(facts.join("\n")).toContain("30000");
    expect(trialGuidanceFacts({ active: false })).toEqual([]);
  });

  it("maps stored conflicts without leaking a database error", () => {
    expect(
      trialSubmitFailure({
        code: "23505",
        message: "a trial is already registered for this email domain",
      }).message,
    ).toMatch(/company email domain/);
    expect(trialSubmitFailure({ code: "P0001" }).status).toBe(429);
  });
});

describe("trial access banner", () => {
  it("shows the days left during the trial", () => {
    const view = render(<TrialAccessBanner trial={trial} />);
    expect(view.getByTestId("trial-access-banner")).toHaveTextContent(
      "12 days left",
    );
  });

  it("shows the read-only state after expiry", () => {
    const view = render(
      <TrialAccessBanner trial={{ ...trial, readOnly: true, daysLeft: 0 }} />,
    );
    expect(view.getByTestId("trial-access-banner")).toHaveTextContent(
      "read-only",
    );
    expect(
      view.getByRole("link", { name: "Subscribe to continue" }),
    ).toHaveAttribute("href", "/platform/settings/billing");
  });

  it("lists the setup steps in order", () => {
    render(
      <TrialSetupChecklist nextStep={trial.nextStep} steps={trial.setup} />,
    );
    expect(screen.getByTestId("trial-setup-checklist")).toHaveTextContent(
      "Next: Areas and structure.",
    );
  });
});
