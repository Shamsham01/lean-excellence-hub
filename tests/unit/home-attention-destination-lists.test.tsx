import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BenefitsAwaitingValidationList } from "@/components/benefits/benefits-awaiting-validation-list";
import { SuggestionPortfolio } from "@/components/suggestions/suggestion-portfolio";
import type { BenefitPortfolioItem } from "@/lib/benefits/types";
import type { SuggestionPortfolioItem } from "@/lib/suggestions/types";
import { parseSuggestionPortfolioSearchParams } from "@/lib/suggestions/suggestion-portfolio-query";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/app/(platform)/site-context/actions", () => ({
  setActiveSiteContext: vi.fn(async () => ({ ok: true })),
}));

afterEach(() => {
  cleanup();
});

function suggestion(
  id: string,
  status: string,
  title: string,
): SuggestionPortfolioItem {
  return {
    id,
    suggestion_number: id.toUpperCase(),
    title,
    status,
    category_name_snapshot: null,
    programme_name_snapshot: null,
    origin_unit_name_snapshot: "Packing",
    submitted_at: "2026-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    active_reviewer_member_id: null,
    active_reviewer_display_name: null,
    active_reviewer_assignment_kind: null,
    active_reviewer_assigned_at: null,
    is_active_reviewer: false,
    can_review: false,
    can_manage_review: false,
  };
}

function benefit(id: string, title: string): BenefitPortfolioItem {
  return {
    id,
    benefit_number: null,
    title,
    status: "submitted",
    benefit_class: "non_financial",
    financial_type: null,
    non_financial_type: "quality",
    category_id: null,
    organisational_unit_id: "unit",
    owner_membership_id: "owner",
    reporting_currency_snapshot: null,
    planned_realisation_start: null,
    planned_realisation_end: null,
    current_forecast_version_id: null,
    forecast_total_amount: null,
    forecast_lifecycle: null,
    validated_realised_total: null,
    portfolio_allocation_percentage: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };
}

describe("home attention destination lists", () => {
  it("shows the suggestion portfolio filtered to awaiting review", () => {
    render(
      <SuggestionPortfolio
        items={[
          suggestion("submitted-idea", "submitted", "Reduce changeover"),
          suggestion("review-idea", "under_review", "Label the rack"),
        ]}
        totalCount={2}
        page={1}
        pageSize={25}
        filters={parseSuggestionPortfolioSearchParams({
          status: "awaiting_review",
        })}
        filterOptions={{ programmes: [], categories: [], originUnits: [] }}
      />,
    );

    expect(screen.getByTestId("suggestion-portfolio-status")).toHaveValue(
      "awaiting_review",
    );
    expect(
      screen.getByTestId("suggestion-portfolio-awaiting-review-note"),
    ).toHaveTextContent("Submitted and under review.");
    expect(
      screen.getByTestId("suggestion-portfolio-total-count"),
    ).toHaveTextContent("2 suggestions");
    expect(
      screen.getByTestId("suggestion-portfolio-item-submitted-idea"),
    ).toHaveTextContent("Reduce changeover");
    expect(
      screen.getByTestId("suggestion-portfolio-item-submitted-idea"),
    ).toHaveTextContent("Submitted");
    expect(
      screen.getByTestId("suggestion-portfolio-item-review-idea"),
    ).toHaveTextContent("Label the rack");
    expect(
      screen.getByTestId("suggestion-portfolio-item-review-idea"),
    ).toHaveTextContent("Under Review");
  });

  it("shows submitted benefits and realisation entries as one awaiting-validation total", () => {
    render(
      <BenefitsAwaitingValidationList
        benefits={[benefit("benefit-1", "Scrap reduction")]}
        benefitTotalCount={1}
        benefitPage={1}
        benefitPageSize={25}
        entries={[
          {
            id: "entry-1",
            benefitId: "benefit-2",
            benefitNumber: "BEN-2",
            benefitTitle: "Energy saving",
            periodStart: "2026-01-01",
            periodEnd: "2026-03-31",
            financialAmount: 1200,
            measureValue: null,
            measureUnit: null,
            entryKind: "original",
            submittedAt: "2026-04-01T00:00:00.000Z",
          },
        ]}
        entryTotalCount={1}
        entryPage={1}
        entryPageSize={25}
      />,
    );

    expect(
      screen.getByTestId("benefits-awaiting-validation-total"),
    ).toHaveTextContent("2");
    expect(
      screen.getByTestId("benefits-awaiting-validation-benefits-count"),
    ).toHaveTextContent("1");
    expect(
      screen.getByTestId("benefits-awaiting-validation-entries-count"),
    ).toHaveTextContent("1");
    expect(
      screen.getByTestId("benefit-awaiting-validation-item-benefit-1"),
    ).toHaveTextContent("Scrap reduction");
    expect(
      screen.getByTestId("benefit-awaiting-validation-entry-entry-1"),
    ).toHaveTextContent("Energy saving");
    expect(
      screen.getByTestId("benefit-awaiting-validation-entry-open-entry-1"),
    ).toHaveAttribute("href", "/platform/benefits/benefit-2");
  });
});
