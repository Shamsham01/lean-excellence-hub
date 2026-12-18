// @vitest-environment node

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { loadFiveSAnalytics } from "@/modules/platform-analytics/five-s";
import { loadGembaAnalytics } from "@/modules/platform-analytics/gemba";
import {
  loadMaturityAnalytics,
  maturityOfficialResultsForSite,
} from "@/modules/platform-analytics/maturity";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));

const organisationId = "10000000-0000-4000-8000-000000000001";
const siteId = "10000000-0000-4000-8000-000000000002";
const descendantId = "10000000-0000-4000-8000-000000000003";
const scope = { unitIds: [siteId, descendantId] };
const range = {
  key: 30 as const,
  days: 30 as const,
  start: "2026-11-01T00:00:00.000Z",
  end: "2026-11-30T23:59:59.000Z",
  previousStart: "2026-10-02T00:00:00.000Z",
  previousEnd: "2026-11-01T00:00:00.000Z",
  timeZone: "Europe/London",
};

function captureQueries() {
  const requests: URL[] = [];
  const supabase = createClient<Database>(
    "http://127.0.0.1:54321",
    "local-test",
    {
      global: {
        fetch: async (input) => {
          const url = new URL(String(input));
          requests.push(url);
          const response = url.pathname.endsWith("current_organisation_id")
            ? organisationId
            : [];
          return Response.json(response);
        },
      },
    },
  );
  const query = (table: string) => {
    const found = requests.find((url) => url.pathname.endsWith(`/${table}`));
    if (!found) throw new Error(`Expected a read of ${table}`);
    return found.searchParams;
  };
  return { supabase, query };
}

describe("operational analytics site scope", () => {
  it.each([
    ["five_s_audits", loadFiveSAnalytics],
    ["gemba_walks", loadGembaAnalytics],
  ] as const)(
    "filters %s before the query limit and keeps the organisation predicate",
    async (table, load) => {
      const { supabase, query } = captureQueries();
      const snapshot = await load(supabase, range, scope);
      expect(snapshot.hasData).toBe(false);
      expect(query(table).get("organisation_id")).toBe(`eq.${organisationId}`);
      expect(query(table).get("site_unit_id")).toBe(
        `in.(${siteId},${descendantId})`,
      );
      expect(query(table).get("limit")).not.toBeNull();
    },
  );

  it("keeps Maturity assessments and official results on the same site", async () => {
    const { supabase, query } = captureQueries();
    const snapshot = await loadMaturityAnalytics(supabase, range, scope);
    expect(snapshot.hasData).toBe(false);
    expect(query("maturity_assessments").get("site_unit_id")).toBe(
      `in.(${siteId},${descendantId})`,
    );
    const official = query("maturity_official_results");
    expect(official.get("select")).toContain(
      "maturity_assessments!inner(site_unit_id)",
    );
    expect(official.get("maturity_assessments.site_unit_id")).toBe(
      `in.(${siteId},${descendantId})`,
    );
    expect(official.get("limit")).toBe("1");
  });

  it("does not join or filter assessments when counting All sites official results", async () => {
    const { supabase, query } = captureQueries();
    await maturityOfficialResultsForSite(
      supabase,
      { unitIds: null },
      { count: "exact", head: true },
    );
    const official = query("maturity_official_results");
    expect(official.get("select")).not.toContain("maturity_assessments");
    expect(official.has("maturity_assessments.site_unit_id")).toBe(false);
  });
});
