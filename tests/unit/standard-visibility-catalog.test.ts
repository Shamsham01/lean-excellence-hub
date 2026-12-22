import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { countVisibleStandards } from "@/lib/operational/standard-visibility";
import {
  buildFiveSOverviewCatalogRows,
  buildGembaOverviewCatalogRows,
} from "@/lib/operational/overview-catalog-rows";

vi.mock("@/app/(platform)/platform/5s/actions", () => ({
  startFiveSAuditFromForm: vi.fn(),
}));
vi.mock("@/app/(platform)/platform/gemba/actions", () => ({
  startGembaWalkFromForm: vi.fn(),
}));
const { site, units } = vi.hoisted(() => ({
  site: {
    mode: "site" as const,
    activeSiteId: "site-a",
    sites: [
      { id: "site-a", name: "A", code: "A" },
      { id: "site-b", name: "B", code: "B" },
    ],
    locked: false,
  },
  units: [
    {
      id: "site-a",
      name: "A",
      code: "A",
      status: "active",
      unit_type: "site",
      parent_unit_id: null,
    },
    {
      id: "area-a",
      name: "Area",
      code: "area",
      status: "active",
      unit_type: "area",
      parent_unit_id: "site-a",
    },
    {
      id: "site-b",
      name: "B",
      code: "B",
      status: "active",
      unit_type: "site",
      parent_unit_id: null,
    },
  ],
}));
vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: async () => ({ context: site, units }),
}));

const standards = [
  { id: "local-a", display_name: "Local A", visibility_scope: "site" },
  { id: "local-b", display_name: "Local B", visibility_scope: "site" },
  { id: "global", display_name: "Global", visibility_scope: "org" },
  { id: "draft", display_name: "Draft", visibility_scope: "site" },
];
type Row = Record<string, unknown>;
function client(kind: "five_s" | "gemba") {
  const prefix = kind === "five_s" ? "five_s_standard" : "gemba_definition";
  const id = kind === "five_s" ? "standard_id" : "definition_id";
  const mappings = [
    { [id]: "local-a", unit_id: "area-a" },
    { [id]: "local-b", unit_id: "site-b" },
    { [id]: "global", unit_id: "site-b" },
  ];
  const rows: Record<string, Row[]> = {
    organisation_unit_closure: [
      { ancestor_unit_id: "site-a", descendant_unit_id: "site-a" },
      { ancestor_unit_id: "site-a", descendant_unit_id: "area-a" },
    ],
    organisation_units: units,
    [prefix + "_versions"]: standards
      .slice(0, 3)
      .map((s) => ({ [id]: s.id, status: "published" })),
    [prefix + "_applicable_units"]: mappings,
    [prefix + "s"]: standards.map((s) => ({
      ...s,
      archived_at: null,
      [prefix + "_applicable_units"]: mappings.filter((r) => r[id] === s.id),
    })),
  };
  return {
    from: (table: string) => {
      let matched = rows[table] ?? [];
      const q = {
        select: () => q,
        order: () => q,
        eq: (key: string, value: unknown) => {
          matched = matched.filter((r) => r[key] === value);
          return q;
        },
        is: (key: string, value: unknown) => {
          matched = matched.filter((r) => r[key] === value);
          return q;
        },
        in: (key: string, values: unknown[]) => {
          matched = matched.filter((r) => values.includes(r[key]));
          return q;
        },
        range: (a: number, b: number) =>
          Promise.resolve({ data: matched.slice(a, b + 1), error: null }),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: matched, error: null }).then(resolve),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}
describe.each(["five_s", "gemba"] as const)(
  "%s catalogue visibility",
  (kind) => {
    it("filters overview to own local and Global; Global units are all active site units", async () => {
      const rows = await (
        kind === "five_s"
          ? buildFiveSOverviewCatalogRows
          : buildGembaOverviewCatalogRows
      )(client(kind), standards);
      expect(rows.map((r) => [r.id, r.badge])).toEqual([
        ["local-a", "Site"],
        ["global", "Org"],
      ]);
      expect(rows[0]?.start?.units.map((u) => u.id)).toEqual(["area-a"]);
      expect(rows[1]?.start?.units.map((u) => u.id)).toEqual([
        "site-a",
        "area-a",
      ]);
    });
    it("counts Local and Global in setup, preserving All sites", async () => {
      const c = client(kind);
      expect(await countVisibleStandards(c, site, kind)).toBe(2);
      const all: ActiveSiteContext = {
        ...site,
        mode: "all",
        activeSiteId: null,
      };
      expect(await countVisibleStandards(c, all, kind)).toBe(4);
    });
  },
);
