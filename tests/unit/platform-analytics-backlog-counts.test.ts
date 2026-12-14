// @vitest-environment node

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { loadActionsAnalytics } from "@/modules/platform-analytics/actions";
import { loadSuggestionsAnalytics } from "@/modules/platform-analytics/suggestions";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));

const organisationId = "10000000-0000-4000-8000-000000000001";
const siteId = "10000000-0000-4000-8000-000000000002";
const range = {
  key: 30 as const,
  days: 30 as const,
  start: "2026-11-01T00:00:00.000Z",
  end: "2026-11-30T23:59:59.000Z",
  previousStart: "2026-10-02T00:00:00.000Z",
  previousEnd: "2026-11-01T00:00:00.000Z",
  timeZone: "Europe/London",
};

type Handler = (url: URL, method: string) => { body?: unknown; count?: number };

function client(handler: Handler) {
  const requests: Array<{ url: URL; method: string }> = [];
  const supabase = createClient<Database>(
    "http://127.0.0.1:54321",
    "local-test",
    {
      global: {
        fetch: async (input, init) => {
          const url = new URL(String(input));
          const method = (init?.method ?? "GET").toUpperCase();
          requests.push({ url, method });
          if (url.pathname.endsWith("current_organisation_id")) {
            return Response.json(organisationId);
          }
          const { body = [], count } = handler(url, method);
          const headers: Record<string, string> = {};
          if (count !== undefined) headers["content-range"] = "*/" + count;
          return Response.json(body, { headers });
        },
      },
    },
  );
  return { supabase, requests };
}

const stat = (
  stats: Array<{ id: string; value: number | string }>,
  id: string,
) => stats.find((s) => s.id === id)?.value;

describe("suggestions analytics awaiting review", () => {
  it("counts submitted and under_review suggestions across the whole portfolio", async () => {
    const rows = [
      {
        id: "s1",
        title: "A",
        status: "under_review",
        created_at: "2026-11-10T00:00:00Z",
        submitted_at: "2026-11-10T00:00:00Z",
        suggestion_number: "SUG-1",
        origin_unit_id: siteId,
      },
      {
        id: "s2",
        title: "B",
        status: "submitted",
        created_at: "2026-11-11T00:00:00Z",
        submitted_at: "2026-11-11T00:00:00Z",
        suggestion_number: null,
        origin_unit_id: siteId,
      },
      {
        id: "s3",
        title: "C",
        status: "implemented",
        created_at: "2026-11-12T00:00:00Z",
        submitted_at: "2026-11-12T00:00:00Z",
        suggestion_number: null,
        origin_unit_id: siteId,
      },
    ];
    const { supabase, requests } = client((url, method) => {
      if (url.pathname.endsWith("/improvement_suggestions")) {
        return method === "HEAD" ? { count: 42 } : { body: rows };
      }
      return { body: [] };
    });

    const snapshot = await loadSuggestionsAnalytics(supabase, range, {
      unitIds: [siteId],
    });

    expect(stat(snapshot.stats, "awaiting")).toBe(42);
    const head = requests.find(
      (r) =>
        r.method === "HEAD" &&
        r.url.pathname.endsWith("/improvement_suggestions"),
    );
    expect(head?.url.searchParams.get("status")).toBe(
      "in.(submitted,under_review)",
    );
    expect(head?.url.searchParams.get("site_unit_id")).toBe(
      "in.(" + siteId + ")",
    );
    expect(head?.url.searchParams.get("created_at")).toBeNull();

    expect(snapshot.ageingRows.map((r) => [r.id, r.metric])).toEqual([
      ["s1", "Under review"],
      ["s2", "Awaiting review"],
    ]);
    expect(snapshot.comparisonBars.map((b) => b.value)).toEqual([2]);
  });

  it("falls back to the windowed rows when the count is unavailable", async () => {
    const rows = [
      {
        id: "s1",
        title: "A",
        status: "under_review",
        created_at: "2026-11-10T00:00:00Z",
        submitted_at: null,
        suggestion_number: null,
        origin_unit_id: siteId,
      },
    ];
    const { supabase } = client((url, method) =>
      url.pathname.endsWith("/improvement_suggestions") && method !== "HEAD"
        ? { body: rows }
        : { body: [] },
    );
    const snapshot = await loadSuggestionsAnalytics(supabase, range);
    expect(stat(snapshot.stats, "awaiting")).toBe(1);
  });
});

describe("actions analytics open and overdue", () => {
  it("counts open and overdue actions without the created_at window or row cap", async () => {
    const { supabase, requests } = client((url, method) => {
      if (url.pathname.endsWith("/actions") && method === "HEAD") {
        return { count: url.searchParams.get("due_at") ? 7 : 2500 };
      }
      return { body: [] };
    });

    const snapshot = await loadActionsAnalytics(supabase, range, {
      unitIds: [siteId],
    });

    expect(stat(snapshot.stats, "open")).toBe(2500);
    expect(stat(snapshot.stats, "overdue")).toBe(7);
    const heads = requests.filter(
      (r) => r.method === "HEAD" && r.url.pathname.endsWith("/actions"),
    );
    expect(heads).toHaveLength(2);
    for (const { url } of heads) {
      expect(url.searchParams.get("status")).toBe("in.(open,in_progress)");
      expect(url.searchParams.get("organisation_id")).toBe(
        "eq." + organisationId,
      );
      expect(url.searchParams.get("site_unit_id")).toBe("in.(" + siteId + ")");
      expect(url.searchParams.get("created_at")).toBeNull();
      expect(url.searchParams.get("limit")).toBeNull();
    }
    expect(
      heads.some(({ url }) =>
        url.searchParams.get("due_at")?.startsWith("lt."),
      ),
    ).toBe(true);
  });
});
