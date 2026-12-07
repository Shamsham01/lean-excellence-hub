import { beforeEach, describe, expect, it, vi } from "vitest";

const currentMemberCanDelegateRoles = vi.fn();
const rpc = vi.fn();
const maybeSingle = vi.fn();
const from = vi.fn(() => ({
  select: () => ({
    maybeSingle,
  }),
}));

vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberCanDelegateRoles: (...args: unknown[]) =>
    currentMemberCanDelegateRoles(...args),
  currentMemberHasPermission: vi.fn(),
  currentMemberHasScopedPermission: vi.fn(),
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ rpc, from })),
}));

vi.mock("@/modules/workforce-provision/client", () => ({
  invokeWorkforceProvision: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { grantMemberAccess } from "@/app/(platform)/platform/people/[membershipId]/admin/actions";
import { grantAccessErrorCode } from "@/modules/people/grant-access-error";

const CUSTOMER_MESSAGE =
  "Unable to grant application access. Check the role and scope are within your authority.";

const grantInput = {
  membershipId: "member-1",
  roleVersionId: "role-version-1",
  scopeType: "unit_subtree",
  scopeUnitId: "site-1",
};

describe("grantMemberAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentMemberCanDelegateRoles.mockResolvedValue(true);
    maybeSingle.mockResolvedValue({ data: { id: "org-1" }, error: null });
  });

  it("does not call the grant RPC when the caller cannot delegate", async () => {
    currentMemberCanDelegateRoles.mockResolvedValue(false);

    await expect(grantMemberAccess(grantInput)).resolves.toEqual({
      error: "You do not have permission to delegate application access.",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps the customer message and returns a safe code when authority is exceeded", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({
      data: null,
      error: {
        message: "delegated authority exceeds caller authority",
        code: "42501",
      },
    });

    await expect(grantMemberAccess(grantInput)).resolves.toEqual({
      error: CUSTOMER_MESSAGE,
      code: "grant_authority_exceeded",
    });

    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain("grant_authority_exceeded");
    expect(logged).toContain("42501");
    expect(logged).not.toContain(
      "delegated authority exceeds caller authority",
    );
    errorSpy.mockRestore();
  });

  it("returns grant_failed for an unrecognised database error without exposing it", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({
      data: null,
      error: {
        message: "permission denied for table access_grants",
        code: "42501",
      },
    });

    await expect(grantMemberAccess(grantInput)).resolves.toEqual({
      error: CUSTOMER_MESSAGE,
      code: "grant_failed",
    });

    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain("grant_failed");
    expect(logged).not.toContain("permission denied for table");
    errorSpy.mockRestore();
  });
});

describe("grantAccessErrorCode", () => {
  it.each([
    ["role delegation is not authorised", "grant_not_authorised"],
    [
      "grant scope is outside authorised site boundary",
      "grant_scope_outside_site",
    ],
    ["unit subtree grant requires scope unit", "grant_scope_unit_required"],
    [
      "role scope is not permitted for this role",
      "grant_role_scope_not_permitted",
    ],
    ["role version cannot be delegated", "grant_role_not_delegable"],
    ["grantee membership is not active", "grant_grantee_inactive"],
    [
      "delegated authority exceeds caller authority",
      "grant_authority_exceeded",
    ],
  ] as const)("maps %s to %s", (message, code) => {
    expect(grantAccessErrorCode({ message, code: "42501" })).toBe(code);
  });

  it("maps a duplicate active grant to grant_already_active", () => {
    expect(
      grantAccessErrorCode({
        message: "duplicate key value violates unique constraint",
        code: "23505",
        details: "Key conflicts with access_grants_active_identity_key",
      }),
    ).toBe("grant_already_active");
  });
});
