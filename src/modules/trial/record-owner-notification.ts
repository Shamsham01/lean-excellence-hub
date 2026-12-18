import "server-only";

import type { TrialOwnerNotifyOutcome } from "@/modules/trial/notify-owner";
import { createSecretClient } from "@/platform/supabase/secret";

/** Store sent / not_configured / failed. The row has no body and no secret. */
export async function recordTrialOwnerNotification(input: {
  outcome: TrialOwnerNotifyOutcome;
  trialId: string;
}) {
  try {
    const client = createSecretClient();
    const { error } = await client.rpc(
      "record_trial_owner_notification" as never,
      {
        target_http_status: input.outcome.httpStatus,
        target_status: input.outcome.status,
        target_trial_id: input.trialId,
      } as never,
    );
    if (error) {
      console.error(
        `[trial] owner notification outcome was not stored (${error.code ?? "unknown"})`,
      );
    }
  } catch {
    console.error("[trial] owner notification outcome was not stored");
  }
}
