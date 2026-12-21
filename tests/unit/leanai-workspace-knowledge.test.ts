import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  boundWorkspaceKnowledge,
  loadLeanAiWorkspaceKnowledge,
  WORKSPACE_KNOWLEDGE_CAP,
  WORKSPACE_SITE_SETUP_CAP,
  WORKSPACE_OPS_CAP,
  type WorkspaceKnowledgeSnapshot,
} from "@/modules/leanai-context/workspace/knowledge-snapshot";
import {
  boundWorkspaceFormOptions,
  WORKSPACE_FORM_OPTIONS_CAP,
  type WorkspaceFormOptions,
} from "@/modules/leanai-context/workspace/form-options";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import { loadLeanAiSiteSetupReadiness } from "@/modules/leanai-context/workspace/site-setup-readiness";
import { loadWorkspaceSetupAreas } from "@/modules/leanai-context/workspace/setup-areas";
import type { SiteSetupStep } from "@/modules/leanai-context/workspace/site-setup-readiness-types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/platform-analytics/org-time-zone", () => ({
  resolveAnalyticsTimeZoneFallback: vi.fn(async () => "Europe/London"),
}));
vi.mock("@/modules/leanai-context/workspace/site-setup-readiness", () => ({
  loadLeanAiSiteSetupReadiness: vi.fn(async () => ({ unavailable: true })),
}));
const { grant, scoped } = vi.hoisted(() => ({
  grant: vi.fn<(key: string) => Promise<boolean>>(),
  scoped: vi.fn<(key: string) => Promise<boolean>>(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasGrantPermission: grant,
  currentMemberHasScopedPermission: scoped,
}));

type Row = Record<string, unknown>;
const sites = [
  { id: "site-a", name: "Site A", code: "A" },
  { id: "site-b", name: "Site B", code: "B" },
];
function site(mode: ActiveSiteContext["mode"]): ActiveSiteContext {
  return {
    mode,
    sites,
    activeSiteId: mode === "site" ? "site-a" : null,
    locked: false,
  };
}
function action(id: string, site_unit_id: string, title = id): Row {
  return {
    id,
    action_number: id,
    site_unit_id,
    title,
    organisation_id: "org",
    status: "open",
    due_at: null,
  };
}
function busyFormOptions(): WorkspaceFormOptions {
  const label = (prefix: string, i: number) =>
    `${prefix} ${i} ${"x".repeat(62)}`;
  const named = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}-${i}`.padEnd(36, "0"),
      name: label(prefix, i),
    }));
  const owners = [
    ...named("owner", 80).map(({ id, name }) => ({
      membershipId: id,
      displayName: name,
    })),
    // The protected defaults are intentionally not first.
    { membershipId: "me", displayName: "Me" },
  ];
  const units = [...named("area", 80), { id: "site-a", name: "Site A" }];
  return {
    suggestions: {
      canSubmit: true,
      programmes: named("programme", 10),
      categories: named("category", 10),
    },
    actions: {
      site: "Site A",
      priorities: ["low", "normal", "high", "urgent"],
      assignees: [...owners.slice(0, 14), owners.at(-1)!],
    },
    problemSolving: {
      canCreate: true,
      owners: [...owners],
      units: [...units],
      methods: named("method", 20).map(({ id, name }) => ({
        methodVersionId: id,
        name,
        versionNumber: 1,
      })),
      priorities: ["low", "medium", "high", "critical"],
      severities: ["minor", "moderate", "major", "critical"],
    },
    projects: {
      canCreate: true,
      owners: [...owners],
      units: [...units],
      methodologies: named("methodology", 20).map(({ id, name }) => ({
        methodologyVersionId: id,
        label: name,
      })),
      priorities: ["low", "normal", "high", "critical"],
    },
  };
}

function setup(
  input: Record<string, Row[]> = {},
  failures = new Set<string>(),
) {
  const tables: Record<string, Row[]> = {
    actions: [
      action("A", "site-a"),
      action("Child", "child-a"),
      action("B", "site-b"),
    ],
    organisation_unit_closure: [
      {
        organisation_id: "org",
        ancestor_unit_id: "site-a",
        descendant_unit_id: "child-a",
      },
    ],
    ...input,
  };
  const from = vi.fn((table: string) => {
    let rows = [...(tables[table] ?? [])];
    let head = false;
    let single = false;
    const builder = {
      select: (_columns: string, options?: { head?: boolean }) => {
        head = options?.head ?? false;
        return builder;
      },
      eq: (key: string, value: unknown) => {
        rows = rows.filter((row) => row[key] === value);
        return builder;
      },
      in: (key: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[key]));
        return builder;
      },
      lt: (key: string, value: string) => {
        rows = rows.filter(
          (row) => typeof row[key] === "string" && row[key] < value,
        );
        return builder;
      },
      order: () => builder,
      range: (start: number, end: number) => {
        rows = rows.slice(start, end + 1);
        return builder;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return builder;
      },
      maybeSingle: () => {
        single = true;
        return builder;
      },
      then: (resolve: (value: unknown) => void) =>
        resolve({
          error: failures.has(table) ? { message: "read failed" } : null,
          data: head ? null : single ? (rows[0] ?? null) : rows,
          count: head ? rows.length : null,
        }),
    };
    return builder;
  });
  const rpc = vi.fn<
    (name: string, args?: unknown) => Promise<{ data: unknown; error: unknown }>
  >(async (name) => ({
    data:
      name === "get_ai_usage_summary"
        ? { runs_this_month: 2, input_tokens: 30, output_tokens: 10 }
        : null,
    error: null,
  }));
  const supabase = { from, rpc } as unknown as SupabaseClient<Database>;
  return {
    from,
    rpc,
    load: (mode: ActiveSiteContext["mode"], readOnly = false) =>
      loadLeanAiWorkspaceKnowledge({
        supabase,
        site: site(mode),
        organisationId: "org",
        membershipId: "me",
        readOnly,
      }),
  };
}

describe("workspace knowledge snapshot", () => {
  beforeEach(() => {
    grant.mockImplementation(async (key) => key === "actions.read");
    scoped.mockResolvedValue(false);
  });

  it("keeps structure creation available for an already populated site, except read-only trials", async () => {
    scoped.mockImplementation(
      async (key) => key === "hierarchy.read" || key === "hierarchy.manage",
    );
    const { load } = setup({
      organisation_units: [
        {
          id: "child-a",
          name: "Operations",
          unit_type: "department",
          parent_unit_id: "site-a",
          organisation_id: "org",
          status: "active",
          code: "ops",
        },
        {
          id: "site-b",
          name: "Foreign",
          unit_type: "site",
          parent_unit_id: null,
          organisation_id: "org",
          status: "active",
          code: "foreign",
        },
      ],
    });
    const result = await load("site");
    expect(result.unitCreateInChat).toBe(true);
    expect(result.siteStructure).toEqual({
      site: "Site A",
      unitCount: 1,
      shownCount: 1,
      units: [["Operations", "department", "site"]],
      canManage: true,
    });
    expect((await load("site", true)).unitCreateInChat).toBeUndefined();
    expect((await load("all")).siteStructure).toBeUndefined();
    scoped.mockResolvedValue(false);
    expect((await load("site")).unitCreateInChat).toBeUndefined();
  });

  it("counts the active site subtree and excludes another site", async () => {
    const { load, from, rpc } = setup();
    const result = await load("site");
    expect(result.scope).toMatchObject({
      mode: "site",
      activeSiteName: "Site A",
    });
    expect(result.modules.actions).toMatchObject({
      counts: { total: 2, open: 2, overdue: 0 },
      notableItems: [{ code: "A" }, { code: "Child" }],
    });
    expect(result.modules.gemba).toEqual({ permitted: false });
    expect(new Set(from.mock.calls.map(([table]) => table))).toEqual(
      new Set(["actions", "organisation_unit_closure"]),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses session RLS across all accessible sites and includes permitted usage only", async () => {
    scoped.mockResolvedValue(true);
    const { load, from, rpc } = setup({
      actions: [
        action("A", "site-a"),
        action("B", "site-b"),
        { ...action("foreign", "foreign"), organisation_id: "other-org" },
      ],
    });
    const result = await load("all");
    expect(result.modules.actions).toMatchObject({ counts: { total: 2 } });
    expect(result.scope.activeSiteName).toBeNull();
    expect(result.usage).toMatchObject({
      runsThisMonth: 2,
      inputTokensThisMonth: 30,
    });
    expect(from).not.toHaveBeenCalledWith("organisation_unit_closure");
    expect(rpc.mock.calls).toEqual([["get_ai_usage_summary"]]);
    expect(scoped).toHaveBeenCalledWith("ai.manage_settings");
  });

  it("fails closed if site subtree cannot be loaded", async () => {
    const { load, from } = setup({}, new Set(["organisation_unit_closure"]));
    expect((await load("site")).modules.actions).toEqual({ unavailable: true });
    expect(from).not.toHaveBeenCalledWith("actions");
  });

  it("limits records and prioritises overdue work in the notable list", async () => {
    const rows = Array.from({ length: 8 }, (_, i) =>
      action(String(i), "site-a", "X".repeat(200)),
    );
    rows[7] = { ...rows[7], due_at: "2000-01-01" };
    const summary = (await setup({ actions: rows }).load("site")).modules
      .actions;
    expect(summary).toMatchObject({ counts: { total: 8, overdue: 1 } });
    expect(
      summary &&
        "notableItems" in summary &&
        summary.notableItems?.map((r) => r.code),
    ).toEqual(["7", "0", "1", "2", "3"]);
    expect(
      summary && "notableItems" in summary && summary.notableItems?.[0]?.title,
    ).toHaveLength(80);
  });

  it("drops notable items before counts at the character cap", async () => {
    grant.mockResolvedValue(true);
    const tables = Object.fromEntries(
      [
        "actions",
        "problem_solving_cases",
        "ci_projects",
        "improvement_suggestions",
        "five_s_audits",
        "gemba_walks",
        "maturity_assessments",
        "skills",
        "training_sessions",
      ].map((table) => [
        table,
        Array.from({ length: 8 }, (_, i) => ({
          ...action(`${i}-${"A".repeat(62)}`, "site-a", "T".repeat(80)),
          standard_name_snapshot: "S".repeat(80),
          definition_name_snapshot: "G".repeat(80),
          assessment_type: "M".repeat(80),
          name: "N".repeat(80),
        })),
      ]),
    );
    const initial = await setup(tables).load("all");
    // A busy site's form data consumes part of the shared knowledge budget.
    // Ensure the new 12,000-character cap is actually exceeded before bounding.
    const formOptions = boundWorkspaceFormOptions(busyFormOptions(), {
      activeSiteId: "site-a",
      membershipId: "me",
    });
    const snapshot = { ...initial, formOptions };
    expect(JSON.stringify(snapshot).length).toBeGreaterThan(
      WORKSPACE_KNOWLEDGE_CAP,
    );
    const result = boundWorkspaceKnowledge(snapshot);
    expect(result.truncated).toBe(true);
    expect(result.formOptions).toEqual(formOptions);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_KNOWLEDGE_CAP,
    );
    expect(Object.keys(result.modules)).toHaveLength(9);
    expect(result.modules.training).not.toHaveProperty("notableItems");
  });
  it("drops operational detail before breadth-first structure, and reports snapshot trimming counts", () => {
    const formOptions = boundWorkspaceFormOptions(busyFormOptions(), {
      activeSiteId: "site-a",
      membershipId: "me",
    });
    const units: NonNullable<
      WorkspaceKnowledgeSnapshot["siteStructure"]
    >["units"] = [
      ["Operations", "function", "site"],
      ["Preparation", "area", "Operations"],
      ...Array.from({ length: 58 }, (_, i): [string, string, string] => [
        "Line " + i + "x".repeat(35),
        "line",
        "Preparation",
      ]),
    ];
    const snapshot: WorkspaceKnowledgeSnapshot = {
      scope: {
        mode: "site",
        activeSiteName: "Site A",
        accessibleSiteNames: [],
        generatedAt: "",
      },
      modules: {
        actions: {
          permitted: true,
          counts: { total: 5 },
          notableItems: Array.from({ length: 5 }, (_, i) => ({
            code: String(i),
            title: "T".repeat(80),
            status: "open",
            dueDate: null,
          })),
          ops: { byStatus: { open: 5 }, due: { hasDueDates: true } },
        },
      },
      usage: { unavailable: true },
      siteStructure: {
        site: "Site A",
        units,
        shownCount: 60,
        unitCount: 60,
        canManage: true,
      },
      unitCreateInChat: true,
      siteSetupReadiness: { mode: "all", explanation: "X".repeat(1400) },
      formOptions,
    };
    const result = boundWorkspaceKnowledge(snapshot, "change existing units");
    expect(result.modules.actions).not.toHaveProperty("notableItems");
    expect(result.modules.actions).not.toHaveProperty("ops");
    expect(result.siteStructure?.truncated).toBe(true);
    expect(result.siteStructure?.unitCount).toBe(60);
    expect(result.siteStructure?.shownCount).toBe(
      result.siteStructure?.units.length,
    );
    expect(result.siteStructure?.units.slice(0, 2)).toEqual([
      ["Operations", "function", "site"],
      ["Preparation", "area", "Operations"],
    ]);
    expect(result.unitCreateInChat).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_KNOWLEDGE_CAP,
    );
  });

  it("gates options, scopes directory and programmes, and uses the server labels", async () => {
    const { load, rpc } = setup({
      suggestion_programme_versions: [
        { id: "p1", applicable_unit_id: "child-a", organisation_id: "org" },
        { id: "p2", applicable_unit_id: "site-b", organisation_id: "org" },
      ],
    });
    grant.mockImplementation(async (k) =>
      ["suggestions.submit", "actions.create", "actions.assign"].includes(k),
    );
    rpc.mockImplementation(async (name) => ({
      error: null,
      data:
        name === "get_current_membership_primary_unit"
          ? { has_primary_unit: true, unit_name: "Assembly" }
          : name === "get_people_directory"
            ? { people: [{ membership_id: "someone", display_name: "Jordan" }] }
            : {
                programmes: [
                  {
                    programme_version_id: "p1",
                    programme_name: "Bodmin improvement",
                  },
                  {
                    programme_version_id: "p2",
                    programme_name: "Outside site",
                  },
                ],
                categories: [{ category_id: "c1", category_name: "Safety" }],
              },
    }));
    const options = (await load("site")).formOptions;
    expect(options?.suggestions).toMatchObject({
      canSubmit: true,
      primaryUnitName: "Assembly",
      programmes: [{ id: "p1", name: "Bodmin improvement" }],
    });
    expect(rpc).toHaveBeenCalledWith("get_people_directory", {
      target_page: 1,
      target_page_size: 20,
      target_site_unit_id: "site-a",
    });
    expect(options?.actions).toMatchObject({
      site: "Site A",
      assignees: [
        { membershipId: "me", displayName: "Me" },
        { membershipId: "someone", displayName: "Jordan" },
      ],
    });
    const grounded = groundWorkspaceQuestionCard(
      {
        questions: [
          {
            id: "p",
            prompt: "Which programme?",
            field_key: "programme_version_id",
            allow_custom: true,
            options: [
              { label: "Fake", value: "p1" },
              { label: "Wrong site", value: "p2" },
            ],
          },
          {
            id: "c",
            prompt: "Which category?",
            field_key: "category_id",
            allow_custom: false,
            options: [{ label: "Fake", value: "c2" }],
          },
          {
            id: "a",
            prompt: "Who owns this?",
            field_key: "assignee_membership_id",
            allow_custom: false,
            options: [{ label: "Unknown", value: "outside" }],
          },
        ],
      },
      options,
    );
    expect(grounded.card?.questions).toMatchObject([
      {
        id: "p",
        allow_custom: false,
        options: [{ value: "p1", label: "Bodmin improvement" }],
      },
    ]);
    expect(grounded.messages).toHaveLength(2);
    grant.mockImplementation(async (k) => k === "actions.create");
    rpc.mockClear();
    const limited = (await load("site")).formOptions;
    expect(limited?.suggestions).toBeUndefined();
    expect(limited?.actions).toMatchObject({
      assignees: [{ membershipId: "me", displayName: "Me" }],
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("grounds setup areas to server names and makes the other setup answers free text", () => {
    const result = groundWorkspaceQuestionCard(
      {
        questions: [
          {
            id: "areas",
            prompt: "Where?",
            field_key: "setup_areas",
            allow_custom: true,
            options: [{ label: "Other site", value: "Other site" }],
          },
          {
            id: "threshold",
            prompt: "What threshold?",
            field_key: "setup_threshold",
            allow_custom: false,
            options: [{ label: "80", value: "80" }],
          },
        ],
      },
      undefined,
      ["Packing", "Mixing", "Mixing", "33333333-3333-4333-8333-333333333333"],
    );
    expect(result.card?.questions).toMatchObject([
      {
        field_key: "setup_areas",
        allow_custom: false,
        options: [
          { label: "All areas at this site", value: "all_site_areas" },
          { label: "Packing", value: "Packing" },
        ],
      },
      { field_key: "setup_threshold", allow_custom: true, options: [] },
    ]);
  });

  it("reads only active descendants of the server-selected site as setup areas", async () => {
    const { from } = setup({
      organisation_units: [
        {
          id: "site-a",
          name: "Site A",
          status: "active",
          organisation_id: "org",
        },
        {
          id: "child-a",
          name: "Packing",
          status: "active",
          organisation_id: "org",
        },
        {
          id: "archive",
          name: "Archive",
          status: "archived",
          organisation_id: "org",
        },
        {
          id: "site-b",
          name: "Site B",
          status: "active",
          organisation_id: "org",
        },
        {
          id: "foreign",
          name: "Other org",
          status: "active",
          organisation_id: "other",
        },
      ],
    });
    const db = { from } as unknown as SupabaseClient<Database>;
    expect(
      await loadWorkspaceSetupAreas(db, site("site"), "org", {
        unitIds: ["site-a", "child-a", "archive", "foreign"],
      }),
    ).toEqual([{ id: "child-a", name: "Packing" }]);
    expect(await loadWorkspaceSetupAreas(db, site("all"), "org")).toEqual([]);
    await expect(
      loadWorkspaceSetupAreas(db, site("site"), "org", { unitIds: ["site-b"] }),
    ).rejects.toThrow(/scope/);
  });

  it("drops setup-action keys when readiness exceeds its budget", () => {
    const bounded = boundWorkspaceKnowledge({
      scope: {
        mode: "site",
        activeSiteName: "Site A",
        accessibleSiteNames: [],
        generatedAt: "",
      },
      modules: {},
      usage: { restricted: "restricted to LeanAI administrators" },
      siteSetupReadiness: { mode: "all", explanation: "X".repeat(1900) },
      setupActionsInChat: ["site_suggestions", "site_gemba"],
    });
    expect(bounded).toMatchObject({ truncated: true });
    expect(bounded.siteSetupReadiness).toBeUndefined();
    expect(bounded.setupActionsInChat).toBeUndefined();
  });

  it("keeps the asked SLA and both protected context blocks over the shared ops cap", () => {
    const siteSetupReadiness = {
      mode: "all" as const,
      explanation: "Choose a site.",
    };
    const formOptions = {
      actions: { site: null, assignees: [], priorities: ["normal" as const] },
    };
    const huge = {
      permitted: true as const,
      counts: { total: 4 },
      notableItems: [
        { code: "CASE-1", title: "Delay", status: "active", dueDate: null },
      ],
      ops: {
        byStatus: Object.fromEntries(
          Array.from({ length: 180 }, (_, i) => [`status_${i}`, 1]),
        ),
        due: { hasDueDates: true, overdue: 1 },
      },
    };
    const snapshot: WorkspaceKnowledgeSnapshot = {
      scope: {
        mode: "all",
        activeSiteName: null,
        accessibleSiteNames: [],
        generatedAt: "",
      },
      modules: {
        projects: huge,
        suggestions: {
          permitted: true,
          counts: { total: 3 },
          ops: {
            byStatus: { submitted: 2, under_review: 1 },
            mine: { total: 2, mineAwaitingReview: 2, reviewSlaOverdue: 1 },
            due: { hasDueDates: false },
            reviewSla: { overdue: 1, dueSoon: 0, noReviewTarget: 0 },
          },
        },
      },
      usage: { unavailable: true },
      siteSetupReadiness,
      formOptions,
    };
    const result = boundWorkspaceKnowledge(
      snapshot,
      "How many overdue suggestions do I have?",
    );
    expect(result.truncated).toBe(true);
    expect(result.siteSetupReadiness).toEqual(siteSetupReadiness);
    expect(result.formOptions).toEqual(formOptions);
    expect(result.modules.projects).not.toHaveProperty("notableItems");
    expect(result.modules.projects).not.toHaveProperty("ops.byStatus");
    expect(result.modules.suggestions).toHaveProperty(
      "ops.mine.reviewSlaOverdue",
      1,
    );
    expect(result.modules.suggestions).toHaveProperty(
      "ops.byStatus.submitted",
      2,
    );
    const ops = Object.fromEntries(
      Object.entries(result.modules).map(([key, value]) => [
        key,
        "ops" in value ? value.ops : undefined,
      ]),
    );
    expect(JSON.stringify(ops).length).toBeLessThanOrEqual(WORKSPACE_OPS_CAP);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_KNOWLEDGE_CAP,
    );
  });

  it("removes row IDs instead of substituting them for missing display codes", async () => {
    const id = "672ef239-b6a0-4e6e-b20c-2d0bf02d7706";
    const { load } = setup({
      actions: [
        {
          ...action(id, "site-a", "Investigate downtime"),
          action_number: null,
        },
      ],
    });
    const result = await load("site");
    expect(result.modules.actions).toMatchObject({
      notableItems: [{ code: "", title: "Investigate downtime" }],
    });
    expect(JSON.stringify(result)).not.toContain(id);
  });

  it("keeps the exact next-step route and caps serialized site readiness", async () => {
    const keys = [
      "site_structure",
      "site_people",
      "org_ci_foundations",
      "site_suggestions",
      "site_five_s",
      "site_gemba",
      "site_maturity_assessment",
      "site_skills_training",
    ] as const;
    const steps: SiteSetupStep[] = keys.map((key, i) => ({
      key,
      order: i + 1,
      scope: key === "org_ci_foundations" ? "organisation" : "site",
      label: i === 0 ? "Site structure" : key,
      status: i === 5 ? "ready" : "missing",
      why: "Long explanation. ".repeat(120),
      route: "/platform/settings/structure",
      routeLabel: "Open organisation structure",
      canApplyInChat: [0, 3, 4, 5].includes(i),
    }));
    vi.mocked(loadLeanAiSiteSetupReadiness).mockResolvedValueOnce({
      mode: "site",
      siteName: "Site A",
      steps,
      nextPrerequisite: steps[0]!,
      readyCount: 0,
      checkedCount: steps.length,
    });
    const result = await setup().load("site");
    expect(result.truncated).toBe(true);
    expect(result.siteSetupReadiness).toMatchObject({
      mode: "site",
      nextPrerequisite: {
        key: "site_structure",
        route: "/platform/settings/structure",
        canApplyInChat: true,
      },
    });
    expect(result.setupActionsInChat).toEqual([
      "site_structure",
      "site_suggestions",
      "site_five_s",
    ]);
    expect(
      JSON.stringify(result.siteSetupReadiness).length,
    ).toBeLessThanOrEqual(WORKSPACE_SITE_SETUP_CAP);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_KNOWLEDGE_CAP,
    );
  });

  it("marks the response truncated if the setup block cannot fit after shortening", async () => {
    vi.mocked(loadLeanAiSiteSetupReadiness).mockResolvedValueOnce({
      mode: "all",
      explanation: "a".repeat(WORKSPACE_SITE_SETUP_CAP + 1),
    });
    const result = await setup().load("all");
    expect(result.truncated).toBe(true);
    expect(result.siteSetupReadiness).toBeUndefined();
  });

  it("bounds form options and contains failures", async () => {
    grant.mockResolvedValue(true);
    const { load, rpc } = setup();
    const long = "x".repeat(100);
    rpc.mockImplementation(async (name) => ({
      error:
        name === "get_current_membership_primary_unit"
          ? { message: "down" }
          : null,
      data:
        name === "get_people_directory"
          ? {
              people: Array.from({ length: 20 }, (_, i) => ({
                membership_id: String(i).padEnd(36, "x"),
                display_name: long,
              })),
            }
          : null,
    }));
    const options = (await load("all")).formOptions;
    expect(options?.suggestions).toEqual({ unavailable: true });
    // Even all 15 directory entries now fit in the shared cap.
    expect(options?.truncated).toBeUndefined();
    expect(JSON.stringify(options).length).toBeLessThanOrEqual(
      WORKSPACE_FORM_OPTIONS_CAP,
    );
    expect(options?.actions).toMatchObject({
      site: null,
      assignees: expect.arrayContaining([
        { membershipId: "me", displayName: "Me" },
      ]),
    });
  });

  it("balances all four busy catalogues without losing either draft module", () => {
    expect(WORKSPACE_FORM_OPTIONS_CAP).toBe(8000);
    expect(WORKSPACE_KNOWLEDGE_CAP).toBe(12000);
    const source = busyFormOptions();
    const defaults = { activeSiteId: "site-a", membershipId: "me" };
    const original = JSON.stringify(source);
    const options = boundWorkspaceFormOptions(source, defaults);
    expect(options.truncated).toBe(true);
    expect(JSON.stringify(options).length).toBeLessThanOrEqual(8000);
    expect(JSON.stringify(source)).toBe(original); // fresh approval data is unmodified
    expect(boundWorkspaceFormOptions(source, defaults)).toEqual(options);
    for (const key of ["problemSolving", "projects"] as const) {
      const block = options[key];
      expect(block).toMatchObject({
        canCreate: true,
        owners: expect.arrayContaining([
          { membershipId: "me", displayName: "Me" },
        ]),
        units: expect.arrayContaining([{ id: "site-a", name: "Site A" }]),
      });
      if (!block || "unavailable" in block)
        throw new Error("Draft catalogue lost");
      const catalogue =
        "methods" in block ? block.methods : block.methodologies;
      expect(catalogue.length).toBeGreaterThanOrEqual(1);
      expect(block.priorities).toHaveLength(4);
      // The nominal 2,400-character allocation is reserved per draft module
      // rather than one draft's large lists evicting the other.
      expect(JSON.stringify(block).length).toBeGreaterThan(1800);
    }
    expect(options.suggestions).toMatchObject({
      canSubmit: true,
      programmes: expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
      categories: expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
    });
    expect(options.actions).toMatchObject({
      assignees: expect.arrayContaining([
        { membershipId: "me", displayName: "Me" },
      ]),
    });
  });

  it("lends unused module space deterministically to a busy draft catalogue", () => {
    const source = busyFormOptions();
    const defaults = { activeSiteId: "site-a", membershipId: "me" };
    const baseline = boundWorkspaceFormOptions(source, defaults);
    const lent = boundWorkspaceFormOptions(
      {
        ...source,
        suggestions: { unavailable: true },
        actions: { unavailable: true },
      },
      defaults,
    );
    expect(lent.suggestions).toEqual({ unavailable: true });
    expect(lent.actions).toEqual({ unavailable: true });
    expect(lent.problemSolving).toMatchObject({ canCreate: true });
    expect(lent.projects).toMatchObject({ canCreate: true });
    expect(JSON.stringify(lent.problemSolving).length).toBeGreaterThan(
      JSON.stringify(baseline.problemSolving).length,
    );
    expect(JSON.stringify(lent.projects).length).toBeGreaterThan(1800);
    expect(JSON.stringify(lent).length).toBeLessThanOrEqual(8000);
  });
});
