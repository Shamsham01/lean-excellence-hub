import { earlyAccessMessages } from "@/lib/marketing/early-access";

export type TrialSubmitFailure = {
  ok: false;
  status: 409 | 422 | 429 | 503;
  message: string;
};

export function trialSubmitFailure(error: {
  code?: string;
  message?: string;
}): TrialSubmitFailure {
  const message = error.message ?? "";
  if (error.code === "P0001" || message.includes("rate limit")) {
    return {
      ok: false,
      status: 429,
      message: earlyAccessMessages.rateLimited,
    };
  }
  if (error.code === "23505" || message.includes("already registered")) {
    return {
      ok: false,
      status: 409,
      message: message.includes("email domain")
        ? "A trial is already registered for this company email domain."
        : "A trial is already registered for this email. Create your account with that email to continue.",
    };
  }
  if (error.code === "22023") {
    return { ok: false, status: 422, message: earlyAccessMessages.failed };
  }
  return {
    ok: false,
    status: 503,
    message: earlyAccessMessages.notConfigured,
  };
}
