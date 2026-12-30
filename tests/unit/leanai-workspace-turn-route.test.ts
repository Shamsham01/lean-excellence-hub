/** @vitest-environment node */
import { describe, expect, it, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES } from "@/modules/leanai-context/workspace/attachments";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/platform/env", () => ({
  getServerEnvironment: () => ({ APP_ORIGIN: "https://leh.test" }),
}));
vi.mock("@/app/(platform)/platform/leanai/assistant/assistant-service", () => ({
  sendLeanAiAssistantMessage: send,
}));

import { POST } from "@/app/api/leanai/workspace-turn/route";

const origin = "https://leh.test";
function multipart(
  payload: Record<string, unknown> = {
    pathname: "/platform/leanai",
    message: "Review",
  },
  files: File[] = [],
  requestHeaders: Record<string, string> = {},
) {
  const body = new FormData();
  body.set("payload", JSON.stringify(payload));
  for (const file of files) body.append("files", file);
  return new NextRequest(origin + "/api/leanai/workspace-turn", {
    method: "POST",
    headers: { origin, ...requestHeaders },
    body,
  });
}

describe("LeanAI workspace multipart route", () => {
  beforeEach(() =>
    send.mockReset().mockResolvedValue({
      ok: true,
      sessionId: "session",
      envelope: { message: "Reviewed" },
      externalSources: [],
      modelClass: "economy",
    }),
  );

  it("rejects an untrusted origin before reading or starting any turn", async () => {
    const request = multipart(undefined, [], {
      origin: "https://foreign.test",
    });
    expect((await POST(request)).status).toBe(403);
    expect(request.bodyUsed).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects a claimed oversize body before reading", async () => {
    const request = multipart(undefined, [], {
      "content-length": String(WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES + 1),
    });
    expect((await POST(request)).status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects actual oversized body without a Content-Length", async () => {
    const request = multipart(undefined, [
      new File(
        [new Uint8Array(WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES + 1)],
        "big.png",
        { type: "image/png" },
      ),
    ]);
    expect(request.headers.get("content-length")).toBeNull();
    expect((await POST(request)).status).toBe(413);
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects other paths and invalid file before invoking any session or run", async () => {
    expect(
      (
        await POST(
          multipart({ pathname: "/platform/actions", message: "Review" }),
        )
      ).status,
    ).toBe(400);
    const disguised = new File(
      [
        new Uint8Array(
          readFileSync("tests/fixtures/maturity-evidence/sample.png"),
        ),
      ],
      "bad.csv",
      { type: "text/csv" },
    );
    const result = await POST(multipart(undefined, [disguised]));
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({
      ok: false,
      reason: "provider_error",
    });
    expect(send).not.toHaveBeenCalled();
  });
  it("accepts only validated bytes, including an attachment-only turn", async () => {
    const file = new File(["a,b\n1,2"], "defects.csv", { type: "text/csv" });
    const result = await POST(
      multipart(
        { pathname: "/platform/leanai", message: "", webSearchRequested: true },
        [file],
      ),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: "/platform/leanai",
        message: "",
        webSearchRequested: true,
      }),
      [
        expect.objectContaining({
          name: "defects.csv",
          kind: "text",
          excerpt: "a,b\n1,2",
        }),
      ],
    );
  });
  it("forwards a potential continuation summary for trusted session validation, not a new long turn", async () => {
    const summary = "x".repeat(8000);
    expect(
      (
        await POST(
          multipart({ pathname: "/platform/leanai", message: summary }),
        )
      ).status,
    ).toBe(400);
    expect(send).not.toHaveBeenCalled();
    expect(
      (
        await POST(
          multipart({
            pathname: "/platform/leanai",
            message: summary,
            sessionId: "session",
          }),
        )
      ).status,
    ).toBe(200);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ message: summary, sessionId: "session" }),
      [],
    );
  });
  it("rejects empty text without files", async () => {
    expect(
      (await POST(multipart({ pathname: "/platform/leanai", message: "" })))
        .status,
    ).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});
