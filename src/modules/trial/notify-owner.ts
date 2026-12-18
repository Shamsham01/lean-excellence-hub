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

export type TrialOwnerNotifyStatus = "sent" | "not_configured" | "failed";

/** Delivery outcome only. Never includes the message body or a secret. */
export type TrialOwnerNotifyOutcome = {
  httpStatus: number | null;
  status: TrialOwnerNotifyStatus;
};

/** Tell the platform owner a trial was stored. Never throws. */
export async function notifyTrialOwner(input: {
  sourcePage: string;
  value: EarlyAccessInput;
}): Promise<TrialOwnerNotifyOutcome> {
  const recipient = process.env.TRIAL_NOTIFY_EMAIL?.trim() ?? "";
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const from = senderAddress();
  if (!recipient || !apiKey || !from) {
    console.info("[trial] owner notification skipped: mail is not configured");
    return { httpStatus: null, status: "not_configured" };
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
      return { httpStatus: response.status, status: "failed" };
    }
    return { httpStatus: null, status: "sent" };
  } catch {
    console.error("[trial] owner notification failed");
    return { httpStatus: null, status: "failed" };
  }
}
