import "server-only";

import { createSecretClient } from "@/platform/supabase/secret";

/** Durable per-IP limit. A missing address skips the limiter instead of sharing a bucket. */
export async function consumeTrialRequestRateLimit(
  clientIp: string,
): Promise<{ ok: true } | { ok: false }> {
  const address = clientIp.trim();
  if (!address || address.toLowerCase() === "unknown") return { ok: true };

  const client = createSecretClient();
  const { error } = await client.rpc(
    "consume_trial_request_rate_limit" as never,
    { client_ip: address } as never,
  );
  if (!error) return { ok: true };
  // Only the limiter's own refusal is a 429. Any other failure must not
  // lock the form behind a shared or invented bucket.
  if (error.code === "P0001") return { ok: false };
  console.error(
    `[trial] request rate limit was not applied (${error.code ?? "unknown"})`,
  );
  return { ok: true };
}
