import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  canStart: true,
  mode: "site" as "site" | "all",
  locked: false,
  assessments: [] as unknown[],
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/platform/maturity/assessments",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/modules/workplace/access", () => ({
  loadWorkplaceModuleView: vi.fn(async () => null),
}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => state.canStart),
}));

vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: vi.fn(async () => ({
    units: [],
    context: {
      mode: state.mode,
      locked: state.locked,
      activeSiteId: state.mode === "site" ? "site-1" : null,
      sites: [{ id: "site-1", name: "Exeter" }],
    },
  })),
}));

vi.mock("@/lib/organisation/portfolio-site-scope", () => ({
  resolveActiveSiteScope: vi.fn(async () => ({})),
  narrowToActiveSite: (query: unknown) => query,
}));

vi.mock("@/lib/maturity/load-start-assessment-props", () => ({
  loadStartAssessmentDialogProps: vi.fn(async () => ({})),
}));

vi.mock("@/components/maturity/start-assessment-dialog", () => ({
  StartAssessmentDialog: () => <button type="button">Start assessment</button>,
}));

vi.mock("@/components/platform/portfolio-show-all-sites-button", () => ({
  PortfolioShowAllSitesButton: () => (
    <button type="button">Show All sites</button>
  ),
}));

vi.mock("@/components/ui/portfolio-filter-bar", () => ({
  PortfolioFilterBar: () => <div data-testid="filter-bar" />,
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    from: (table: string) => {
      const rows = table === "maturity_assessments" ? state.assessments : [];
      const result = Promise.resolve({ data: rows, error: null });
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => result,
        order: () => result,
      };
      return builder;
    },
  })),
}));

import AssessmentsListPage from "@/app/(platform)/platform/maturity/assessments/page";

const renderPage = async (params: Record<string, string> = {}) =>
  render(await AssessmentsListPage({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  state.canStart = true;
  state.mode = "site";
  state.locked = false;
  state.assessments = [];
});

afterEach(() => {
  cleanup();
});

describe("Maturity assessments empty state", () => {
  it("shows the shared empty state for a brand-new site with Show All sites", async () => {
    await renderPage();

    const empty = screen.getByTestId("maturity-assessments-site-empty");
    expect(empty).toHaveTextContent("No assessments for Exeter yet");
    expect(empty).toHaveTextContent("Start an assessment");
    expect(screen.getByRole("status")).toContainElement(empty);
    expect(
      screen.getByRole("button", { name: "Show All sites" }),
    ).toBeInTheDocument();
  });

  it("uses read-only wording and no Show All sites when all sites are shown", async () => {
    state.canStart = false;
    state.mode = "all";
    await renderPage();

    const empty = screen.getByTestId("maturity-assessments-site-empty");
    expect(empty).toHaveTextContent("No assessments yet");
    expect(empty).toHaveTextContent(
      "Assessments you can open will appear here.",
    );
    expect(screen.queryByRole("button", { name: "Show All sites" })).toBeNull();
  });

  it("explains filters when filters match nothing", async () => {
    await renderPage({ status: "draft" });

    const empty = screen.getByTestId("maturity-assessments-site-empty");
    expect(empty).toHaveTextContent("No assessments match these filters");
    expect(screen.queryByRole("button", { name: "Show All sites" })).toBeNull();
  });

  it("lists assessments and shows no empty state when they exist", async () => {
    state.assessments = [
      {
        id: "a-1",
        status: "draft",
        assessment_type: "self",
        updated_at: "2026-12-01T10:00:00Z",
        unit_id: "u-1",
      },
    ];
    await renderPage();

    expect(screen.queryByTestId("maturity-assessments-site-empty")).toBeNull();
    expect(
      screen.getByTestId("maturity-assessment-item-a-1"),
    ).toBeInTheDocument();
  });
});
