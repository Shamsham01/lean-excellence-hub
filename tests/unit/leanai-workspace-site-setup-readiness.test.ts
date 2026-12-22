import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadLeanAiSiteSetupReadiness } from "@/modules/leanai-context/workspace/site-setup-readiness";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { Database } from "@/platform/supabase/database.types";

const { scoped, grant, permission, entitlements, inviteOffers } = vi.hoisted(
  () => ({
    inviteOffers: vi.fn(),
    scoped: vi.fn<(key: string, unitId?: string | null) => Promise<boolean>>(),
    grant: vi.fn<(key: string) => Promise<boolean>>(),
    permission: vi.fn<(key: string) => Promise<boolean>>(),
    entitlements: vi.fn<() => Promise<{ modules: Record<string, boolean> }>>(),
  }),
);
vi.mock("@/modules/leanai-context/workspace/setup-invite-access", () => ({
  loadWorkspaceInviteAccess: inviteOffers,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasScopedPermission: scoped,
  currentMemberHasGrantPermission: grant,
  currentMemberHasPermission: permission,
}));
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: entitlements,
}));

const siteA = "11111111-1111-4111-8111-111111111111";
const siteB = "22222222-2222-4222-8222-222222222222";
const childA = "33333333-3333-4333-8333-333333333333";
const childB = "44444444-4444-4444-8444-444444444444";
const inactiveChildA = "55555555-5555-4555-8555-555555555555";
const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: siteA,
  locked: false,
  sites: [
    { id: siteA, name: "Deserts Deluxe", code: "dd" },
    { id: siteB, name: "Bodmin", code: "bod" },
  ],
};
type Row = Record<string, unknown>;
const orgRow = (fields: Row = {}): Row => ({
  organisation_id: "org",
  ...fields,
});
const unit = (id: string, unit_type: string, status = "active"): Row =>
  orgRow({ id, status, unit_type });
const closure = (ancestor_unit_id: string, descendant_unit_id: string) =>
  orgRow({ ancestor_unit_id, descendant_unit_id });

function setup({
  rows,
  errors = {},
  people = { total_count: 0 },
  directoryError = null,
  activeSite = site,
}: {
  rows?: Partial<Record<keyof Database["public"]["Tables"], Row[]>>;
  errors?: Record<string, string>;
  people?: unknown;
  directoryError?: { code: string } | null;
  activeSite?: ActiveSiteContext;
} = {}) {
  const tables: Record<string, Row[]> = {
    organisation_units: [
      unit(siteA, "site"),
      unit(siteB, "site"),
      unit(inactiveChildA, "department", "archived"),
      unit(childB, "department"),
    ],
    organisation_unit_closure: [
      closure(siteA, inactiveChildA),
      closure(siteB, childB),
    ],
    maturity_model_versions: [orgRow({ status: "published" })],
    ci_project_methodologies: [orgRow({ status: "active" })],
    ci_project_methodology_versions: [
      orgRow({
        status: "published",
        "ci_project_methodologies.status": "active",
      }),
    ],
    problem_solving_methods: [orgRow({ status: "active" })],
    suggestion_categories: [orgRow({ status: "active" })],
    suggestion_programme_versions: [
      orgRow({
        lifecycle: "published",
        "suggestion_programmes.status": "active",
        applicable_unit_id: childB,
      }),
    ],
    five_s_standards: [
      orgRow({
        "five_s_standard_versions.status": "published",
        "five_s_standard_applicable_units.unit_id": childB,
      }),
    ],
    gemba_definitions: [
      orgRow({
        "gemba_definition_versions.status": "published",
        "gemba_definition_applicable_units.unit_id": childB,
      }),
    ],
    maturity_assessments: [orgRow({ site_unit_id: siteB, unit_id: childB })],
    ...rows,
  };
  const filters: Array<[string, string, unknown]> = [];
  const from = vi.fn((table: string) => {
    let matching = [...(tables[table] ?? [])].map((row) =>
      table === "five_s_standards" || table === "gemba_definitions"
        ? { visibility_scope: "site", archived_at: null, ...row }
        : row,
    );
    let head = false;
    let single = false;
    const builder = {
      select: (_columns: string, options?: { head?: boolean }) => {
        head = options?.head ?? false;
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push([table, column, value]);
        matching = matching.filter((row) => row[column] === value);
        return builder;
      },
      is: (column: string, value: unknown) => {
        matching = matching.filter((row) => row[column] === value);
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        filters.push([table, column, values]);
        matching = matching.filter((row) => values.includes(row[column]));
        return builder;
      },
      or: (predicate: string) => {
        filters.push([table, "or", predicate]);
        if (table === "suggestion_programme_versions") {
          const ids = predicate
            .match(
              /^applicable_unit_id\.is\.null,applicable_unit_id\.in\.\(([^)]*)\)$/,
            )?.[1]
            ?.split(",");
          matching = matching.filter(
            (row) =>
              row.applicable_unit_id === null ||
              ids?.includes(String(row.applicable_unit_id)),
          );
        } else {
          const match = predicate.match(
            /^site_unit_id\.eq\.([^,]+),and\(site_unit_id\.is\.null,unit_id\.in\.\(([^)]*)\)\)$/,
          );
          matching = matching.filter(
            (row) =>
              row.site_unit_id === match?.[1] ||
              (row.site_unit_id === null &&
                match?.[2]?.split(",").includes(String(row.unit_id))),
          );
        }
        return builder;
      },
      order: () => builder,
      range: () => builder,
      maybeSingle: () => {
        single = true;
        return builder;
      },
      then: (resolve: (value: unknown) => void) =>
        resolve({
          data: head ? null : single ? (matching[0] ?? null) : matching,
          count: head ? matching.length : null,
          error: errors[table] ? { code: errors[table] } : null,
        }),
    };
    return builder;
  });
  const rpc = vi.fn(async () => ({ data: people, error: directoryError }));
  return {
    from,
    rpc,
    filters,
    load: (scope?: { unitIds: string[] | null } | null) =>
      loadLeanAiSiteSetupReadiness({
        supabase: { from, rpc } as unknown as SupabaseClient<Database>,
        site: activeSite,
        organisationId: "org",
        membershipId: "member",
        ...(scope === undefined ? {} : { scope }),
      }),
  };
}

describe("LeanAI per-site setup readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inviteOffers.mockResolvedValue([]);
    grant.mockResolvedValue(true);
    scoped.mockResolvedValue(true);
    permission.mockResolvedValue(true);
    entitlements.mockResolvedValue({
      modules: {
        maturity: true,
        problem_solving: true,
        projects: true,
        suggestions: true,
        five_s: true,
        gemba: true,
        skills: true,
        training: true,
      },
    });
  });

  it("offers eligible invitations, Maturity and the remaining starter catalogue", async () => {
    inviteOffers.mockResolvedValue([{ value: "operator" }]);
    const load = async (draft: boolean) => {
      const result = await setup({
        rows: {
          maturity_model_versions: [],
          skills: [orgRow({ status: "active" })],
          training_setup_bundles: draft
            ? [
                orgRow({
                  status: "draft",
                  template_key: "leh-manufacturing-training-starter",
                }),
              ]
            : [],
        },
      }).load();
      if (!("mode" in result) || result.mode !== "site")
        throw new Error("Expected site");
      return Object.fromEntries(result.steps.map((step) => [step.key, step]));
    };
    expect(await load(false)).toMatchObject({
      site_people: { status: "missing", canApplyInChat: true },
      org_ci_foundations: { status: "missing", canApplyInChat: true },
      site_skills_training: {
        status: "missing",
        canApplyInChat: true,
        route: "/platform/training/setup",
      },
      site_maturity_assessment: { canApplyInChat: false },
    });
    expect((await load(true)).site_skills_training).toMatchObject({
      status: "missing",
      canApplyInChat: false,
    });
  });

  it("treats unpublished methodologies as missing and permits chat setup only for organisation managers", async () => {
    const { load } = setup({
      rows: {
        ci_project_methodology_versions: [
          orgRow({
            status: "draft",
            "ci_project_methodologies.status": "active",
          }),
        ],
      },
    });
    const foundation = async () => {
      const result = await load();
      if (!("mode" in result) || result.mode !== "site")
        throw new Error("Expected site");
      return result.steps.find((s) => s.key === "org_ci_foundations");
    };
    expect(await foundation()).toMatchObject({
      status: "missing",
      route: "/platform/projects/methodologies",
      canApplyInChat: true,
    });
    scoped.mockImplementation(
      async (key, unitId) => key !== "projects.manage" || !!unitId,
    );
    expect(await foundation()).toMatchObject({
      status: "missing",
      canApplyInChat: false,
    });
  });

  it("keeps a saved Skills draft incomplete while offering missing Training", async () => {
    const result = await setup({
      rows: {
        skills: [orgRow({ status: "draft" })],
        skill_setup_bundles: [
          orgRow({
            status: "draft",
            template_key: "leh-general-manufacturing-skills",
          }),
        ],
        training_course_versions: [],
      },
    }).load();
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(
      result.steps.find((step) => step.key === "site_skills_training"),
    ).toMatchObject({
      status: "missing",
      canApplyInChat: true,
      route: "/platform/training/setup",
      why: expect.stringContaining("skills: existing starter, review in setup"),
    });
  });

  it("enables only missing, permitted setup writes and requires active child areas for 5S and Gemba", async () => {
    const handle = setup({
      rows: {
        organisation_units: [unit(siteA, "site"), unit(childA, "department")],
        organisation_unit_closure: [closure(siteA, childA)],
        suggestion_categories: [],
      },
    });
    const flags = async (load = handle.load) => {
      const result = await load();
      if (!("mode" in result) || result.mode !== "site")
        throw new Error("Expected site");
      return Object.fromEntries(
        result.steps.map(({ key, canApplyInChat }) => [key, canApplyInChat]),
      );
    };
    expect(await flags()).toMatchObject({
      org_ci_foundations: true,
      site_suggestions: true,
      site_five_s: true,
      site_gemba: true,
      site_people: false,
      site_skills_training: true,
      site_maturity_assessment: true,
    });
    permission.mockResolvedValue(false);
    scoped.mockImplementation(
      async (key, unitId) =>
        key !== "maturity.assess.self" &&
        key !== "maturity.assess.formal" &&
        key !== "gemba.definitions.manage" &&
        (key !== "five_s.standards.manage" || unitId === siteA),
    );
    expect(await flags()).toMatchObject({
      org_ci_foundations: false,
      site_suggestions: false,
      site_five_s: true,
      site_gemba: false,
      site_maturity_assessment: false,
    });
    expect(await flags(setup().load)).toMatchObject({
      site_five_s: false,
      site_gemba: false,
    });
    permission.mockResolvedValue(true);
    expect(
      await flags(
        setup({
          rows: {
            organisation_units: [
              unit(siteA, "site"),
              unit(childA, "department"),
            ],
            organisation_unit_closure: [closure(siteA, childA)],
          },
          errors: {
            suggestion_categories: "42501",
            suggestion_programme_versions: "42501",
            five_s_standards: "42501",
            gemba_definitions: "50000",
          },
        }).load,
      ),
    ).toMatchObject({
      org_ci_foundations: false,
      site_suggestions: false,
      site_five_s: false,
      site_gemba: false,
    });
  });

  it("reports the blank site's missing setup in order despite organisation and site B data", async () => {
    const { load, rpc, filters } = setup();
    const readiness = await load();
    if (!("mode" in readiness) || readiness.mode !== "site")
      throw new Error("Expected site");
    expect(readiness.siteName).toBe("Deserts Deluxe");
    expect(readiness.steps.map(({ key, status }) => [key, status])).toEqual([
      ["site_structure", "missing"],
      ["site_people", "missing"],
      ["org_ci_foundations", "ready"],
      ["site_suggestions", "missing"],
      ["site_five_s", "missing"],
      ["site_gemba", "missing"],
      ["site_maturity_assessment", "missing"],
      ["site_skills_training", "missing"],
    ]);
    expect(readiness.nextPrerequisite).toMatchObject({
      key: "site_structure",
      route: "/platform/settings/structure",
      canApplyInChat: true,
    });
    expect(readiness).toMatchObject({ checkedCount: 8, readyCount: 1 });
    expect(readiness.steps[2]).toMatchObject({
      scope: "organisation",
      why: expect.stringContaining("published frameworks: 1"),
    });
    expect(rpc).toHaveBeenCalledWith("get_people_directory", {
      target_site_unit_id: siteA,
      target_status: "active",
      target_page_size: 1,
    });
    expect(filters).toContainEqual([
      "five_s_standards",
      "five_s_standard_applicable_units.unit_id",
      [siteA, inactiveChildA],
    ]);
    expect(filters).toContainEqual([
      "gemba_definitions",
      "gemba_definition_applicable_units.unit_id",
      [siteA, inactiveChildA],
    ]);
    expect(scoped).toHaveBeenCalledWith("hierarchy.read", siteA);
  });

  it("recognises published Global catalogues without local applicability", async () => {
    const { load } = setup({
      rows: {
        five_s_standards: [
          orgRow({
            visibility_scope: "org",
            "five_s_standard_versions.status": "published",
            "five_s_standard_applicable_units.unit_id": childB,
          }),
        ],
        gemba_definitions: [
          orgRow({
            visibility_scope: "org",
            "gemba_definition_versions.status": "published",
            "gemba_definition_applicable_units.unit_id": childB,
          }),
        ],
      },
    });
    const result = await load({ unitIds: [siteA, childA] });
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(result.steps.find((s) => s.key === "site_five_s")).toMatchObject({
      count: 1,
      status: "ready",
      canApplyInChat: false,
    });
    expect(result.steps.find((s) => s.key === "site_gemba")).toMatchObject({
      count: 1,
      status: "ready",
      canApplyInChat: false,
    });
  });
  it("recognises configured selected-site data, exact mappings and org-wide programmes", async () => {
    const { load, from } = setup({
      people: { total_count: 2 },
      rows: {
        organisation_units: [unit(siteA, "site"), unit(childA, "area")],
        suggestion_programme_versions: [
          orgRow({
            lifecycle: "published",
            "suggestion_programmes.status": "active",
            applicable_unit_id: null,
          }),
          orgRow({
            lifecycle: "draft",
            "suggestion_programmes.status": "active",
            applicable_unit_id: childA,
          }),
          orgRow({
            lifecycle: "published",
            "suggestion_programmes.status": "inactive",
            applicable_unit_id: siteA,
          }),
        ],
        five_s_standards: [
          orgRow({
            "five_s_standard_versions.status": "published",
            "five_s_standard_applicable_units.unit_id": childA,
          }),
        ],
        gemba_definitions: [
          orgRow({
            "gemba_definition_versions.status": "published",
            "gemba_definition_applicable_units.unit_id": childA,
          }),
        ],
        maturity_assessments: [orgRow({ site_unit_id: null, unit_id: childA })],
        skills: [orgRow({ status: "active" })],
        training_course_versions: [orgRow({ status: "published" })],
        skill_requirements: [orgRow({ organisational_unit_id: childA })],
        training_requirements: [orgRow({ organisational_unit_id: null })],
      },
    });
    const readiness = await load({ unitIds: [siteA, childA] });
    if (!("mode" in readiness) || readiness.mode !== "site")
      throw new Error("Expected site");
    expect(readiness).toMatchObject({
      checkedCount: 8,
      readyCount: 8,
      nextPrerequisite: null,
    });
    expect(readiness.steps[0]).toMatchObject({ count: 1 });
    expect(readiness.steps[1]).toMatchObject({ count: 2 });
    expect(readiness.steps[3]).toMatchObject({ count: 1 });
    expect(readiness.steps[4]?.route).toBe("/platform/5s/standards");
    expect(readiness.steps[5]?.route).toBe("/platform/gemba/definitions");
    expect(readiness.steps[7]).toMatchObject({
      count: 2,
      why: expect.stringContaining("Site requirements: skills: 1; courses: 0"),
    });
    expect(from).not.toHaveBeenCalledWith("organisation_unit_closure");
  });

  it("does not convert missing permissions, hidden site root or rejected queries into missing data", async () => {
    scoped.mockImplementation(
      async (key) => key !== "hierarchy.read" && key !== "five_s.read",
    );
    const denied = setup();
    const unreadable = await denied.load();
    if (!("mode" in unreadable) || unreadable.mode !== "site")
      throw new Error("Expected site");
    expect(unreadable.steps[0]).toMatchObject({
      status: "restricted",
      canApplyInChat: false,
    });
    expect(denied.from).not.toHaveBeenCalledWith("organisation_units");
    expect(denied.from).not.toHaveBeenCalledWith("five_s_standards");

    scoped.mockResolvedValue(true);
    const hidden = setup({
      rows: { organisation_units: [unit(siteB, "site")] },
    });
    const result = await hidden.load();
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(result.steps[0]).toMatchObject({ status: "restricted" });
    expect(hidden.from).not.toHaveBeenCalledWith("organisation_unit_closure");

    const failing = setup({
      errors: { five_s_standards: "08006", gemba_definitions: "42501" },
    });
    const failed = await failing.load();
    if (!("mode" in failed) || failed.mode !== "site")
      throw new Error("Expected site");
    expect(failed.steps[4]?.status).toBe("unavailable");
    expect(failed.steps[5]?.status).toBe("restricted");
    expect(failed.checkedCount).toBe(6);
  });

  it("shows CI foundations ahead of assessments and suppresses inaccessible setup links", async () => {
    permission.mockImplementation(
      async (key) => key !== "maturity.models.manage",
    );
    const { load, from } = setup({
      people: { total_count: 1 },
      rows: {
        organisation_units: [unit(siteA, "site"), unit(childA, "line")],
        maturity_model_versions: [orgRow({ status: "draft" })],
      },
    });
    const result = await load({ unitIds: [siteA, childA] });
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(result.nextPrerequisite).toMatchObject({
      key: "org_ci_foundations",
      status: "missing",
      canOpenRoute: false,
    });
    expect(result.steps[6]).toMatchObject({
      key: "site_maturity_assessment",
      status: "missing",
      why: expect.stringContaining("CI foundations"),
      canApplyInChat: false,
    });
    expect(from).not.toHaveBeenCalledWith("maturity_assessments");
  });

  it("skips disabled modules without querying them and keeps core People setup", async () => {
    entitlements.mockResolvedValue({ modules: { suggestions: true } });
    const { from, load } = setup();
    const readiness = await load();
    if (!("mode" in readiness) || readiness.mode !== "site")
      throw new Error("Expected site");
    expect(readiness.steps.map(({ key }) => key)).toEqual([
      "site_structure",
      "site_people",
      "org_ci_foundations",
      "site_suggestions",
    ]);
    expect(from).not.toHaveBeenCalledWith("maturity_model_versions");
    expect(from).not.toHaveBeenCalledWith("training_requirements");
  });

  it("does not resolve a failed scope again and does not check all-sites mode", async () => {
    const failure = setup();
    const result = await failure.load(null);
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(result.steps[0]?.status).toBe("unavailable");
    expect(failure.from).not.toHaveBeenCalledWith("organisation_unit_closure");
    expect(failure.from).not.toHaveBeenCalledWith("five_s_standards");

    const all = setup({
      activeSite: { ...site, mode: "all", activeSiteId: null },
    });
    await expect(all.load()).resolves.toMatchObject({
      mode: "all",
      explanation: expect.stringContaining("Choose a site"),
    });
    expect(all.from).not.toHaveBeenCalled();
    expect(all.rpc).not.toHaveBeenCalled();
  });

  it("never calls an empty people directory authoritative without complete visibility", async () => {
    scoped.mockImplementation(async (key) => key !== "roles.read");
    const result = await setup().load();
    if (!("mode" in result) || result.mode !== "site")
      throw new Error("Expected site");
    expect(result.steps[1]?.status).toBe("restricted");
    expect(result.checkedCount).toBe(7);
  });
});
