"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { resolvePlatformConsoleAccess } from "@/modules/platform-admin/gate";
import { londonDateEnd } from "@/modules/trial/london-day";
import {
  commandPlatformTrial,
  TRIAL_STATUSES,
} from "@/modules/platform-admin/trials";
import { readRequestPathname } from "@/platform/http/request-path";

const commandSchema = z.object({
  command: z.enum(["extend", "expire", "convert", "reject"]),
  extendDays: z.coerce.number().int().min(1).max(366).optional(),
  manualPeriodEnd: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).optional(),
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
    manualPeriodEnd: formData.get("manualPeriodEnd") || undefined,
    page: formData.get("page") || undefined,
    status: formData.get("status") || "all",
    trialId: formData.get("trialId"),
  });
  const status = parsed.success ? parsed.data.status : "all";
  const page = parsed.success ? (parsed.data.page ?? 1) : 1;
  const redirectTo = trialRedirect(status, page);
  if (!parsed.success) {
    redirect(
      `${redirectTo}${redirectTo.includes("?") ? "&" : "?"}notice=invalid`,
    );
  }

  try {
    await commandPlatformTrial({
      command: parsed.data.command,
      extendDays:
        parsed.data.command === "extend"
          ? (parsed.data.extendDays ?? null)
          : null,
      manualPeriodEnd:
        parsed.data.command === "convert" && parsed.data.manualPeriodEnd
          ? londonDateEnd(parsed.data.manualPeriodEnd).toISOString()
          : null,
      requestPath: await readRequestPathname(),
      trialId: parsed.data.trialId,
      userId: access.userId,
    });
  } catch {
    redirect(
      `${redirectTo}${redirectTo.includes("?") ? "&" : "?"}notice=failed`,
    );
  }

  redirect(
    `${redirectTo}${redirectTo.includes("?") ? "&" : "?"}notice=${parsed.data.command}`,
  );
}

function trialRedirect(status: string, page: number) {
  const params = new URLSearchParams();
  if (status !== "all") params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/org_admin/trials?${query}` : "/org_admin/trials";
}
