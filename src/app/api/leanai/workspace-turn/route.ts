import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import {
  sendLeanAiAssistantMessage,
  type AssistantChatResult,
} from "@/app/(platform)/platform/leanai/assistant/assistant-service";
import { WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES } from "@/modules/leanai-context/workspace/attachments";
import { validateWorkspaceAttachments } from "@/modules/leanai-context/workspace/attachments-server";
import {
  PROJECT_COMPLETION_TURN_LIMIT,
  workspaceTextLimit,
  PROJECT_COMPLETION_TEXT_LIMIT,
} from "@/modules/leanai-context/assistant/project-completion-text";
import { requestHasTrustedOrigin } from "@/platform/application-origin";
import { getServerEnvironment } from "@/platform/env";

const scopeSchema = z
  .object({
    organisationId: z.string().max(100),
    membershipId: z.string().max(100),
    siteUnitId: z.string().max(100).nullable(),
    siteMode: z.enum(["site", "all", "legacy"]).optional(),
  })
  .strict();

const payloadSchema = z
  .object({
    pathname: z.literal("/platform/leanai"),
    search: z.string().max(2000).optional(),
    message: z.string().trim().max(PROJECT_COMPLETION_TURN_LIMIT),
    sessionId: z.string().max(100).nullable().optional(),
    idempotencyKey: z.string().max(100).optional(),
    conversationStartedAt: z.string().max(100).optional(),
    webSearchRequested: z.boolean().optional(),
    expectedWorkspaceScope: scopeSchema.optional(),
    workspaceAnswers: z.unknown().optional(),
    workspaceRecordLinkTokens: z.unknown().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.message.length <= workspaceTextLimit(v.message) ||
      (!!v.sessionId && v.message.length <= PROJECT_COMPLETION_TEXT_LIMIT + 1),
  );

function failure(
  message: string,
  status = 400,
  reason: "provider_error" | "permission_denied" = "provider_error",
) {
  return NextResponse.json(
    { ok: false, reason, message } satisfies AssistantChatResult,
    { status },
  );
}

const tooLarge = () =>
  failure(
    "The attachment request exceeds 4.5 MB. Remove a file and try again.",
    413,
  );

/** Bound the actual request too, including when Content-Length is absent or false. */
async function readBoundedBody(
  request: NextRequest,
): Promise<ArrayBuffer | null> {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

export async function POST(request: NextRequest) {
  if (!requestHasTrustedOrigin(request, getServerEnvironment()))
    return failure("Untrusted origin.", 403, "permission_denied");

  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/u.test(length)) return failure("Invalid request length.");
    if (Number(length) > WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES)
      return tooLarge();
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/iu.test(contentType))
    return failure("Attach files using the LeanAI workspace composer.");

  try {
    const body = await readBoundedBody(request);
    if (!body) return tooLarge();
    const multipart = await new Request(request.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    }).formData();
    if (
      [...multipart.keys()].some((key) => key !== "payload" && key !== "files")
    )
      return failure("Invalid attachment request.");
    const payloads = multipart.getAll("payload");
    if (
      payloads.length !== 1 ||
      typeof payloads[0] !== "string" ||
      payloads[0].length > 32000
    )
      return failure("Invalid attachment request.");
    const parsed = payloadSchema.safeParse(JSON.parse(payloads[0]));
    if (!parsed.success) return failure("Invalid LeanAI workspace request.");
    const entries = multipart.getAll("files");
    const files: File[] = [];
    for (const entry of entries) {
      if (typeof entry === "string") return failure("Invalid attachment.");
      files.push(entry);
    }
    const validated = await validateWorkspaceAttachments(files);
    if (!validated.ok) return failure(validated.message);
    if (!parsed.data.message && validated.attachments.length === 0)
      return failure("Ask LeanAI a question first.");
    const input = parsed.data;
    // Multipart inputs are never trusted as authoritative scope. The same server
    // session resolver and eligibility checks as text turns run for this request.
    const result = await sendLeanAiAssistantMessage(
      {
        pathname: input.pathname,
        message: input.message,
        ...(input.search !== undefined ? { search: input.search } : {}),
        ...(input.sessionId !== undefined
          ? { sessionId: input.sessionId }
          : {}),
        ...(input.idempotencyKey !== undefined
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        ...(input.conversationStartedAt !== undefined
          ? { conversationStartedAt: input.conversationStartedAt }
          : {}),
        ...(input.webSearchRequested !== undefined
          ? { webSearchRequested: input.webSearchRequested }
          : {}),
        ...(input.expectedWorkspaceScope
          ? {
              expectedWorkspaceScope: {
                organisationId: input.expectedWorkspaceScope.organisationId,
                membershipId: input.expectedWorkspaceScope.membershipId,
                siteUnitId: input.expectedWorkspaceScope.siteUnitId,
                ...(input.expectedWorkspaceScope.siteMode !== undefined
                  ? { siteMode: input.expectedWorkspaceScope.siteMode }
                  : {}),
              },
            }
          : {}),
        workspaceAnswers: input.workspaceAnswers,
        workspaceRecordLinkTokens: input.workspaceRecordLinkTokens,
      },
      validated.attachments,
    );
    return NextResponse.json(result);
  } catch {
    // Never echo multipart/parser/provider exceptions: they may include uploaded data.
    return failure(
      "LeanAI could not read this attachment request. Check the files and try again.",
    );
  }
}
