import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const rpc = vi.fn();

vi.mock("@/platform/supabase/secret", () => ({
  createSecretClient: () => ({ rpc }),
}));

import { trialEmailIdentity } from "@/modules/trial/email-identity";
import { londonDateEnd, londonDayEnd } from "@/modules/trial/london-day";
import { notifyTrialOwner } from "@/modules/trial/notify-owner";
import { consumeTrialRequestRateLimit } from "@/modules/trial/rate-limit";

const value = {
  ciAreas: ["Actions" as const],
  company: "Example Foods",
  consent: true as const,
  employees: "50–249" as const,
  fullName: "Alex Morgan",
  marketingOptIn: false,
  role: "CI Manager",
  sites: 3,
  workEmail: "alex@example.com",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rpc.mockReset();
});

describe("owner notification outcomes", () => {
  it("reports not_configured without calling the mail provider", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TRIAL_NOTIFY_EMAIL", "");
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("OPERATIONAL_EMAIL_FROM", "");

    await expect(notifyTrialOwner({ sourcePage: "/", value })).resolves.toEqual(
      { httpStatus: null, status: "not_configured" },
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports sent when the provider accepts the message", async () => {
    const sent: Array<{ body: string; url: string }> = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        sent.push({ body: String(init?.body ?? ""), url });
        return new Response("{}", { status: 200 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("TRIAL_NOTIFY_EMAIL", "owner@example.com");
    vi.stubEnv("RESEND_API_KEY", "re_test_only");
    vi.stubEnv("OPERATIONAL_EMAIL_FROM", "hub@example.com");

    await expect(notifyTrialOwner({ sourcePage: "/", value })).resolves.toEqual(
      { httpStatus: null, status: "sent" },
    );
    const body = JSON.parse(sent[0]?.body ?? "{}");
    expect(sent[0]?.url).toBe("https://api.resend.com/emails");
    expect(body.text).toContain("alex@example.com");
    expect(JSON.stringify(body)).not.toContain("re_test_only");
  });

  it("reports the HTTP status when the provider refuses the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 422 })),
    );
    vi.stubEnv("TRIAL_NOTIFY_EMAIL", "owner@example.com");
    vi.stubEnv("RESEND_API_KEY", "re_test_only");
    vi.stubEnv("AUTH_EMAIL_FROM", "hub@example.com");
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(notifyTrialOwner({ sourcePage: "/", value })).resolves.toEqual(
      { httpStatus: 422, status: "failed" },
    );
  });

  it("reports failed without an HTTP status when the network call throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    vi.stubEnv("TRIAL_NOTIFY_EMAIL", "owner@example.com");
    vi.stubEnv("RESEND_API_KEY", "re_test_only");
    vi.stubEnv("OPERATIONAL_EMAIL_FROM", "hub@example.com");
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(notifyTrialOwner({ sourcePage: "/", value })).resolves.toEqual(
      { httpStatus: null, status: "failed" },
    );
  });
});

describe("trial email identity", () => {
  it("strips plus tags before matching a corporate mailbox", () => {
    expect(trialEmailIdentity("Person+tag@Mail.Clinic.nhs.uk.")).toEqual({
      contactEmail: "person@mail.clinic.nhs.uk",
      domainKey: "clinic.nhs.uk",
      emailDomain: "mail.clinic.nhs.uk",
      emailKey: "person@mail.clinic.nhs.uk",
    });
  });

  it("keeps neighbouring NHS and school domains distinct", () => {
    expect(trialEmailIdentity("a@one.nhs.uk").domainKey).toBe("one.nhs.uk");
    expect(trialEmailIdentity("b@two.nhs.uk").domainKey).toBe("two.nhs.uk");
    expect(trialEmailIdentity("c@primary.school.sch.uk").domainKey).toBe(
      "school.sch.uk",
    );
    expect(trialEmailIdentity("d@dept.cam.ac.uk").domainKey).toBe("cam.ac.uk");
    expect(trialEmailIdentity("e@branch.com.au").domainKey).toBe(
      "branch.com.au",
    );
  });

  it("keeps shared consumer providers per address", () => {
    expect(trialEmailIdentity("A.B+tag@gmail.com")).toMatchObject({
      domainKey: null,
      emailKey: "ab@gmail.com",
    });
    expect(trialEmailIdentity("one+x@outlook.com").domainKey).toBeNull();
    expect(trialEmailIdentity("two@hotmail.com").domainKey).toBeNull();
    expect(trialEmailIdentity("three@live.com").domainKey).toBeNull();
    expect(trialEmailIdentity("four@msn.com").domainKey).toBeNull();
    expect(trialEmailIdentity("one+x@outlook.com").emailKey).toBe(
      "one@outlook.com",
    );
  });
});

describe("London end of day", () => {
  it("ends a winter day at the next London midnight", () => {
    expect(
      londonDayEnd(new Date("2026-01-15T15:00:00.000Z")).toISOString(),
    ).toBe("2026-01-16T00:00:00.000Z");
    expect(londonDateEnd("2026-01-15").toISOString()).toBe(
      "2026-01-16T00:00:00.000Z",
    );
  });

  it("ends a summer day at London midnight, which is 23:00 UTC", () => {
    expect(
      londonDayEnd(new Date("2026-07-15T15:00:00.000Z")).toISOString(),
    ).toBe("2026-07-15T23:00:00.000Z");
    expect(
      londonDayEnd(new Date("2026-07-15T23:30:00.000Z")).toISOString(),
    ).toBe("2026-07-16T23:00:00.000Z");
    expect(londonDateEnd("2026-07-15").toISOString()).toBe(
      "2026-07-15T23:00:00.000Z",
    );
  });

  it("keeps an instant that is already London midnight", () => {
    expect(
      londonDayEnd(new Date("2026-01-16T00:00:00.000Z")).toISOString(),
    ).toBe("2026-01-16T00:00:00.000Z");
    expect(
      londonDayEnd(new Date("2026-07-15T23:00:00.000Z")).toISOString(),
    ).toBe("2026-07-15T23:00:00.000Z");
  });

  it("stays on the civil day across the London clock changes", () => {
    expect(
      londonDayEnd(new Date("2026-03-29T00:30:00.000Z")).toISOString(),
    ).toBe("2026-03-29T23:00:00.000Z");
    expect(londonDateEnd("2026-03-29").toISOString()).toBe(
      "2026-03-29T23:00:00.000Z",
    );
    expect(
      londonDayEnd(new Date("2026-10-25T00:30:00.000Z")).toISOString(),
    ).toBe("2026-10-26T00:00:00.000Z");
  });
});

describe("durable trial rate limit", () => {
  it("skips only the IP bucket when the address is missing and there is no email", async () => {
    await expect(
      consumeTrialRequestRateLimit({ clientIp: "", workEmail: null }),
    ).resolves.toEqual({ ok: true });
    await expect(
      consumeTrialRequestRateLimit({
        clientIp: " unknown ",
        workEmail: "  ",
      }),
    ).resolves.toEqual({ ok: true });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still applies the email limiter when the address is missing or unknown", async () => {
    rpc.mockResolvedValue({ error: null });
    await consumeTrialRequestRateLimit({
      clientIp: null,
      workEmail: "alex@example.com",
    });
    await consumeTrialRequestRateLimit({
      clientIp: "unknown",
      workEmail: "alex@example.com",
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(
      1,
      "consume_trial_request_rate_limit",
      { client_ip: "", work_email: "alex@example.com" },
    );
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "consume_trial_request_rate_limit",
      { client_ip: "", work_email: "alex@example.com" },
    );
  });

  it("returns 429 for P0001 and 503 for any other limiter failure", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "P0001" } });
    await expect(
      consumeTrialRequestRateLimit({
        clientIp: "203.0.113.7",
        workEmail: "alex@example.com",
      }),
    ).resolves.toEqual({ ok: false, status: 429 });

    rpc.mockResolvedValueOnce({ error: { code: "08006" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      consumeTrialRequestRateLimit({
        clientIp: "203.0.113.7",
        workEmail: null,
      }),
    ).resolves.toEqual({ ok: false, status: 503 });

    rpc.mockRejectedValueOnce(new Error("network down"));
    await expect(
      consumeTrialRequestRateLimit({
        clientIp: "203.0.113.7",
        workEmail: null,
      }),
    ).resolves.toEqual({ ok: false, status: 503 });
  });
});
