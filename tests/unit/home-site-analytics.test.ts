// @vitest-environment node

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { loadPlatformHomeAnalytics } from "@/modules/platform-analytics/home";
import {
  homeAttentionOverviewArgs,
  homeOverdueActionsCountQuery,
  homeRecentAssessmentsQuery,
} from "@/modules/platform-analytics/home-site-scope";
import type { HomeVisibility } from "@/modules/platform-shell/home-sections";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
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

type CapturedRequest = {
  url: URL;
  method: string;
  body: string | null;
};

function captureQueries() {
  const requests: CapturedRequest[] = [];
  const supabase = createClient<Database>(
    "http://127.0.0.1:54321",
    "local-test",
    {
      global: {
        fetch: async (input, init) => {
          const url = new URL(
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url,
          );
          requests.push({
            url,
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? init.body : null,
          });
          if (url.pathname.endsWith("/rpc/current_organisation_id")) {
            return Response.json(organisationId);
          }
          if (url.pathname.endsWith("/organisation_unit_closure")) {
            return Response.json([{ descendant_unit_id: descendantId }]);
          }
          return Response.json([]);
        },
      },
    },
  );
  const reads = (table: string) =>
    requests.filter((request) => request.url.pathname.endsWith(`/${table}`));
  const query = (table: string) => {
    const found = reads(table)[0];
    if (!found) throw new Error(`Expected a read of ${table}`);
    return found.url.searchParams;
  };
  const rpcBody = (fn: string) => {
    const found = requests.find((request) =>
      request.url.pathname.endsWith(`/rpc/${fn}`),
    );
    if (!found) throw new Error(`Expected a call to ${fn}`);
    return found.body ? (JSON.parse(found.body) as unknown) : null;
  };
  return { supabase, reads, query, rpcBody };
}

function visibility(overrides: Partial<HomeVisibility> = {}): HomeVisibility {
  return {
    maturityMetric: false,
    actionsMetric: true,
    assessmentMetric: false,
    fiveSMetric: true,
    gembaMetric: false,
    capability: false,
    templates: false,
    suggestions: true,
    benefits: false,
    fiveSCard: false,
    gembaCard: false,
    maturityCard: false,
    peopleCard: false,
    recentAssessments: false,
    workplaceActivity: false,
    yourProfile: true,
    submitSuggestion: false,
    fiveSViewingCopy: false,
    gembaViewingCopy: false,
    maturityViewingCopy: false,
    ...overrides,
  };
}

function siteContext(mode: ActiveSiteContext["mode"]): ActiveSiteContext {
  return {
    mode,
    activeSiteId: mode === "site" ? siteId : null,
    locked: mode !== "all",
    sites:
      mode === "legacy"
        ? []
        : [{ id: siteId, name: "Skills Site", code: "skills-site" }],
  };
}

describe("loadPlatformHomeAnalytics site scope", () => {
  it("filters operational reads to the active site subtree", async () => {
    const { supabase, reads, query } = captureQueries();
    const snapshot = await loadPlatformHomeAnalytics(
      supabase,
      range,
      visibility(),
      { scope, siteUnitId: siteId },
    );

    expect(
      snapshot.stats.find((stat) => stat.id === "actions-open")?.value,
    ).toBe(0);
    for (const table of [
      "actions",
      "improvement_suggestions",
      "five_s_audits",
      "problem_solving_cases",
    ]) {
      const tableReads = reads(table);
      expect(tableReads.length).toBeGreaterThan(0);
      for (const request of tableReads) {
        expect(request.url.searchParams.get("site_unit_id")).toBe(
          `in.(${siteId},${descendantId})`,
        );
        expect(request.url.searchParams.get("organisation_id")).toBe(
          `eq.${organisationId}`,
        );
        // Point-in-time backlog counts use head requests without a row cap.
        if (request.method !== "HEAD") {
          expect(request.url.searchParams.get("limit")).not.toBeNull();
        }
      }
    }
    expect(query("organisation_unit_closure").get("ancestor_unit_id")).toBe(
      `eq.${siteId}`,
    );
  });

  it("adds no site filter when the scope is unscoped", async () => {
    const { supabase, reads } = captureQueries();
    await loadPlatformHomeAnalytics(supabase, range, visibility());

    for (const table of [
      "actions",
      "improvement_suggestions",
      "five_s_audits",
      "problem_solving_cases",
    ]) {
      const tableReads = reads(table);
      expect(tableReads.length).toBeGreaterThan(0);
      for (const request of tableReads) {
        expect(request.url.searchParams.has("site_unit_id")).toBe(false);
      }
    }
    expect(reads("organisation_unit_closure")).toHaveLength(0);
  });

  it("treats an empty site list as matching no rows", async () => {
    const { supabase, reads } = captureQueries();
    const snapshot = await loadPlatformHomeAnalytics(
      supabase,
      range,
      visibility(),
      { scope: { unitIds: [] } },
    );

    expect(
      snapshot.stats.find((stat) => stat.id === "actions-open")?.value,
    ).toBe(0);
    for (const table of [
      "actions",
      "improvement_suggestions",
      "five_s_audits",
    ]) {
      const tableReads = reads(table);
      expect(tableReads.length).toBeGreaterThan(0);
      for (const request of tableReads) {
        expect(request.url.searchParams.get("site_unit_id")).toBe("in.()");
      }
    }
    expect(reads("problem_solving_cases")).toHaveLength(0);
    expect(reads("organisation_unit_closure")).toHaveLength(0);
  });

  it("skips hidden module reads and still scopes the modules that remain", async () => {
    const { supabase, reads } = captureQueries();
    await loadPlatformHomeAnalytics(
      supabase,
      range,
      visibility({
        actionsMetric: false,
        suggestions: false,
        fiveSMetric: false,
      }),
      { scope, siteUnitId: siteId },
    );

    expect(reads("actions")).toHaveLength(0);
    expect(reads("improvement_suggestions")).toHaveLength(0);
    expect(reads("five_s_audits")).toHaveLength(0);
    expect(
      reads("problem_solving_cases")[0]?.url.searchParams.get("site_unit_id"),
    ).toBe(`in.(${siteId},${descendantId})`);
  });
});

describe("home attention site scope", () => {
  it("counts overdue actions inside the active site subtree", async () => {
    const { supabase, query } = captureQueries();
    await homeOverdueActionsCountQuery(
      supabase,
      scope,
      "2026-12-01T00:00:00.000Z",
    );

    const params = query("actions");
    expect(params.get("site_unit_id")).toBe(`in.(${siteId},${descendantId})`);
    expect(params.get("status")).toBe("in.(open,in_progress)");
    expect(params.get("due_at")).toBe("lt.2026-12-01T00:00:00.000Z");
  });

  it("leaves the overdue count unscoped for all sites and legacy", async () => {
    const { supabase, query } = captureQueries();
    await homeOverdueActionsCountQuery(
      supabase,
      { unitIds: null },
      "2026-12-01T00:00:00.000Z",
    );

    expect(query("actions").has("site_unit_id")).toBe(false);
  });

  it("matches no overdue actions when the site list is empty", async () => {
    const { supabase, query } = captureQueries();
    await homeOverdueActionsCountQuery(
      supabase,
      { unitIds: [] },
      "2026-12-01T00:00:00.000Z",
    );

    expect(query("actions").get("site_unit_id")).toBe("in.()");
  });

  it("sends target_site_unit_id only in site mode", async () => {
    const siteCapture = captureQueries();
    const allCapture = captureQueries();
    const siteArgs = homeAttentionOverviewArgs(siteContext("site"));
    const allArgs = homeAttentionOverviewArgs(siteContext("all"));

    await siteCapture.supabase.rpc("get_suggestions_overview", siteArgs);
    await siteCapture.supabase.rpc("get_benefits_overview", siteArgs);
    await allCapture.supabase.rpc("get_suggestions_overview", allArgs);
    await allCapture.supabase.rpc("get_benefits_overview", allArgs);

    expect(siteCapture.rpcBody("get_suggestions_overview")).toEqual({
      target_site_unit_id: siteId,
    });
    expect(siteCapture.rpcBody("get_benefits_overview")).toEqual({
      target_site_unit_id: siteId,
    });
    expect(allArgs).toEqual({});
    expect(homeAttentionOverviewArgs(siteContext("legacy"))).toEqual({});
    expect(allCapture.rpcBody("get_suggestions_overview")).toEqual({});
    expect(allCapture.rpcBody("get_benefits_overview")).toEqual({});
  });
});

describe("home recent assessments site scope", () => {
  it("reads the three latest assessments within the active site subtree", async () => {
    const { supabase, query } = captureQueries();
    await homeRecentAssessmentsQuery(supabase, scope);

    const params = query("maturity_assessments");
    expect(params.get("site_unit_id")).toBe(`in.(${siteId},${descendantId})`);
    expect(params.get("select")).toBe("id,status,assessment_type");
    expect(params.get("order")).toBe("updated_at.desc");
    expect(params.get("limit")).toBe("3");
  });

  it("leaves recent assessments unscoped in all sites and legacy", async () => {
    const { supabase, query } = captureQueries();
    await homeRecentAssessmentsQuery(supabase, { unitIds: null });

    const params = query("maturity_assessments");
    expect(params.has("site_unit_id")).toBe(false);
    expect(params.get("order")).toBe("updated_at.desc");
    expect(params.get("limit")).toBe("3");
  });

  it("matches no recent assessments for an unresolved site", async () => {
    const { supabase, query } = captureQueries();
    await homeRecentAssessmentsQuery(supabase, { unitIds: [] });

    expect(query("maturity_assessments").get("site_unit_id")).toBe("in.()");
  });
});
