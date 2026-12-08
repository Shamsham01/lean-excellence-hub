import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();
const listFactors = vi.fn();
const getAuthenticatorAssuranceLevel = vi.fn();

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/app/(auth)/update-password/actions", () => ({
  confirmPasswordUpdateMfa: vi.fn(),
  updatePassword: vi.fn(),
}));

vi.mock("@/platform/supabase/server", () => ({
  createServerSupabaseClient: async () => ({
    auth: {
      getClaims: (...args: unknown[]) => getClaims(...args),
      mfa: {
        listFactors: (...args: unknown[]) => listFactors(...args),
        getAuthenticatorAssuranceLevel: (...args: unknown[]) =>
          getAuthenticatorAssuranceLevel(...args),
      },
    },
  }),
}));

import UpdatePasswordPage from "@/app/(auth)/update-password/page";
import { AUTH_COPY } from "@/modules/identity/auth-copy";

async function renderUpdatePassword(searchParams: { error?: string } = {}) {
  const view = await UpdatePasswordPage({
    searchParams: Promise.resolve(searchParams),
  });
  render(view);
}

describe("update password page session guard", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    getClaims.mockReset();
    listFactors.mockReset();
    getAuthenticatorAssuranceLevel.mockReset();
    listFactors.mockResolvedValue({ data: { totp: [] }, error: null });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
  });

  it("hides the password form when there is no authenticated session", async () => {
    getClaims.mockResolvedValue({ data: { claims: null } });

    await renderUpdatePassword();

    expect(screen.getByTestId("update-password-session")).toHaveTextContent(
      AUTH_COPY.updatePasswordSession,
    );
    expect(
      screen.queryByRole("button", { name: "Update password" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Request another recovery email" }),
    ).toHaveAttribute("href", "/recover");
  });

  it("shows the form for an authenticated recovery or password-change session", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });

    await renderUpdatePassword({ error: "weak" });

    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("update-password-error")).toHaveTextContent(
      AUTH_COPY.updatePasswordWeak,
    );
    expect(
      screen.queryByLabelText(/Authenticator code/),
    ).not.toBeInTheDocument();
  });

  it("shows the authenticator requirement when the password change is refused", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });

    await renderUpdatePassword({ error: "mfa" });

    expect(screen.getByTestId("update-password-error")).toHaveTextContent(
      AUTH_COPY.updatePasswordMfaRequired,
    );
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeInTheDocument();
  });

  it("asks for an authenticator code when a verified factor is still AAL1", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }] },
      error: null,
    });

    await renderUpdatePassword({ error: "mfa-code" });

    expect(screen.getByLabelText(/Authenticator code/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirm code" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Update password" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("update-password-mfa-error")).toHaveTextContent(
      AUTH_COPY.updatePasswordMfaRejected,
    );
  });

  it("shows the password form when the authenticator session is already AAL2", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
    listFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-1", status: "verified" }] },
      error: null,
    });
    getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
      error: null,
    });

    await renderUpdatePassword();

    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/Authenticator code/),
    ).not.toBeInTheDocument();
  });
});
