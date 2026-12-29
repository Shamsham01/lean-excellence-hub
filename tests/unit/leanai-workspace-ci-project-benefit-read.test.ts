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
function fixture({ noForecast = false, noPhases = false } = {}) {
  const tables: Record<string, Record<string, unknown>[]> = {
    ci_projects: [
      row(pid, {
        project_number: "CI-123",
        title: "Reduce defects",
        status: "active",
        created_at: "2026-01-01",
        unit_id: siteId,
        site_unit_id: siteId,
      }),
    ],
    improvement_benefits: [
      row(bid, {
        benefit_number: "BEN-1",
        title: "Less scrap",
        status: "draft",
        created_at: "2026-01-01",
        organisational_unit_id: siteId,
        site_unit_id: siteId,
        reporting_currency_snapshot: "GBP",
      }),
    ],
    organisation_memberships: [row("member", { display_name: "Alice" })],
    organisation_units: [row(siteId, { name: "Packing Line 1" })],
    ci_project_methodology_versions: [
      row("method-v", { methodology_id: "method", version_number: 2 }),
    ],
    ci_project_methodologies: [row("method", { name: "DMAIC" })],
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
  const versions = noForecast
    ? []
    : [
        {
          id: "version",
          version_number: 2,
          lifecycle: "approved",
          forecast_start_date: "2027-01-01",
          forecast_end_date: "2027-01-31",
          forecast_total_amount: 1000,
          periods: [
            {
              period_start: "2027-01-01",
              period_end: "2027-01-31",
              forecast_amount: 1000,
            },
          ],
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
        methodology_version_id: "method-v",
        charter_submitted_at: "2026-12-01",
        completion_snapshot: { outcome_summary: "Saved result" },
        team_members: [
          { membership_id: "member", team_role: "owner", valid_to: null },
          { membership_id: "member", team_role: "owner", valid_to: null },
          {
            membership_id: "member",
            team_role: "facilitator",
            valid_to: "2026-12-02",
          },
        ],
        status_history: [],
        phases: noPhases
          ? []
          : [
              {
                title_snapshot: "Define",
                display_order: 1,
                status: "completed",
              },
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
        id: args.target_benefit_id,
        organisational_unit_id: siteId,
        benefit_class: "financial",
        financial_type: "hard_saving",
        status: "realising",
        owner_membership_id: "member",
        is_standalone_initiative: true,
        reporting_currency_snapshot: "GBP",
        current_forecast_version_id: noForecast ? null : "version",
      };
    else if (name === "get_benefit_forecast_history")
      data = { items: versions };
    else if (name === "get_benefit_realisation_summary")
      data = {
        benefit_id: args.target_benefit_id,
        forecast_version_id: noForecast ? null : "version",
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
        : { target_benefit_id: args.target_benefit_id },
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
      "Alice — Owner (listed twice)",
      "Unit: Packing Line 1; site: Site",
      "Methodology: DMAIC v2; charter submitted: 2026-12-01",
      "Saved result",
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
    expect(r.message).not.toContain("Facilitator");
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
      "Owner: Alice; unit: Packing Line 1",
      "Standalone Benefit.",
      "Forecast periods:",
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

const variants = [
  " Phase Two",
  " Team B",
  " Project X",
  " Member Drive",
  " and more",
  " then before",
  " after",
  " owner",
  " sponsor",
  " facilitator",
  " role",
  " completed",
  " submitted",
  " active",
  " draft",
  " withdrawn",
  " 5S",
  " Gemba",
  " maturity",
  " skill",
  ...["?", ".", "!", ":", ";", ","].map((p) => p + " North"),
  " (night)",
  " [night]",
  " ” North",
  ...["+", "→", "=", "|", "~", "/", "—"].map((p) => " " + p + " North"),
];
const prefixes = [
  "North/",
  "North, ",
  "North — ",
  "North. ",
  "North? ",
  "North: ",
  "North; ",
  "North! ",
  "North + ",
  "North → ",
  "North = ",
  "North | ",
  "North ~ ",
  "North (night) ",
  'North "',
];
const namedRecords = [
  { kind: "project", name: "Reduce defects", number: "CI-123", id: pid },
  { kind: "benefit", name: "Less scrap", number: "BEN-1", id: bid },
];
const generated = namedRecords.flatMap((r) =>
  [
    ...variants.map((s) => r.name + s),
    ...prefixes.map((p) => p + r.name),
  ].flatMap((name) => [
    { r, text: `Show ${r.kind} ${name}`, history: [] },
    { r, text: `Show ${r.kind} "${name}"`, history: [] },
    {
      r,
      text: `My answers: 1) Which status should I show? → ${name}`,
      history: [`Show ${r.kind} ${r.name}`],
    },
  ]),
);
describe("generated strict deterministic read grammar", () => {
  it.each(generated)(
    "refuses extended read slot $text",
    async ({ r, text, history }) => {
      const f = fixture();
      const result = await readWorkspaceCiProjectBenefit(f.c, text, history);
      expect(result.href).toBe("/platform/" + r.kind + "s");
      expect(result.questionCard).toBeDefined();
      const labels = result.questionCard!.questions.flatMap((q) =>
        q.options.map((o) => o.label),
      );
      expect(labels.length).toBeGreaterThan(0);
      expect(new Set(labels).size).toBe(labels.length);
      expect(f.rpc).not.toHaveBeenCalled();
    },
  );
  it.each(
    namedRecords.flatMap((r) =>
      [
        r.name,
        r.name.toUpperCase(),
        r.name + ".",
        '"' + r.name + '"',
        "“" + r.name + "”",
        r.number,
      ].map((name) => ({ r, name })),
    ),
  )("accepts exact read control $name", async ({ r, name }) => {
    const f = fixture();
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, `Show ${r.kind} ${name}`)).href,
    ).toBe("/platform/" + r.kind + "s/" + r.id);
  });
  it.each([
    ["What's the status of PROJ-2026-0001?", "project"],
    ["What's the status of BEN-2026-0001?", "benefit"],
    ["Which phase is the Packing Line 1 film-path project on?", "project"],
    ["Who is on the project team for PROJ-2026-0001?", "project"],
    ["Show me the benefits linked to PROJ-2026-0001", "project"],
    [
      "Show me the forecast for the Packing line film-path stability improvement benefit",
      "benefit",
    ],
    ["Which benefits are waiting for validation?", "benefit"],
  ])("routes %s", (text, kind) =>
    expect(ciProjectBenefitReadIntent(text)).toBe(kind),
  );
  it("shows unique duplicate Benefit choices and resolves a picked option", async () => {
    const f = fixture();
    f.tables.improvement_benefits![0]!.benefit_number = null;
    f.tables.improvement_benefits!.push(
      row("00000000-0000-4000-8000-000000000003", {
        title: "Less scrap",
        benefit_number: null,
        status: "withdrawn",
        created_at: "2026-01-02",
        site_unit_id: siteId,
        organisational_unit_id: siteId,
      }),
    );
    const request = "Show benefit Less scrap";
    const result = await readWorkspaceCiProjectBenefit(f.c, request);
    const options = result.questionCard!.questions[0]!.options;
    expect(options.map((x) => x.label)).toEqual([
      "Less scrap · Draft · Packing Line 1",
      "Less scrap · Withdrawn · Packing Line 1",
    ]);
    const picked = await readWorkspaceCiProjectBenefit(
      f.c,
      `My answers: 1) Which Benefit status should I show? → ${options[0]!.label}`,
      [request],
    );
    expect(picked.href).toBe("/platform/benefits/" + bid);
    const other = await readWorkspaceCiProjectBenefit(
      f.c,
      `My answers: 1) Which Benefit status should I show? → ${options[1]!.label}`,
      [request],
    );
    expect(other.href).toBe(
      "/platform/benefits/00000000-0000-4000-8000-000000000003",
    );
  });
  it("re-resolves a read card after a process restart without trusting its prompt as a name", async () => {
    const f = fixture();
    const card =
      "My answers: 1) Which CI Project status should I show? → CI-123";
    expect(ciProjectBenefitReadIntent(card)).toBe("project");
    expect((await readWorkspaceCiProjectBenefit(f.c, card)).href).toBe(
      "/platform/projects/" + pid,
    );
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, card + " Phase Two"))
        .questionCard,
    ).toBeDefined();
  });
  it("explains the absence of phases or forecasts without inventing data", async () => {
    const f = fixture({ noPhases: true, noForecast: true });
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, "Show project CI-123")).message,
    ).toContain("Phases appear after the project is started.");
    expect(
      (await readWorkspaceCiProjectBenefit(f.c, "Show benefit BEN-1")).message,
    ).toContain("No forecast has been added yet.");
  });
  it("shows ended assignments only for an explicit history read", async () => {
    const f = fixture();
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      "Show team history for project CI-123",
    );
    expect(r.message).toContain("Alice — Facilitator; ended 2026-12-02");
  });
  it("reports readable submitted benefits and realisation entries awaiting validation", async () => {
    const f = fixture();
    f.tables.improvement_benefits![0]!.status = "submitted";
    f.tables.benefit_realisation_entries = [
      row("entry", { benefit_id: bid, status: "submitted" }),
    ];
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      "Which benefits are waiting for validation?",
    );
    expect(r.message).toContain(
      "Less scrap — Submitted; submitted realisation entries",
    );
    expect(r.href).toContain("awaiting_validation");
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it.each([
    "actually, leave it",
    "actually, cancel that",
    "cancel that",
    "scratch that",
    "no, cancel",
    "never mind",
    "forget it",
    "don't bother",
    "stop",
    "leave it",
  ])("withdraws a read card with %s", async (ending) => {
    const f = fixture();
    const r = await readWorkspaceCiProjectBenefit(
      f.c,
      `My answers: 1) Which CI Project status should I show? → ${ending}`,
      ["Show project Reduce defects"],
    );
    expect(r.message).toContain("won't");
    expect(r.questionCard).toBeUndefined();
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
