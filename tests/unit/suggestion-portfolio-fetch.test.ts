import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  fetchSuggestionPortfolio,
  fetchSuggestionsOverview,
} from "@/lib/suggestions/fetch-suggestion-portfolio";

describe("fetchSuggestionPortfolio", () => {
  it("requests the canonical portfolio RPC with pagination parameters", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        items: [{ id: "suggestion-1", title: "Example" }],
        total_count: 75,
        page: 2,
        page_size: 25,
      },
      error: null,
    }));

    const client = { rpc };

    const result = await fetchSuggestionPortfolio(client as never, {
      q: null,
      status: null,
      programme: null,
      category: null,
      originUnit: null,
      reviewer: "all",
      sort: "newest",
      page: 2,
      pageSize: 25,
    });

    expect(rpc).toHaveBeenCalledWith("get_suggestion_portfolio", {
      target_sort: "newest",
      target_page: 2,
      target_page_size: 25,
      target_reviewer: "all",
    });
    expect(result.page).toBe(2);
    expect(result.page_size).toBe(25);
    expect(result.total_count).toBe(75);
    expect(result.items).toHaveLength(1);
  });

  it("sends awaiting_review as the portfolio status filter", async () => {
    const rpc = vi.fn(async () => ({
      data: { items: [], total_count: 4, page: 1, page_size: 25 },
      error: null,
    }));

    await fetchSuggestionPortfolio(
      { rpc } as never,
      {
        q: null,
        status: "awaiting_review",
        programme: null,
        category: null,
        originUnit: null,
        reviewer: "all",
        sort: "newest",
        page: 1,
        pageSize: 25,
      },
      {
        mode: "site",
        activeSiteId: "11111111-1111-4111-8111-111111111111",
        locked: false,
        sites: [],
      },
    );

    expect(rpc).toHaveBeenCalledWith("get_suggestion_portfolio", {
      target_sort: "newest",
      target_page: 1,
      target_page_size: 25,
      target_reviewer: "all",
      target_status: "awaiting_review",
      target_site_unit_id: "11111111-1111-4111-8111-111111111111",
    });
  });
});

describe("fetchSuggestionsOverview", () => {
  it("throws when the overview RPC fails instead of returning zero metrics", async () => {
    const rpc = vi.fn(async () => ({
      data: null,
      error: { message: "boom" },
    }));

    await expect(fetchSuggestionsOverview({ rpc } as never)).rejects.toThrow(
      "Unable to load suggestions overview.",
    );
    expect(rpc).toHaveBeenCalledWith("get_suggestions_overview", undefined);
  });

  it("returns successful overview metrics without inventing a zero payload on error", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        submitted_this_month: 4,
        awaiting_review: 2,
        accepted: 1,
        implementing: 0,
        implemented: 1,
        pipeline: { submitted: 2 },
      },
      error: null,
    }));

    await expect(fetchSuggestionsOverview({ rpc } as never)).resolves.toEqual({
      submitted_this_month: 4,
      awaiting_review: 2,
      accepted: 1,
      implementing: 0,
      implemented: 1,
      pipeline: { submitted: 2 },
    });
  });
});
