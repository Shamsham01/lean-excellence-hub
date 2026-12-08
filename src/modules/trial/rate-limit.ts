import "server-only";

import { createSecretClient } from "@/platform/supabase/secret";

/** Durable per-IP limit. A missing address is not given a shared bucket. */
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
  if (error) return { ok: false };
  return { ok: true };
}
