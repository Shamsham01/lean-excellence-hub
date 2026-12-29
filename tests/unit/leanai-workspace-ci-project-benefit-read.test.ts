import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import {
  ciProjectBenefitReadIntent,
  readWorkspaceCiProjectBenefit,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-benefit-read";

vi.mock("server-only", () => ({}));
const { trial, entitlements, scope } = vi.hoisted(() => ({
  trial: vi.fn(),
  entitlements: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: trial,
}));
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: entitlements,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", () => ({
  resolveActiveSiteScope: scope,
}));
const siteId = "site",
  org = "org",
  pid = "00000000-0000-4000-8000-000000000001",
  bid = "00000000-0000-4000-8000-000000000002";
const row = (id: string, fields: Record<string, unknown>) => ({
  id,
  organisation_id: org,
  ...fields,
});
function fixture() {
  const tables: Record<string, Record<string, unknown>[]> = {
    ci_projects: [
      row(pid, {
        project_number: "CI-123",
        title: "Reduce defects",
        unit_id: siteId,
        site_unit_id: siteId,
      }),
    ],
    improvement_benefits: [
      row(bid, {
        benefit_number: "BEN-1",
        title: "Less scrap",
        organisational_unit_id: siteId,
        site_unit_id: siteId,
        reporting_currency_snapshot: "GBP",
      }),
    ],
    organisation_memberships: [row("member", { display_name: "Alice" })],
    ci_project_action_context: [
      row("context", { project_id: pid, action_id: "act" }),
    ],
    actions: [
      row("act", {
        title: "Check cause",
        action_number: "ACT-1",
        status: "open",
        due_at: "2027-01-01",
        unit_id: siteId,
        site_unit_id: siteId,
      }),
    ],
    ci_project_metric_measurements: [
      row("measurement", {
        metric_id: "metric",
        measured_at: "2026-12-27",
        measured_value: 3,
      }),
    ],
  };
  const from = vi.fn((table: string) => {
    let records = [...(tables[table] ?? [])];
    const q = {
      select: () => q,
      eq: (k: string, v: string) => {
        records = records.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: string[]) => {
        records = records.filter((r) => v.includes(String(r[k])));
        return q;
      },
      order: () => q,
      range: (a: number, b: number) =>
        Promise.resolve({ data: records.slice(a, b + 1), error: null }),
    };
    return q;
  });
  const versions = [
    {
      id: "version",
      version_number: 2,
      lifecycle: "approved",
      forecast_start_date: "2027-01-01",
      forecast_end_date: "2027-01-31",
      forecast_total_amount: 1000,
    },
  ];
  const rpc = vi.fn(async (name: string, args: Record<string, string>) => {
    let data: unknown;
    if (name === "get_ci_project_detail")
      data = {
        id: pid,
        unit_id: siteId,
        status: "active",
        priority: "normal",
        team_members: [
          { membership_id: "member", team_role: "owner", valid_to: null },
        ],
        status_history: [],
        phases: [
          { title_snapshot: "Define", display_order: 1, status: "completed" },
          {
            title_snapshot: "Measure",
            display_order: 2,
            status: "in_progress",
          },
        ],
        metrics: [
          {
            id: "metric",
            display_name: "Defects",
            baseline_value: 5,
            target_value: 1,
            unit_label: "%",
          },
        ],
      };
    else if (name === "get_project_benefits")
      data = {
        items: [
          {
            id: bid,
            benefit_number: "BEN-1",
            title: "Less scrap",
            status: "approved",
            benefit_class: "financial",
            financial_type: "hard_saving",
            relationship_role: "primary",
            forecast_total_amount: 1000,
            validated_realised_total: 500,
          },
        ],
      };
    else if (name === "get_benefit_detail")
      data = {
        id: bid,
        organisational_unit_id: siteId,
        benefit_class: "financial",
        financial_type: "hard_saving",
        status: "realising",
        reporting_currency_snapshot: "GBP",
        current_forecast_version_id: "version",
      };
    else if (name === "get_benefit_forecast_history")
      data = { items: versions };
    else if (name === "get_benefit_realisation_summary")
      data = {
        benefit_id: bid,
        forecast_version_id: "version",
        forecast_lifecycle: "approved",
        totals: {
          forecast_total: 1000,
          validated_total: 500,
          variance_total: -500,
        },
        periods: [],
      };
    else throw Error("Unexpected RPC: " + name);
    expect(args).toEqual(
      name.includes("project")
        ? { target_project_id: pid }
        : { target_benefit_id: bid },
    );
    return { data, error: null };
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site: {
      mode: "site" as const,
      activeSiteId: siteId,
      sites: [{ id: siteId, name: "Site", code: "S" }],
      locked: false,
    },
    organisationId: org,
    membershipId: "member",
  };
  return { c, tables, rpc };
}
beforeEach(() => {
  trial.mockResolvedValue({
    active: true,
    readOnly: false,
    status: "provisioned",
    expiresAt: "2099-01-01",
  });
  entitlements.mockResolvedValue({
    modules: { projects: true, benefits: true, actions: true },
  });
  scope.mockResolvedValue({ unitIds: [siteId] });
});
describe("read-only Project and Benefit status", () => {
  it.each([
    "Show the status of CI project CI-123",
    "What's the status of project CI-123?",
    "Show project Reduce defects status",
    "Status of project CI-123",
    "How is CI project CI-123 doing?",
  ])("recognises a read: %s", (text) =>
    expect(ciProjectBenefitReadIntent(text)).toBe("project"),
  );
  it.each([
    "Create a CI project called Scrap",
    "Add Alice to project CI-123",
    "Complete phase of project CI-123",
    "Show project CI-123 and complete phase",
    "Show 5S audit results for project site",
    "Approve benefit BEN-1",
  ])("does not intercept %s", (text) =>
    expect(ciProjectBenefitReadIntent(text)).toBeNull(),
  );
  it("reports project lifecycle, phases, metric, team, linked action and benefit", async () => {
    const f = fixture();
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      "Show project CI-123 status",
    );
    expect(r.href).toBe("/platform/projects/" + pid);
    for (const item of [
      "Active",
      "Current: Measure",
      "Alice — Owner",
      "Defects",
      "latest 3 %",
      "ACT-1",
      "Check cause",
      "Less scrap",
      "£1,000",
      "£500",
    ])
      expect(r.message).toContain(item);
    expect(r.message).not.toContain(pid);
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
  it("reports benefit forecast versions and validated realisation", async () => {
    const f = fixture();
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      "What is the status of benefit BEN-1?",
    );
    expect(r.href).toBe("/platform/benefits/" + bid);
    for (const item of [
      "Realising",
      "v2 (Approved)",
      "£1,000",
      "£500",
      "-£500",
    ])
      expect(r.message).toContain(item);
    expect(r.message).not.toContain(bid);
    expect(f.rpc).toHaveBeenCalledTimes(3);
  });
  it("does not reveal cross-site linked records", async () => {
    const f = fixture();
    f.tables.improvement_benefits![0]!.site_unit_id = "elsewhere";
    f.tables.actions![0]!.site_unit_id = "elsewhere";
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      "Show project CI-123 status",
    );
    expect(r.href).toBe("/platform/projects/" + pid);
    expect(r.message).not.toContain("Less scrap");
    expect(r.message).not.toContain("Check cause");
  });
  it("rejects ambiguity and partial names without reading detail", async () => {
    const f = fixture();
    f.tables.ci_projects!.push(
      row("another", {
        project_number: "CI-456",
        title: "Reduce defects",
        unit_id: siteId,
        site_unit_id: siteId,
      }),
    );
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, "Show project Reduce defects"))
        .message,
    ).toContain("Several records");
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, "Show project Reduce")).message,
    ).toContain("No matching");
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("requires selected site and entitlement", async () => {
    const f = fixture();
    entitlements.mockResolvedValue({ modules: { projects: false } });
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, "Show project CI-123")).message,
    ).toContain("Professional");
    expect(
      (
        await readWorkspaceCiProjectBenefit(
          { ...f.c, site: { ...f.c.site, mode: "all" } },
          "Show project CI-123",
        )
      ).message,
    ).toContain("Choose a specific site");
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
