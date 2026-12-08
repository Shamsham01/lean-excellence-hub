"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { resolvePlatformConsoleAccess } from "@/modules/platform-admin/gate";
import {
  commandPlatformTrial,
  TRIAL_STATUSES,
} from "@/modules/platform-admin/trials";
import { readRequestPathname } from "@/platform/http/request-path";

const commandSchema = z.object({
  command: z.enum(["extend", "expire", "convert"]),
  extendDays: z.coerce.number().int().min(1).max(366).optional(),
  status: z.enum(TRIAL_STATUSES).default("all"),
  trialId: z.string().uuid(),
});

export async function commandTrial(formData: FormData) {
  const access = await resolvePlatformConsoleAccess();
  if (access.kind !== "allowed") {
    redirect("/org_admin/login");
  }

  const parsed = commandSchema.safeParse({
    command: formData.get("command"),
    extendDays: formData.get("extendDays") || undefined,
    status: formData.get("status") || "all",
    trialId: formData.get("trialId"),
  });
  const status = parsed.success ? parsed.data.status : "all";
  if (!parsed.success) {
    redirect(`/org_admin/trials?status=${status}&notice=invalid`);
  }

  try {
    await commandPlatformTrial({
      command: parsed.data.command,
      extendDays:
        parsed.data.command === "extend"
          ? (parsed.data.extendDays ?? null)
          : null,
      requestPath: await readRequestPathname(),
      trialId: parsed.data.trialId,
      userId: access.userId,
    });
  } catch {
    redirect(`/org_admin/trials?status=${status}&notice=failed`);
  }

  redirect(`/org_admin/trials?status=${status}&notice=${parsed.data.command}`);
}
