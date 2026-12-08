import "server-only";

import { z } from "zod";

import { createSecretClient } from "@/platform/supabase/secret";

const trialRowSchema = z.object({
  ciAreas: z.array(z.string()),
  company: z.string(),
  createdAt: z.string(),
  daysLeft: z.number().int().nullable(),
  employeeRange: z.string(),
  expiresAt: z.string().nullable(),
  fullName: z.string(),
  id: z.string(),
  organisationId: z.string().nullable(),
  organisationName: z.string().nullable(),
  ownerNotifyAt: z.string().nullable(),
  ownerNotifyHttpStatus: z.number().int().nullable(),
  ownerNotifyStatus: z.enum(["sent", "not_configured", "failed"]).nullable(),
  provisionedAt: z.string().nullable(),
  roleTitle: z.string(),
  siteCount: z.number().int(),
  status: z.enum([
    "requested",
    "provisioned",
    "expired",
    "converted",
    "rejected",
  ]),
  workEmail: z.string(),
});

const trialDirectorySchema = z.object({
  limit: z.number().int(),
  offset: z.number().int(),
  rows: z.array(trialRowSchema),
  total: z.number().int(),
});

export type PlatformTrialRow = z.infer<typeof trialRowSchema>;
export type PlatformTrialDirectory = z.infer<typeof trialDirectorySchema>;

export const TRIAL_STATUSES = [
  "all",
  "requested",
  "provisioned",
  "expired",
  "converted",
  "rejected",
] as const;

export type TrialStatusFilter = (typeof TRIAL_STATUSES)[number];

async function callTrialRpc(name: string, args: Record<string, unknown>) {
  const client = createSecretClient();
  return client.rpc(name as never, args as never);
}

export async function loadPlatformTrialDirectory(input: {
  limit: number;
  offset: number;
  requestPath: string | null;
  status: TrialStatusFilter;
  userId: string;
}): Promise<PlatformTrialDirectory> {
  const { data, error } = await callTrialRpc("platform_admin_trial_directory", {
    actor_user_id: input.userId,
    authenticator_assurance_level: "aal2",
    request_path: input.requestPath,
    result_limit: input.limit,
    result_offset: input.offset,
    status_filter: input.status,
  });
  if (error) {
    throw new Error("Platform trial directory could not be read.");
  }
  return trialDirectorySchema.parse(data);
}

export async function commandPlatformTrial(input: {
  command: "extend" | "expire" | "convert" | "reject";
  extendDays: number | null;
  manualPeriodEnd: string | null;
  requestPath: string | null;
  trialId: string;
  userId: string;
}) {
  const { error } = await callTrialRpc("platform_admin_trial_command", {
    actor_user_id: input.userId,
    authenticator_assurance_level: "aal2",
    command: input.command,
    extend_days: input.extendDays,
    manual_period_end: input.manualPeriodEnd,
    request_path: input.requestPath,
    target_trial_id: input.trialId,
  });
  if (error) {
    throw new Error("Platform trial command could not be applied.");
  }
}
