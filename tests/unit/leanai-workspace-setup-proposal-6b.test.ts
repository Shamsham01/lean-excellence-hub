import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prepareWorkspaceSetupProposal } from "@/app/(platform)/platform/leanai/assistant/setup-proposal";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type {
  WorkspaceSetupDraft,
  WorkspaceSetupProposal,
} from "@/platform/ai/workspace-interactive";
import type { Database } from "@/platform/supabase/database.types";

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  offers: vi.fn(),
  entitled: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: mocks.permission,
  loadDelegatableAccessOffers: mocks.offers,
}));
vi.mock("@/modules/billing/load-current-entitlements", () => ({
  loadCurrentOrganisationEntitlements: vi.fn(),
}));
vi.mock("@/modules/billing/module-entitlements", () => ({
  organisationHasModuleEntitlement: mocks.entitled,
}));

const site = {
  mode: "site",
  activeSiteId: "site",
  sites: [{ id: "site", name: "West Works" }],
} as ActiveSiteContext;
const from = vi.fn();
const rows = new Map<string, unknown[]>();
const supabase = { from } as unknown as SupabaseClient<Database>;
const context = { supabase, site, organisationId: "org" };
const area = { scope_type: "unit_subtree", scope_unit_id: "site" };
function role(name: string, canonical: string, scope = area) {
  return {
    role_display_name: name,
    role_canonical_name: canonical,
    role_version_id: canonical,
    scope_options: [scope],
  };
}
function proposal(
  type: WorkspaceSetupProposal["type"],
  setup: Partial<WorkspaceSetupDraft> = {},
): WorkspaceSetupProposal {
  return {
    type,
    setup: {
      names: null,
      name: null,
      review_target_days: null,
      threshold_percent: null,
      areas: null,
      email: null,
      display_name: null,
      access: null,
      pack: null,
      ...setup,
    },
    suggestion: null,
    action: null,
    unit: null,
    why: "Test setup",
  };
}

describe("Step 6B setup preflight", () => {
  beforeEach(() => {
    rows.clear();
    mocks.permission.mockReset().mockResolvedValue(true);
    mocks.entitled.mockReset().mockReturnValue(true);
    mocks.offers.mockReset().mockResolvedValue({
      offers: [
        role("Workplace Viewer", "workplace-viewer"),
        role("Suggestions Contributor", "suggestions-contributor"),
        role("Owner", "owner", {
          scope_type: "organisation",
          scope_unit_id: "site",
        }),
      ],
    });
    from.mockReset().mockImplementation((table: string) => {
      const result = () => ({ data: rows.get(table) ?? [], error: null });
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        neq: () => q,
        order: () => q,
        limit: async () => result(),
        range: async () => result(),
      };
      return q;
    });
  });
  it("resolves exact-site Operator grants and stops on a pending duplicate", async () => {
    const input = {
      ...context,
      proposal: proposal("people_invitation.send", {
        email: "colleague@example.test",
        access: "operator",
      }),
    };
    await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject({
      ok: true,
      plan: {
        grants: [
          {
            roleVersionId: "workplace-viewer",
            scopeType: "unit_subtree",
            scopeUnitId: "site",
          },
          {
            roleVersionId: "suggestions-contributor",
            scopeType: "unit_subtree",
            scopeUnitId: "site",
          },
        ],
      },
      preview: {
        changes: expect.arrayContaining([
          { label: "Scope", value: "West Works" },
        ]),
      },
    });
    rows.set("organisation_invitations", [{ id: "existing" }]);
    await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject({
      ok: false,
      href: "/platform/settings/people",
    });
  });
  it("rejects unknown, ambiguous and organisation-only invitation access", async () => {
    mocks.offers.mockResolvedValueOnce({
      offers: [role("Lead", "lead"), role("LEAD", "other")],
    });
    await expect(
      prepareWorkspaceSetupProposal({
        ...context,
        proposal: proposal("people_invitation.send", {
          email: "c@example.test",
          access: "Lead",
        }),
      }),
    ).resolves.toMatchObject({ ok: false });
    for (const access of ["Owner", "Unknown"]) {
      await expect(
        prepareWorkspaceSetupProposal({
          ...context,
          proposal: proposal("people_invitation.send", {
            email: "c@example.test",
            access,
          }),
        }),
      ).resolves.toMatchObject({ ok: false });
    }
    expect(from).not.toHaveBeenCalled();
  });
  it("checks entitlement and permissions, and declines All sites and published Maturity", async () => {
    const input = {
      ...context,
      proposal: proposal("maturity_quick_start.publish"),
    };
    await expect(
      prepareWorkspaceSetupProposal({
        ...input,
        site: { ...site, mode: "all" },
      }),
    ).resolves.toMatchObject({ ok: false });
    mocks.entitled.mockReturnValueOnce(false);
    await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject({
      ok: false,
    });
    mocks.permission.mockResolvedValueOnce(false);
    await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject({
      ok: false,
    });
    expect(from).not.toHaveBeenCalled();
    rows.set("maturity_model_versions", [{ id: "published" }]);
    await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject({
      ok: false,
      href: "/platform/maturity/models",
    });
  });
  it.each([
    [
      "skills_quick_start.draft",
      "leh-general-manufacturing-skills",
      "skill_setup_bundles",
    ],
    [
      "training_quick_start.publish",
      "leh-manufacturing-training-starter",
      "training_setup_bundles",
    ],
  ] as const)(
    "defaults %s, keeps the signed idempotency key, and rejects an existing starter",
    async (type, packKey, table) => {
      const input = { ...context, proposal: proposal(type) };
      const first = await prepareWorkspaceSetupProposal(input);
      expect(first).toMatchObject({
        ok: true,
        plan: { packKey, idempotencyKey: expect.any(String) },
        definition:
          type === "skills_quick_start.draft"
            ? { requirements: [] }
            : { curriculum: { requirements: [] } },
      });
      if (!first.ok) throw Error(first.message);
      expect(first.preview.changes).toContainEqual({
        label: "Result",
        value:
          type === "skills_quick_start.draft"
            ? "Saved as a draft; not published"
            : "Created and published",
      });
      await expect(
        prepareWorkspaceSetupProposal({ ...input, approvedPlan: first.plan }),
      ).resolves.toMatchObject({
        ok: true,
        plan: first.plan,
        definition: first.definition,
      });
      rows.set(table, [{ id: "draft" }]);
      await expect(prepareWorkspaceSetupProposal(input)).resolves.toMatchObject(
        { ok: false, message: expect.stringContaining("draft") },
      );
    },
  );
});
