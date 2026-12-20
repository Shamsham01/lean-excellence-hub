import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { AiCreditPeriodPanel } from "@/components/settings/ai-credit-period-panel";
import {
  LEANAI_CREDIT_MICRO_GBP_PER_CREDIT,
  LEH_AI_CREDIT_POLICY_ENFORCED,
  formatLeanAiAllowanceGbp,
  leanAiAllowanceStatus,
  resolvePooledMonthlyCreditAllowance,
} from "@/modules/billing/leanai-credit-policy";

afterEach(cleanup);

it("scales allowances by billed site and retains the ledger's GBP units", () => {
  expect(LEH_AI_CREDIT_POLICY_ENFORCED).toBe(true);
  expect(LEANAI_CREDIT_MICRO_GBP_PER_CREDIT).toBe(1000);
  expect(formatLeanAiAllowanceGbp(5000)).toBe("£5");
  expect(formatLeanAiAllowanceGbp(1)).toBe("£0.001");
  expect(
    resolvePooledMonthlyCreditAllowance({
      planCode: "essentials",
      siteQuantity: 3,
    }),
  ).toBe(90000);
  expect(
    resolvePooledMonthlyCreditAllowance({ planCode: null, siteQuantity: 3 }),
  ).toBe(0);
  for (const planCode of ["professional", "founder", "enterprise"] as const) {
    expect(
      resolvePooledMonthlyCreditAllowance({ planCode, siteQuantity: 2 }),
    ).toBe(120000);
  }
});

it("warns at 80% and blocks at the consumed allowance", () => {
  expect(leanAiAllowanceStatus(5000, 3999)).toBe("available");
  expect(leanAiAllowanceStatus(5000, 4000)).toBe("warning");
  expect(leanAiAllowanceStatus(5000, 5000)).toBe("reached");
  expect(leanAiAllowanceStatus(5000, 5100)).toBe("reached");
});

it("shows allowance, use and remaining in GBP with the reset time and cap state", () => {
  render(
    <AiCreditPeriodPanel
      summary={{
        period_start: "2026-12-01T00:00:00Z",
        period_end: "2027-01-01T00:00:00Z",
        allowance_credits: 30000,
        reserved_credits: 0,
        consumed_credits: 30000,
        remaining_credits: 0,
        enforcement_enabled: true,
      }}
      loadError={null}
    />,
  );
  const panel = screen.getByTestId("ai-credit-period-panel");
  expect(panel).toHaveTextContent("Allowance£30.00");
  expect(panel).toHaveTextContent("Used£30.00");
  expect(panel).toHaveTextContent("Remaining£0.00");
  expect(panel).toHaveTextContent("1 January 2027");
  expect(panel).toHaveTextContent("Usage limit reached");
  expect(panel).not.toHaveTextContent("30000");
});
