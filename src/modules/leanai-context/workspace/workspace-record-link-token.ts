import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

export type WorkspaceRecordLinkBinding = {
  organisationId: string;
  membershipId: string;
  sessionId: string;
  siteMode: string;
  siteUnitId: string | null;
};

export type WorkspaceLinkedRecord = {
  kind: "suggestion" | "action";
  id: string;
};

const TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN =
  /^(\d{13})\.(suggestion|action)\.([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\.([a-f\d]{64})$/i;

function digest(
  binding: WorkspaceRecordLinkBinding,
  record: WorkspaceLinkedRecord,
  expiry: number,
) {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) return null;
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "leanai-workspace-created-record-link/v1",
        binding.organisationId,
        binding.membershipId,
        binding.sessionId,
        binding.siteMode,
        binding.siteUnitId,
        expiry,
        record.kind,
        record.id,
      ]),
    )
    .digest();
}

/** Only issue after the successful, explicit approval mutation. */
export function issueWorkspaceRecordLinkToken(
  binding: WorkspaceRecordLinkBinding,
  record: WorkspaceLinkedRecord,
): string | null {
  const expiry = Date.now() + TTL_MS;
  const signature = digest(binding, record, expiry);
  return signature
    ? `${expiry}.${record.kind}.${record.id}.${signature.toString("hex")}`
    : null;
}

/** Receipt is not access: the caller still has to read the exact record under RLS. */
export function readWorkspaceRecordLinkToken(
  binding: WorkspaceRecordLinkBinding,
  opaque: unknown,
): WorkspaceLinkedRecord | null {
  if (typeof opaque !== "string" || opaque.length > 140) return null;
  const parts = TOKEN.exec(opaque);
  if (!parts) return null;
  const [, expiryText, kind, id, received] = parts;
  const expiry = Number(expiryText);
  if (
    expiry <= Date.now() ||
    (kind !== "suggestion" && kind !== "action") ||
    !id ||
    !received
  )
    return null;
  const record: WorkspaceLinkedRecord = { kind, id };
  const expected = digest(binding, record, expiry);
  return expected && timingSafeEqual(expected, Buffer.from(received, "hex"))
    ? record
    : null;
}

export function latestWorkspaceRecordLinks(
  binding: WorkspaceRecordLinkBinding,
  opaque: unknown,
): WorkspaceLinkedRecord[] {
  if (!Array.isArray(opaque)) return [];
  return opaque.slice(0, 4).flatMap((token) => {
    const record = readWorkspaceRecordLinkToken(binding, token);
    return record ? [record] : [];
  });
}
