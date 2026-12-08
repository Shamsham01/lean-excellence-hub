import "server-only";

import type { EarlyAccessInput } from "@/lib/marketing/early-access";

const TIMEOUT_MS = 8_000;

function senderAddress() {
  const configured =
    process.env.OPERATIONAL_EMAIL_FROM?.trim() ||
    process.env.AUTH_EMAIL_FROM?.trim() ||
    "";
  if (!configured) return "";
  return configured.includes("<")
    ? configured
    : `Lean Excellence Hub <${configured}>`;
}

/** Tell the platform owner a trial was stored. Never throws. */
export async function notifyTrialOwner(input: {
  sourcePage: string;
  value: EarlyAccessInput;
}): Promise<{ delivered: boolean; reason?: string }> {
  const recipient = process.env.TRIAL_NOTIFY_EMAIL?.trim() ?? "";
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const from = senderAddress();
  if (!recipient || !apiKey || !from) {
    console.info("[trial] owner notification skipped: mail is not configured");
    return { delivered: false, reason: "not_configured" };
  }

  const { value } = input;
  const text = [
    "A 30-day trial was requested in Lean Excellence Hub.",
    "",
    `Name: ${value.fullName}`,
    `Email: ${value.workEmail}`,
    `Company: ${value.company}`,
    `Role: ${value.role}`,
    `Sites: ${value.sites}`,
    `Employees: ${value.employees}`,
    `CI areas: ${value.ciAreas.join(", ")}`,
    `Marketing opt-in: ${value.marketingOptIn ? "yes" : "no"}`,
    `Page: ${input.sourcePage}`,
  ].join("\n");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject: `Trial request: ${value.company}`,
        text,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      console.error(
        `[trial] owner notification failed with status ${response.status}`,
      );
      return { delivered: false, reason: "send_failed" };
    }
    return { delivered: true };
  } catch (cause) {
    console.error("[trial] owner notification failed", cause);
    return { delivered: false, reason: "send_failed" };
  }
}
