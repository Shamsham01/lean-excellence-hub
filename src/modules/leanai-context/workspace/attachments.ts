export const WORKSPACE_ATTACHMENT_MAX_COUNT = 3;
export const WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
export const WORKSPACE_ATTACHMENT_MAX_TEXT_BYTES = 256 * 1024;
export const WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
export const WORKSPACE_ATTACHMENT_MAX_REQUEST_BYTES = 4.5 * 1024 * 1024;
export const WORKSPACE_ATTACHMENT_ACCEPT =
  ".jpg,.jpeg,.png,.webp,.txt,.csv,.md,.json";

export type WorkspaceImageMime = "image/jpeg" | "image/png" | "image/webp";
export type WorkspaceAttachmentMetadata = {
  name: string;
  mimeType: string;
  sizeBytes: number;
};
export type WorkspaceAttachment = WorkspaceAttachmentMetadata &
  (
    | { kind: "image"; mimeType: WorkspaceImageMime; dataBase64: string }
    | { kind: "text"; excerpt: string; truncated: boolean }
  );

export function sanitizeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/u).at(-1) ?? "";
  return (
    Array.from(base.replace(/[\p{Cc}\p{Cf}]/gu, "").trim())
      .slice(0, 80)
      .join("") || "Attachment"
  );
}

export function attachmentSummary(
  files: readonly WorkspaceAttachmentMetadata[],
): string {
  if (!files.length) return "";
  return `[Attached: ${files
    .map(({ name, mimeType, sizeBytes }) => {
      const type = mimeType.startsWith("image/")
        ? mimeType.slice(6).toUpperCase()
        : (/\.(txt|csv|md|json)$/iu.exec(name)?.[1]?.toUpperCase() ?? "TEXT");
      return `${sanitizeAttachmentName(name).replace(/[\[\]]/gu, "_")} (${type}, ${Math.max(1, Math.ceil(sizeBytes / 1024))} KB)`;
    })
    .join(", ")}]`;
}
