import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  canManage: true,
  canShare: false,
  definitions: [] as unknown[],
  standards: [] as unknown[],
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/platform",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/modules/workplace/access", () => ({
  loadWorkplaceModuleView: vi.fn(async () => null),
}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: vi.fn(async () => state.canManage),
  currentMemberHasOrganisationScopedPermission: vi.fn(
    async () => state.canShare,
  ),
}));

vi.mock("@/modules/organisation/site-context-server", () => ({
  loadActiveSiteContext: vi.fn(async () => ({
    units: [],
    context: { mode: "site", activeSiteId: "site-1" },
  })),
}));

vi.mock("@/app/(platform)/platform/gemba/actions", () => ({
  createGembaDefinition: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/gemba/setup/actions", () => ({
  deployGembaQuickStart: vi.fn(),
}));

vi.mock("@/app/(platform)/platform/5s/actions", () => ({
  createFiveSStandard: vi.fn(),
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    rpc: async () => ({
      data: state.definitions
        .concat(state.standards)
        .filter(
          (row) =>
            state.canShare ||
            (row as { visibility_scope?: string }).visibility_scope !== "org",
        )
        .map((row) => (row as { id: string }).id),
      error: null,
    }),
    from: (table: string) => {
      const rows =
        table === "gemba_definitions"
          ? state.definitions
          : table === "five_s_standards"
            ? state.standards
            : table === "organisation_unit_closure"
              ? [{ descendant_unit_id: "site-1" }]
              : [];
      const result = Promise.resolve({ data: rows, error: null });
      const builder: Record<string, unknown> = {
        select: () => builder,
        is: () => builder,
        eq: () => builder,
        range: () => result,
        in: () => builder,
        order: () => builder,
        then: result.then.bind(result),
      };
      return builder;
    },
  })),
}));

import GembaDefinitionsPage from "@/app/(platform)/platform/gemba/definitions/page";
import FiveSStandardsPage from "@/app/(platform)/platform/5s/standards/page";

beforeEach(() => {
  state.canManage = true;
  state.canShare = false;
  state.definitions = [];
  state.standards = [];
});

afterEach(() => {
  cleanup();
});

describe("Gemba definitions empty state", () => {
  it("shows the shared empty state with manager wording and no table", async () => {
    render(await GembaDefinitionsPage({ searchParams: Promise.resolve({}) }));

    const empty = screen.getByTestId("gemba-definitions-empty");
    expect(empty).toHaveTextContent("No Gemba definitions yet");
    expect(empty).toHaveTextContent(
      "Create a draft and publish it before walks begin.",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the shared empty state with non-manager wording and no table", async () => {
    state.canManage = false;
    render(await GembaDefinitionsPage({ searchParams: Promise.resolve({}) }));

    const empty = screen.getByTestId("gemba-definitions-empty");
    expect(empty).toHaveTextContent(
      "No Gemba definitions are available with your access",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders the table and no empty state when definitions exist", async () => {
    state.definitions = [
      {
        id: "def-1",
        display_name: "Line walk",
        gemba_definition_versions: [
          { status: "draft", version_number: 1, gemba_walks: [{ count: 0 }] },
        ],
        visibility_scope: "site",
        gemba_definition_applicable_units: [{ unit_id: "site-1" }],
      },
    ];
    render(await GembaDefinitionsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.queryByTestId("gemba-definitions-empty")).toBeNull();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Line walk")).toBeInTheDocument();
  });
});

describe("5S standards empty state", () => {
  it("shows the shared empty state with manager wording", async () => {
    render(await FiveSStandardsPage());

    const empty = screen.getByTestId("five-s-standards-empty");
    expect(empty).toHaveTextContent("No 5S standards yet");
    expect(empty).toHaveTextContent(
      "Create a draft and publish it before audits begin.",
    );
  });

  it("shows the shared empty state with non-manager wording", async () => {
    state.canManage = false;
    render(await FiveSStandardsPage());

    expect(screen.getByTestId("five-s-standards-empty")).toHaveTextContent(
      "No 5S standards are available with your access",
    );
  });

  it("lists standards and shows no empty state when standards exist", async () => {
    state.standards = [
      {
        id: "std-1",
        display_name: "Packing area",
        description: null,
        visibility_scope: "site",
        five_s_standard_applicable_units: [{ unit_id: "site-1" }],
      },
    ];
    render(await FiveSStandardsPage());

    expect(screen.queryByTestId("five-s-standards-empty")).toBeNull();
    expect(screen.getByTestId("five-s-standard-link-std-1")).toHaveTextContent(
      "Packing area",
    );
  });
});

it("shows only Global and own Local rows and keeps Global sharing restricted", async () => {
  state.definitions = [
    {
      id: "local-other",
      display_name: "Other site",
      visibility_scope: "site",
      gemba_definition_versions: [],
      gemba_definition_applicable_units: [{ unit_id: "site-2" }],
    },
    {
      id: "global",
      display_name: "Shared walk",
      visibility_scope: "org",
      gemba_definition_versions: [],
      gemba_definition_applicable_units: [],
    },
  ];
  render(await GembaDefinitionsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByText("Other site")).toBeNull();
  expect(screen.getByText("Shared walk")).toBeInTheDocument();
  expect(screen.getByTestId("gemba-definition-link-global")).toHaveTextContent(
    "View",
  );
  expect(screen.getByText("Org")).toBeInTheDocument();
  expect(screen.queryByTestId("standard-global-checkbox")).toBeNull();
});
