import { type NextRequest, NextResponse } from "next/server";

import {
  buildWebhookPayload,
  earlyAccessMessages,
  HONEYPOT_FIELD,
  validateEarlyAccess,
} from "@/lib/marketing/early-access";
import { earlyAccessRateLimiter } from "@/lib/marketing/rate-limit";
import { notifyTrialOwner } from "@/modules/trial/notify-owner";
import { consumeTrialRequestRateLimit } from "@/modules/trial/rate-limit";
import { recordTrialOwnerNotification } from "@/modules/trial/record-owner-notification";
import { submitTrialRequest } from "@/modules/trial/submit";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8_192;
const WEBHOOK_TIMEOUT_MS = 8_000;

/** A missing or unknown address is null so it does not share one limiter bucket. */
function clientIp(request: NextRequest) {
  const value = (
    request.headers.get("x-nf-client-connection-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.headers.get("x-real-ip") ??
    ""
  ).trim();
  if (!value || value.toLowerCase() === "unknown") return null;
  return value;
}

/** Browsers send Origin on cross-site POSTs; it must match this host. */
function sameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const host =
      request.headers.get("x-forwarded-host") ??
      request.headers.get("host") ??
      new URL(request.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function sourcePage(request: NextRequest, claimed: unknown) {
  const fallback = "/";
  const value =
    typeof claimed === "string" && claimed.startsWith("/")
      ? claimed
      : (() => {
          try {
            return new URL(request.headers.get("referer") ?? "").pathname;
          } catch {
            return fallback;
          }
        })();
  return value.slice(0, 200) || fallback;
}

function json(body: Record<string, unknown>, status: number) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/** P0001 is 429. Any other limiter failure is 503 and does not store the trial. */
async function durableTrialLimit(
  clientIp: string | null,
  workEmail: string | null,
) {
  const limited = await consumeTrialRequestRateLimit({ clientIp, workEmail });
  if (limited.ok) return null;
  return json(
    {
      error:
        limited.status === 429
          ? earlyAccessMessages.rateLimited
          : earlyAccessMessages.failed,
    },
    limited.status,
  );
}

function claimedWorkEmail(body: Record<string, unknown>) {
  return typeof body.workEmail === "string" ? body.workEmail : null;
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) {
    return json({ error: earlyAccessMessages.failed }, 403);
  }

  if (
    !(request.headers.get("content-type") ?? "").includes("application/json")
  ) {
    return json({ error: earlyAccessMessages.failed }, 415);
  }

  const address = clientIp(request);
  if (address && !earlyAccessRateLimiter.hit(address)) {
    return json({ error: earlyAccessMessages.rateLimited }, 429);
  }

  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return json({ error: earlyAccessMessages.failed }, 413);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json({ error: earlyAccessMessages.failed }, 400);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return json({ error: earlyAccessMessages.failed }, 400);
  }
  const body = raw as Record<string, unknown>;

  // Honeypot: pretend success so bots learn nothing, and forward nothing.
  const trap = body[HONEYPOT_FIELD];
  if (typeof trap === "string" && trap.trim() !== "") {
    return json({ ok: true }, 200);
  }

  const result = validateEarlyAccess(body);
  const workEmail = result.ok ? result.value.workEmail : claimedWorkEmail(body);
  if (!result.ok) {
    const limited = await durableTrialLimit(address, workEmail);
    if (limited) return limited;
    return json({ error: "invalid", fields: result.errors }, 422);
  }

  const page = sourcePage(request, body.sourcePage);
  const limited = await durableTrialLimit(address, workEmail);
  if (limited) return limited;

  const stored = await submitTrialRequest({
    clientIp: address ?? "unknown",
    sourcePage: page,
    value: result.value,
  });
  const continuePath = `/signup?email=${encodeURIComponent(result.value.workEmail)}`;
  // Duplicate email: same continue response, and do not email the owner again.
  if (!stored.ok && stored.status === 409) {
    return json({ ok: true, continuePath }, 200);
  }
  if (!stored.ok) {
    return json(
      {
        error:
          stored.status === 429
            ? "rate_limited"
            : stored.status === 422
              ? "invalid"
              : "not_configured",
        message: stored.message,
      },
      stored.status,
    );
  }

  const [notifyResult] = await Promise.allSettled([
    notifyTrialOwner({ sourcePage: page, value: result.value }),
    forwardTrialWebhook(result.value, page),
  ]);
  await recordTrialOwnerNotification({
    outcome:
      notifyResult.status === "fulfilled"
        ? notifyResult.value
        : { httpStatus: null, status: "failed" },
    trialId: stored.id,
  });

  return json({ ok: true, continuePath }, 200);
}

/** Optional Make sidecar. A missing or failed webhook never rejects the trial. */
async function forwardTrialWebhook(
  value: Parameters<typeof buildWebhookPayload>[0],
  page: string,
) {
  const webhook = process.env.MAKE_EARLY_ACCESS_WEBHOOK_URL?.trim();
  if (!webhook) return;

  let url: URL;
  try {
    url = new URL(webhook);
    if (url.protocol !== "https:") throw new Error("insecure");
  } catch {
    console.error("[early-access] MAKE_EARLY_ACCESS_WEBHOOK_URL is invalid");
    return;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        buildWebhookPayload(value, { now: new Date(), sourcePage: page }),
      ),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      console.error(
        `[early-access] webhook responded with status ${response.status}`,
      );
    }
  } catch {
    console.error("[early-access] webhook request failed");
  }
}
