import { z } from "zod";

export const trialStepSchema = z.object({
  done: z.boolean(),
  key: z.string(),
  label: z.string(),
  progress: z.enum(["done", "started", "not_done"]),
  route: z.string(),
});

const inactiveTrialSchema = z.object({
  active: z.literal(false),
});

const activeTrialSchema = z.object({
  active: z.literal(true),
  daysLeft: z.number().int(),
  expiresAt: z.string(),
  leanAiCreditCap: z.number().int(),
  nextStep: trialStepSchema.nullable(),
  planCode: z.string(),
  readOnly: z.boolean(),
  setup: z.array(trialStepSchema),
  siteLimit: z.number().int(),
  status: z.enum(["provisioned", "expired"]),
});

export const organisationTrialSchema = z.union([
  activeTrialSchema,
  inactiveTrialSchema,
]);

export type TrialStep = z.infer<typeof trialStepSchema>;
export type OrganisationTrial = z.infer<typeof organisationTrialSchema>;
export type ActiveOrganisationTrial = z.infer<typeof activeTrialSchema>;

export const INACTIVE_TRIAL: OrganisationTrial = { active: false };
