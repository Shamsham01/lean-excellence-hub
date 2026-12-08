import "server-only";

import { createSecretClient } from "@/platform/supabase/secret";

export type TrialRateLimitResult =
  | { ok: true }
  | { ok: false; status: 429 | 503 };

function blank(value: string | null | undefined) {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Durable trial limiter. A missing or unknown address skips only the IP
 * bucket. Email and domain buckets still apply when a work email is present.
 * Limiter failures other than the limiter's own refusal (P0001) fail closed.
 */
export async function consumeTrialRequestRateLimit(input: {
  clientIp: string | null;
  workEmail: string | null;
}): Promise<TrialRateLimitResult> {
  const address = blank(input.clientIp);
  const clientIp =
    address && address.toLowerCase() !== "unknown" ? address : null;
  const workEmail = blank(input.workEmail);
  if (!clientIp && !workEmail) return { ok: true };

  try {
    const client = createSecretClient();
    const { error } = await client.rpc(
      "consume_trial_request_rate_limit" as never,
      {
        client_ip: clientIp ?? "",
        work_email: workEmail ?? "",
      } as never,
    );
    if (!error) return { ok: true };
    if (error.code === "P0001") return { ok: false, status: 429 };
    console.error(
      `[trial] request rate limit failed closed (${error.code ?? "unknown"})`,
    );
    return { ok: false, status: 503 };
  } catch (cause) {
    const code = cause instanceof Error ? cause.name : "unknown";
    console.error(`[trial] request rate limit failed closed (${code})`);
    return { ok: false, status: 503 };
  }
}
