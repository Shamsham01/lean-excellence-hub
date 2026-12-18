import "server-only";

import { cache } from "react";

import {
  INACTIVE_TRIAL,
  organisationTrialSchema,
  type OrganisationTrial,
} from "@/modules/trial/schema";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export const loadCurrentOrganisationTrial = cache(
  async (): Promise<OrganisationTrial> => {
    try {
      const supabase = await createServerSupabaseClient();
      const { data, error } = await supabase.rpc(
        "get_current_organisation_trial" as never,
      );
      if (error || data == null) return INACTIVE_TRIAL;
      const parsed = organisationTrialSchema.safeParse(data);
      return parsed.success ? parsed.data : INACTIVE_TRIAL;
    } catch {
      return INACTIVE_TRIAL;
    }
  },
);

export const loadFounderTrialPending = cache(async (): Promise<boolean> => {
  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc(
      "current_founder_trial_pending" as never,
    );
    return error ? false : data === true;
  } catch {
    return false;
  }
});
