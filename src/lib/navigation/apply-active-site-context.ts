"use client";

import { setActiveSiteContext } from "@/app/(platform)/site-context/actions";
import { reloadCurrentLocation } from "@/lib/navigation/reload-current-location";

export async function applyActiveSiteContext(
  rawValue: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setActiveSiteContext(rawValue);
  if ("error" in result) {
    return { ok: false, error: result.error };
  }

  reloadCurrentLocation(true);
  return { ok: true };
}
