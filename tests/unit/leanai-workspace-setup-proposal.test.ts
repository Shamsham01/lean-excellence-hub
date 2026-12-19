import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prepareWorkspaceSetupProposal } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type {
  SetupWorkspaceRecordProposal,
  WorkspaceSetupDraft,
} from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const state = vi.hoisted(() => ({
  entitlement: true,
  org: true,
  scoped: true,
  areas: [] as Array<{ id: string; name: string }>,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/organisation/portfolio-site-scope", () => ({
  resolveActiveSiteScope: () => ({ unitIds: ["site", "area"] }),
}));
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: vi.fn(),
}));
vi.mock("@/modules/billing/module-entitlements", () => ({
  organisationHasModuleEntitlement: () => state.entitlement,
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: () => state.org,
  currentMemberHasScopedPermission: () => state.scoped,
}));
vi.mock("@/modules/leanai-context/workspace/setup-areas", () => ({
  loadWorkspaceSetupAreas: () => state.areas,
}));

const site = {
  mode: "site",
  activeSiteId: "site",
  sites: [{ id: "site", name: "Test site" }],
} as ActiveSiteContext;
const records = new Map<string, unknown[]>();
const from = vi.fn((name: string) => {
  const query = {
    select: () => query,
    eq: () => query,
    in: () => query,
    or: () => query,
    neq: () => query,
    order: () => query,
    range: async () => ({ data: records.get(name) ?? [], error: null }),
    limit: async () => ({ data: records.get(name) ?? [], error: null }),
  };
  return query;
});
const supabase = { from } as unknown as SupabaseClient<Database>;

function draft(
  type: SetupWorkspaceRecordProposal["type"],
  setup: Partial<WorkspaceSetupDraft> = {},
): SetupWorkspaceRecordProposal {
  return {
    type,
    unit: null,
    suggestion: null,
    action: null,
    why: "Starter",
    setup: {
      names: null,
      name: null,
      review_target_days: null,
      threshold_percent: null,
      areas: null,
      ...setup,
    },
  };
}
const prepare = (proposal: SetupWorkspaceRecordProposal, context = site) =>
  prepareWorkspaceSetupProposal({
    supabase,
    site: context,
    organisationId: "org",
    organisationName: "Test organisation",
    proposal,
  });

describe("workspace setup proposal preview", () => {
  beforeEach(() => {
    from.mockClear();
    records.clear();
    state.entitlement = true;
    state.org = true;
    state.scoped = true;
    state.areas = [{ id: "area", name: "Packing" }];
  });

  it("rejects All sites, missing entitlement and non-org Suggestion permission before reads", async () => {
    const p = draft("suggestion_categories.create", { names: ["Safety"] });
    await expect(prepare(p, { ...site, mode: "all" })).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/specific site/),
    });
    state.entitlement = false;
    await expect(prepare(p)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/not available/),
    });
    state.entitlement = true;
    state.org = false;
    await expect(prepare(p)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/permission/),
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("skips active and deactivated duplicates and allocates codes from visible rows", async () => {
    records.set("suggestion_categories", [
      { name: "safety", code: "safety", status: "active" },
      { name: "Quality", code: "quality", status: "archived" },
      {
        name: "Former efficiency category",
        code: "efficiency",
        status: "active",
      },
    ]);
    await expect(
      prepare(
        draft("suggestion_categories.create", {
          names: ["Safety", "Quality", "Efficiency"],
        }),
      ),
    ).resolves.toMatchObject({
      ok: true,
      plan: { entries: [{ name: "Efficiency", code: "efficiency-2" }] },
      notice: expect.stringMatching(/deactivated/),
    });
  });

  it("refuses an applicable programme and existing programme names", async () => {
    const p = draft("suggestion_programme.publish", {
      name: "Ideas",
      review_target_days: 14,
    });
    records.set("suggestion_programme_versions", [{ id: "published" }]);
    await expect(prepare(p)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/already applies/),
    });
    records.clear();
    records.set("suggestion_programmes", [
      { id: "draft", code: "ideas", name: "ideas" },
    ]);
    await expect(prepare(p)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/name already exists/),
    });
  });

  it("allows site-scoped 5S configuration and canonical default threshold", async () => {
    state.org = false;
    await expect(
      prepare(draft("five_s_quick_start.publish")),
    ).resolves.toMatchObject({
      ok: true,
      plan: { unitIds: ["area"], threshold: 80 },
    });
    state.scoped = false;
    await expect(
      prepare(draft("five_s_quick_start.publish")),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/permission/),
    });
  });

  it("refuses nonexistent, ambiguous, empty or already-configured areas", async () => {
    const selected = draft("gemba_quick_start.publish", { areas: ["Packing"] });
    await expect(
      prepare(draft("gemba_quick_start.publish", { areas: ["Other"] })),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/not an active area/),
    });
    state.areas.push({ id: "other", name: "packing" });
    await expect(prepare(selected)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/ambiguous/),
    });
    state.areas = [];
    await expect(prepare(selected)).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/Add active areas/),
    });
    state.areas = [{ id: "area", name: "Packing" }];
    records.set("gemba_definitions", [{ id: "draft" }]);
    await expect(prepare(selected)).resolves.toMatchObject({
      ok: false,
      href: "/platform/gemba/definitions",
    });
  });

  it("preserves the approved category codes across a partial retry", async () => {
    const proposal = draft("suggestion_categories.create", {
      names: ["Safety", "Quality"],
    });
    const preview = await prepare(proposal);
    if (!preview.ok) throw new Error(preview.message);
    records.set("suggestion_categories", [
      { name: "Safety", code: "safety", status: "active" },
    ]);
    await expect(
      prepareWorkspaceSetupProposal({
        supabase,
        site,
        organisationId: "org",
        proposal,
        approvedPlan: preview.plan,
      }),
    ).resolves.toMatchObject({
      ok: true,
      plan: { entries: [{ name: "Quality", code: "quality" }] },
    });
    records.set("suggestion_categories", [
      { name: "Safety", code: "unexpected", status: "active" },
    ]);
    await expect(
      prepareWorkspaceSetupProposal({
        supabase,
        site,
        organisationId: "org",
        proposal,
        approvedPlan: preview.plan,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed/),
    });
  });

  it("requires fresh approval when the signed all-areas plan changes", async () => {
    const proposal = draft("five_s_quick_start.publish");
    const preview = await prepare(proposal);
    if (!preview.ok) throw new Error(preview.message);
    state.areas.push({ id: "another", name: "Assembly" });
    await expect(
      prepareWorkspaceSetupProposal({
        supabase,
        site,
        organisationId: "org",
        proposal,
        approvedPlan: preview.plan,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed/),
    });
  });
});
