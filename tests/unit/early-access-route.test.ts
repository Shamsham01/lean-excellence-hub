import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/early-access/route";
import { earlyAccessRateLimiter } from "@/lib/marketing/rate-limit";
import { notifyTrialOwner } from "@/modules/trial/notify-owner";
import { consumeTrialRequestRateLimit } from "@/modules/trial/rate-limit";
import { recordTrialOwnerNotification } from "@/modules/trial/record-owner-notification";
import { submitTrialRequest } from "@/modules/trial/submit";

vi.mock("@/modules/trial/submit", () => ({
  submitTrialRequest: vi.fn(),
}));

vi.mock("@/modules/trial/rate-limit", () => ({
  consumeTrialRequestRateLimit: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/modules/trial/notify-owner", () => ({
  notifyTrialOwner: vi.fn(async () => ({
    httpStatus: null,
    status: "not_configured",
  })),
}));

vi.mock("@/modules/trial/record-owner-notification", () => ({
  recordTrialOwnerNotification: vi.fn(async () => undefined),
}));

const WEBHOOK = "https://hook.eu1.make.com/test-only";

const valid = {
  fullName: "Alex Morgan",
  workEmail: "alex@example.com",
  company: "Example Foods",
  role: "CI Manager",
  sites: "3",
  employees: "50–249",
  ciAreas: ["Actions"],
  consent: true,
  marketingOptIn: false,
  website: "",
  sourcePage: "/",
};

function request(
  body: unknown,
  headers: Record<string, string> = {},
  raw?: string,
) {
  const headerBag: Record<string, string> = {
    "content-type": "application/json",
    host: "leanexcellencehub.com",
    origin: "https://leanexcellencehub.com",
    "x-nf-client-connection-ip": "203.0.113.7",
    ...headers,
  };
  if (!headerBag["x-nf-client-connection-ip"]?.trim()) {
    delete headerBag["x-nf-client-connection-ip"];
  }
  return new NextRequest("https://leanexcellencehub.com/api/early-access", {
    method: "POST",
    headers: headerBag,
    body: raw ?? JSON.stringify(body),
  });
}

describe("POST /api/early-access", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    earlyAccessRateLimiter.reset();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("Accepted", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MAKE_EARLY_ACCESS_WEBHOOK_URL", WEBHOOK);
    vi.mocked(submitTrialRequest).mockReset();
    vi.mocked(submitTrialRequest).mockResolvedValue({
      ok: true,
      id: "trial-id",
    });
    vi.mocked(notifyTrialOwner).mockClear();
    vi.mocked(recordTrialOwnerNotification).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("validates and forwards the submission with consent records", async () => {
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      continuePath: "/signup?email=alex%40example.com",
    });
    expect(submitTrialRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        clientIp: "203.0.113.7",
        sourcePage: "/",
        value: expect.objectContaining({
          workEmail: "alex@example.com",
          ciAreas: ["Actions"],
        }),
      }),
    );
    expect(notifyTrialOwner).toHaveBeenCalledTimes(1);
    expect(recordTrialOwnerNotification).toHaveBeenCalledWith({
      outcome: { httpStatus: null, status: "not_configured" },
      trialId: "trial-id",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(WEBHOOK);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    const payload = JSON.parse(init.body);
    expect(payload).toMatchObject({
      fullName: "Alex Morgan",
      workEmail: "alex@example.com",
      sites: 3,
      employees: "50–249",
      ciAreas: ["Actions"],
      consent: true,
      termsAccepted: true,
      contactConsent: true,
      marketingOptIn: false,
      marketingOptInAt: null,
      sourcePage: "/",
    });
    expect(new Date(payload.consentAt).toISOString()).toBe(payload.consentAt);
    expect(payload.submittedAt).toBe(payload.consentAt);
    expect(payload).not.toHaveProperty("website");
  });

  it("stores the trial when the Make webhook is unset", async () => {
    vi.stubEnv("MAKE_EARLY_ACCESS_WEBHOOK_URL", "");
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(submitTrialRequest).toHaveBeenCalledTimes(1);
  });

  it("stores the trial when the webhook URL is not https", async () => {
    vi.stubEnv("MAKE_EARLY_ACCESS_WEBHOOK_URL", "http://hook.example.com/x");
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the same continue path for a duplicate without calling the webhook", async () => {
    vi.mocked(submitTrialRequest).mockResolvedValue({
      ok: false,
      status: 409,
      message: "Continue and create your account with this work email.",
    });
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      continuePath: "/signup?email=alex%40example.com",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notifyTrialOwner).not.toHaveBeenCalled();
    expect(recordTrialOwnerNotification).not.toHaveBeenCalled();
  });

  it("does not share one in-memory bucket when the client address is missing", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      statuses.push(
        (await POST(request(valid, { "x-nf-client-connection-ip": "" })))
          .status,
      );
    }
    expect(statuses.every((status) => status === 200)).toBe(true);
  });

  it("returns field errors for an invalid submission", async () => {
    const response = await POST(
      request({ ...valid, sites: "0", consent: false }),
    );
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.fields).toEqual({
      sites: "Enter the number of sites.",
      consent: "Please tick the box to continue.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("quietly drops honeypot submissions", async () => {
    const response = await POST(
      request({ ...valid, website: "https://spam.example" }),
    );
    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects cross-origin posts", async () => {
    const response = await POST(
      request(valid, { origin: "https://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-JSON and malformed bodies", async () => {
    expect(
      (await POST(request(null, { "content-type": "text/plain" }, "x"))).status,
    ).toBe(415);
    expect((await POST(request(null, {}, "{not json"))).status).toBe(400);
    expect((await POST(request(null, {}, "[]"))).status).toBe(400);
    expect(
      (await POST(request(null, {}, JSON.stringify({ a: "x".repeat(9000) }))))
        .status,
    ).toBe(413);
  });

  it("rate limits repeated requests from one client", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 9; i += 1) {
      statuses.push((await POST(request(valid))).status);
    }
    expect(statuses.slice(0, 8).every((status) => status === 200)).toBe(true);
    expect(statuses[8]).toBe(429);
    // A different client is unaffected.
    const other = await POST(
      request(valid, { "x-nf-client-connection-ip": "198.51.100.2" }),
    );
    expect(other.status).toBe(200);
  });

  it("still asks the durable limiter for the email when the client address is missing", async () => {
    await POST(request(valid, { "x-nf-client-connection-ip": "" }));
    expect(consumeTrialRequestRateLimit).toHaveBeenCalledWith({
      clientIp: null,
      workEmail: "alex@example.com",
    });
  });

  it("fails closed when the durable limiter errors", async () => {
    vi.mocked(consumeTrialRequestRateLimit).mockResolvedValueOnce({
      ok: false,
      status: 503,
    });
    const response = await POST(request(valid));
    expect(response.status).toBe(503);
    expect(submitTrialRequest).not.toHaveBeenCalled();
  });

  it("keeps the trial when the webhook fails", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    const response = await POST(request(valid));
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).not.toContain("make.com");

    fetchMock.mockRejectedValueOnce(new Error("network down"));
    expect((await POST(request(valid))).status).toBe(200);
  });
});
