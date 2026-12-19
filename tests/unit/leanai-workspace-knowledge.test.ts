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
import { WORKSPACE_FORM_OPTIONS_CAP } from "@/modules/leanai-context/workspace/form-options";
import { groundWorkspaceQuestionCard } from "@/modules/leanai-context/workspace/form-grounding";
import { loadLeanAiSiteSetupReadiness } from "@/modules/leanai-context/workspace/site-setup-readiness";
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
    load: (mode: ActiveSiteContext["mode"]) =>
      loadLeanAiWorkspaceKnowledge({
        supabase,
        site: site(mode),
        organisationId: "org",
        membershipId: "me",
      }),
  };
}

describe("workspace knowledge snapshot", () => {
  beforeEach(() => {
    grant.mockImplementation(async (key) => key === "actions.read");
    scoped.mockResolvedValue(false);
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
    const result = await setup(tables).load("all");
    expect(result.truncated).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(
      WORKSPACE_KNOWLEDGE_CAP,
    );
    expect(Object.keys(result.modules)).toHaveLength(9);
    expect(result.modules.training).not.toHaveProperty("notableItems");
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
      status: "missing",
      why: "Long explanation. ".repeat(120),
      route: "/platform/settings/structure",
      routeLabel: "Open organisation structure",
      canApplyInChat: i === 0,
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
    expect(options?.truncated).toBe(true);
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
});
