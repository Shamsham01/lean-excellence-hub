import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TrialAccessBanner } from "@/components/trial/trial-access-banner";
import { TrialSetupChecklist } from "@/components/trial/trial-setup-checklist";
import { billingProviderIdForUse } from "@/modules/billing/provider-ids";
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
  leanAiCreditCap: 5000,
  nextStep: {
    done: false,
    key: "areas",
    label: "Areas and structure",
    progress: "not_done",
    route: "/onboarding/setup?step=structure",
  },
  planCode: "professional",
  readOnly: false,
  setup: [
    {
      done: true,
      key: "organisation_site",
      label: "Organisation and site details",
      progress: "done",
      route: "/onboarding/setup?step=organisation",
    },
    {
      done: false,
      key: "areas",
      label: "Areas and structure",
      progress: "not_done",
      route: "/onboarding/setup?step=structure",
    },
  ],
  siteLimit: 1,
  status: "provisioned",
};

describe("billing provider ids", () => {
  it("treats a synthetic trial id as absent", () => {
    expect(billingProviderIdForUse("internal-trial:org")).toBeNull();
    expect(billingProviderIdForUse("  ")).toBeNull();
    expect(billingProviderIdForUse(null)).toBeNull();
    expect(billingProviderIdForUse("cus_x")).toBe("cus_x");
  });
});

describe("trial guidance", () => {
  it("tells LeanAI the next recorded step and does not invent one", () => {
    const facts = trialGuidanceFacts(trial);
    expect(facts.join("\n")).toContain(
      "This organisation is on a 30-day professional trial.",
    );
    expect(facts.join("\n")).toContain("Europe/London");
    expect(facts.join("\n")).not.toContain("2026-12-20T00:00:00.000Z");
    expect(facts.join("\n")).toContain("you've started X");
    expect(facts.join("\n")).toContain(
      "Next setup step from recorded data: Areas and structure.",
    );
    expect(facts.join("\n")).toContain("£5");
    expect(trialGuidanceFacts({ active: false })).toEqual([]);
  });

  it("maps stored conflicts to one continue message", () => {
    const domain = trialSubmitFailure({
      code: "23505",
      message: "a trial is already registered for this email domain",
    });
    const email = trialSubmitFailure({
      code: "23505",
      message: "a trial is already registered for this email",
    });
    expect(domain.message).toBe(email.message);
    expect(domain.message).toMatch(/create your account/i);
    expect(trialSubmitFailure({ code: "P0001" }).status).toBe(429);
  });
});

describe("trial access banner", () => {
  it("shows the days left during the trial", () => {
    const view = render(<TrialAccessBanner trial={trial} />);
    expect(view.getByTestId("trial-access-banner")).toHaveTextContent(
      "12 days left",
    );
    expect(view.getByTestId("trial-access-banner")).toHaveTextContent("£5");
  });

  it("shows the read-only state after expiry", () => {
    const view = render(
      <TrialAccessBanner trial={{ ...trial, readOnly: true, daysLeft: 0 }} />,
    );
    expect(view.getByTestId("trial-access-banner")).toHaveTextContent(
      "read-only",
    );
    expect(
      view.getByRole("link", { name: "Contact us to continue" }),
    ).toHaveAttribute("href", "/demo");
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
