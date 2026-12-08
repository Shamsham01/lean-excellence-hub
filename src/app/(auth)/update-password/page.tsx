import Link from "next/link";

import { AuthBackLink } from "@/components/auth/auth-back-link";
import { AuthFieldLabel } from "@/components/auth/auth-field-label";
import { AuthPageFrame } from "@/components/auth/auth-page-frame";
import { AuthPageHeader } from "@/components/auth/auth-page-header";
import { AuthPasswordInput } from "@/components/auth/auth-password-input";
import { AuthStatus } from "@/components/auth/auth-status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AUTH_COPY } from "@/modules/identity/auth-copy";
import {
  passwordUpdateNeedsAuthenticator,
  verifiedTotpFactorId,
} from "@/modules/identity/password-update-mfa";
import { createServerSupabaseClient } from "@/platform/supabase/server";

import { confirmPasswordUpdateMfa, updatePassword } from "./actions";

function updatePasswordErrorCopy(error: string | undefined) {
  if (error === "weak") {
    return AUTH_COPY.updatePasswordWeak;
  }
  if (error === "failed") {
    return AUTH_COPY.updatePasswordFailed;
  }
  if (error === "mfa") {
    return AUTH_COPY.updatePasswordMfaRequired;
  }
  return null;
}

function updatePasswordMfaErrorCopy(error: string | undefined) {
  if (error === "mfa-code") {
    return AUTH_COPY.updatePasswordMfaRejected;
  }
  if (error === "mfa-challenge") {
    return AUTH_COPY.updatePasswordMfaChallenge;
  }
  if (error === "mfa") {
    return AUTH_COPY.updatePasswordMfaRequired;
  }
  return null;
}

export default async function UpdatePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const supabase = await createServerSupabaseClient();
  const { data: claimsData, error: claimsError } =
    await supabase.auth.getClaims();
  const hasSession = Boolean(!claimsError && claimsData?.claims?.sub);
  const formError = hasSession ? updatePasswordErrorCopy(error) : null;

  if (!hasSession) {
    return (
      <AuthPageFrame>
        <AuthBackLink href="/login">Back to sign in</AuthBackLink>
        <AuthPageHeader
          title="Set a new password"
          description="A signed-in recovery or password-change session is required."
        />
        <AuthStatus testId="update-password-session" tone="danger">
          {AUTH_COPY.updatePasswordSession}
        </AuthStatus>
        <footer className="mt-6 flex flex-col gap-2 text-center text-sm">
          <Link href="/recover" className="text-primary hover:underline">
            Request another recovery email
          </Link>
          <Link href="/login" className="text-primary hover:underline">
            Back to sign in
          </Link>
        </footer>
      </AuthPageFrame>
    );
  }

  const [assurance, factors] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    supabase.auth.mfa.listFactors(),
  ]);
  const factorId = verifiedTotpFactorId(factors.data?.totp);
  const needsAuthenticator = passwordUpdateNeedsAuthenticator({
    currentLevel: assurance.data?.currentLevel,
    verifiedTotpFactorId: factorId,
  });

  if (needsAuthenticator && factorId) {
    const mfaError = updatePasswordMfaErrorCopy(error);
    return (
      <AuthPageFrame>
        <AuthBackLink href="/login">Back to sign in</AuthBackLink>
        <AuthPageHeader
          title="Confirm your authenticator"
          description="This account uses an authenticator app. Enter the current 6-digit code, then choose a new password."
        />
        {mfaError ? (
          <AuthStatus testId="update-password-mfa-error" tone="danger">
            {mfaError}
          </AuthStatus>
        ) : null}
        <form
          action={confirmPasswordUpdateMfa}
          className="mt-6 flex flex-col gap-4"
        >
          <div className="flex flex-col gap-2">
            <AuthFieldLabel htmlFor="mfa-code" required>
              Authenticator code
            </AuthFieldLabel>
            <Input
              id="mfa-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              pattern="[0-9]{6}"
              minLength={6}
              maxLength={6}
              required
            />
          </div>
          <Button type="submit" className="w-full">
            Confirm code
          </Button>
        </form>
      </AuthPageFrame>
    );
  }

  return (
    <AuthPageFrame>
      <AuthBackLink href="/login">Back to sign in</AuthBackLink>
      <AuthPageHeader
        title="Set a new password"
        description="Choose a strong password for your account."
      />
      {formError ? (
        <AuthStatus testId="update-password-error" tone="danger">
          {formError}
        </AuthStatus>
      ) : null}
      <form action={updatePassword} className="mt-6 flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <AuthFieldLabel htmlFor="password" required>
            New password
          </AuthFieldLabel>
          <AuthPasswordInput
            id="password"
            name="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
        </div>
        <Button type="submit" className="w-full">
          Update password
        </Button>
      </form>
    </AuthPageFrame>
  );
}
