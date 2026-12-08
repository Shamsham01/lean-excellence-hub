"use server";

import { redirect } from "next/navigation";

import { passwordUpdateSchema } from "@/modules/identity/auth-input";
import {
  passwordUpdateNeedsAuthenticator,
  verifiedTotpFactorId,
} from "@/modules/identity/password-update-mfa";
import { routeAfterAuthentication } from "@/modules/identity/session";
import {
  finaliseIdentityEnrolment,
  recordAuthenticationSecurityEvent,
} from "@/platform/supabase/secret";
import { createServerSupabaseClient } from "@/platform/supabase/server";

function passwordChangeRejected(error: {
  code?: string | undefined;
  message?: string | undefined;
}) {
  return (
    error.code === "insufficient_aal" ||
    /aal2 session is required/i.test(error.message ?? "")
  );
}

export async function confirmPasswordUpdateMfa(formData: FormData) {
  const code = String(formData.get("code") ?? "").trim();
  if (!/^\d{6}$/.test(code)) {
    redirect("/update-password?error=mfa-code");
  }

  const supabase = await createServerSupabaseClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  if (!claimsData?.claims?.sub) {
    redirect("/update-password?error=session");
  }

  const factors = await supabase.auth.mfa.listFactors();
  const factorId = verifiedTotpFactorId(factors.data?.totp);
  if (!factorId) {
    redirect("/update-password?error=mfa");
  }

  const challenge = await supabase.auth.mfa.challenge({ factorId });
  if (challenge.error || !challenge.data?.id) {
    redirect("/update-password?error=mfa-challenge");
  }

  const verified = await supabase.auth.mfa.verify({
    challengeId: challenge.data.id,
    code,
    factorId,
  });
  if (verified.error) {
    redirect("/update-password?error=mfa-code");
  }

  redirect("/update-password");
}

export async function updatePassword(formData: FormData) {
  const parsed = passwordUpdateSchema.safeParse({
    password: formData.get("password"),
  });
  if (!parsed.success) {
    redirect("/update-password?error=weak");
  }

  const supabase = await createServerSupabaseClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (!userId) {
    // Supabase does not expose a reliable "this session came from recovery"
    // claim after verifyOtp. Require a live authenticated session, which
    // covers recovery and workforce password_change_required. Do not accept
    // an unauthenticated update, and do not trust a browser-set flag.
    redirect("/update-password?error=session");
  }

  const [assurance, factors] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    supabase.auth.mfa.listFactors(),
  ]);
  if (
    passwordUpdateNeedsAuthenticator({
      currentLevel: assurance.data?.currentLevel,
      verifiedTotpFactorId: verifiedTotpFactorId(factors.data?.totp),
    })
  ) {
    redirect("/update-password?error=mfa");
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  });
  if (error) {
    await recordAuthenticationSecurityEvent(
      "authentication.password_changed",
      "failed",
    );
    redirect(
      passwordChangeRejected(error)
        ? "/update-password?error=mfa"
        : "/update-password?error=failed",
    );
  }

  const finalised = await finaliseIdentityEnrolment(userId);
  if (finalised.error || finalised.data !== true) {
    await recordAuthenticationSecurityEvent(
      "authentication.password_changed",
      "failed",
    );
    redirect("/update-password?error=failed");
  }

  await routeAfterAuthentication();
}
