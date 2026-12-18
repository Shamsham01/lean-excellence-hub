/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const redirect = vi.fn((path: string) => {
  throw new Error(`REDIRECT:${path}`);
});
const getClaims = vi.fn();
const updateUser = vi.fn();
const listFactors = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();
const challenge = vi.fn();
const verify = vi.fn();
const finaliseIdentityEnrolment = vi.fn();
const recordAuthenticationSecurityEvent = vi.fn();
const routeAfterAuthentication = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: (path: string) => redirect(path),
}));

vi.mock("@/modules/identity/session", () => ({
  routeAfterAuthentication: (...args: unknown[]) =>
    routeAfterAuthentication(...args),
}));

vi.mock("@/platform/supabase/secret", () => ({
  finaliseIdentityEnrolment: (...args: unknown[]) =>
    finaliseIdentityEnrolment(...args),
  recordAuthenticationSecurityEvent: (...args: unknown[]) =>
    recordAuthenticationSecurityEvent(...args),
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({
    auth: {
      getClaims: (...args: unknown[]) => getClaims(...args),
      updateUser: (...args: unknown[]) => updateUser(...args),
      mfa: {
        listFactors: (...args: unknown[]) => listFactors(...args),
        getAuthenticatorAssuranceLevel: (...args: unknown[]) =>
          getAuthenticatorAssuranceLevel(...args),
        challenge: (...args: unknown[]) => challenge(...args),
        verify: (...args: unknown[]) => verify(...args),
      },
    },
  }),
}));

import {
  confirmPasswordUpdateMfa,
  updatePassword,
} from "@/app/(auth)/update-password/actions";

function passwordForm(password: string) {
  const formData = new FormData();
  formData.set("password", password);
  return formData;
}

describe("update password action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
    updateUser.mockResolvedValue({ error: null });
    listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    challenge.mockResolvedValue({ data: { id: "challenge-1" }, error: null });
    verify.mockResolvedValue({ error: null });
    finaliseIdentityEnrolment.mockResolvedValue({ error: null, data: true });
    routeAfterAuthentication.mockImplementation(() => {
      throw new Error("REDIRECT:/platform");
    });
  });

  it("rejects unauthenticated password updates", async () => {
    getClaims.mockResolvedValue({ data: { claims: null } });

    await expect(
      updatePassword(passwordForm("Strong-Password-2026!")),
    ).rejects.toThrow("REDIRECT:/update-password?error=session");
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("rejects weak passwords without calling Auth", async () => {
    await expect(updatePassword(passwordForm("short"))).rejects.toThrow(
      "REDIRECT:/update-password?error=weak",
    );
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("records a failed security event when Auth rejects the update", async () => {
    updateUser.mockResolvedValue({ error: { message: "same password" } });

    await expect(
      updatePassword(passwordForm("Strong-Password-2026!")),
    ).rejects.toThrow("REDIRECT:/update-password?error=failed");
    expect(recordAuthenticationSecurityEvent).toHaveBeenCalledWith(
      "authentication.password_changed",
      "failed",
    );
  });

  it("requires an authenticator challenge before changing an AAL1 MFA password", async () => {
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }] },
      error: null,
    });

    await expect(
      updatePassword(passwordForm("Strong-Password-2026!")),
    ).rejects.toThrow("REDIRECT:/update-password?error=mfa");
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("updates the password once the authenticator session is AAL2", async () => {
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }] },
      error: null,
    });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
      error: null,
    });

    await expect(
      updatePassword(passwordForm("Strong-Password-2026!")),
    ).rejects.toThrow("REDIRECT:/platform");
    expect(updateUser).toHaveBeenCalledWith({
      password: "Strong-Password-2026!",
    });
  });

  it("keeps the AAL requirement when Auth still returns insufficient_aal", async () => {
    updateUser.mockResolvedValue({
      error: {
        code: "insufficient_aal",
        message:
          "AAL2 session is required to update email or password when MFA is enabled",
      },
    });

    await expect(
      updatePassword(passwordForm("Strong-Password-2026!")),
    ).rejects.toThrow("REDIRECT:/update-password?error=mfa");
  });
});

describe("password update authenticator challenge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }] },
      error: null,
    });
    challenge.mockResolvedValue({ data: { id: "challenge-1" }, error: null });
    verify.mockResolvedValue({ error: null });
  });

  function codeForm(code: string) {
    const formData = new FormData();
    formData.set("code", code);
    return formData;
  }

  it("shows a clear error when the authenticator code is wrong", async () => {
    verify.mockResolvedValue({ error: { message: "Invalid TOTP code" } });

    await expect(confirmPasswordUpdateMfa(codeForm("000000"))).rejects.toThrow(
      "REDIRECT:/update-password?error=mfa-code",
    );
    expect(challenge).toHaveBeenCalledWith({ factorId: "factor-1" });
    expect(verify).toHaveBeenCalledWith({
      challengeId: "challenge-1",
      code: "000000",
      factorId: "factor-1",
    });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("returns to the password form after the code is verified", async () => {
    await expect(confirmPasswordUpdateMfa(codeForm("123456"))).rejects.toThrow(
      "REDIRECT:/update-password",
    );
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ code: "123456" }),
    );
  });

  it("does not challenge when the code is not six digits", async () => {
    await expect(confirmPasswordUpdateMfa(codeForm("12345"))).rejects.toThrow(
      "REDIRECT:/update-password?error=mfa-code",
    );
    expect(challenge).not.toHaveBeenCalled();
  });
});
