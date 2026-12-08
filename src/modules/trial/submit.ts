import "server-only";

import {
  CONSENT_LABEL,
  CONSENT_VERSION,
  MARKETING_LABEL,
  PRIVACY_VERSION,
  TERMS_VERSION,
  type EarlyAccessInput,
} from "@/lib/marketing/early-access";
import {
  trialSubmitFailure,
  type TrialSubmitFailure,
} from "@/modules/trial/submit-result";
import { createSecretClient } from "@/platform/supabase/secret";

export type { TrialSubmitFailure };
export { trialSubmitFailure };

export type TrialSubmitResult = { ok: true; id: string } | TrialSubmitFailure;

export async function submitTrialRequest(input: {
  clientIp: string;
  sourcePage: string;
  value: EarlyAccessInput;
}): Promise<TrialSubmitResult> {
  try {
    const client = createSecretClient();
    const { data, error } = await client.rpc(
      "submit_trial_request" as never,
      {
        ci_areas: input.value.ciAreas,
        client_ip: input.clientIp,
        company: input.value.company,
        consent: true,
        consent_label: CONSENT_LABEL,
        consent_version: CONSENT_VERSION,
        employee_range: input.value.employees,
        full_name: input.value.fullName,
        marketing_label: input.value.marketingOptIn ? MARKETING_LABEL : null,
        marketing_opt_in: input.value.marketingOptIn,
        privacy_version: PRIVACY_VERSION,
        role_title: input.value.role,
        site_count: input.value.sites,
        source_page: input.sourcePage,
        terms_version: TERMS_VERSION,
        work_email: input.value.workEmail,
      } as never,
    );
    if (error) return trialSubmitFailure(error);
    const id = typeof data === "string" ? data : null;
    if (!id) {
      return trialSubmitFailure({ message: "trial request was not stored" });
    }
    return { ok: true, id };
  } catch (cause) {
    console.error("[trial] request could not be stored", cause);
    return trialSubmitFailure({ message: "trial request was not stored" });
  }
}
