import {
  WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES,
  WORKSPACE_ATTACHMENT_MAX_TEXT_BYTES,
  sanitizeAttachmentName,
} from "@/modules/leanai-context/workspace/attachments";

const types: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  json: "application/json",
};

export function workspaceFileType(file: File): string {
  const extension =
    sanitizeAttachmentName(file.name).split(".").at(-1)?.toLowerCase() ?? "";
  return Object.hasOwn(types, extension) ? types[extension]! : "";
}

export function workspaceFileMetadata(file: File) {
  return {
    name: sanitizeAttachmentName(file.name),
    mimeType: workspaceFileType(file),
    sizeBytes: file.size,
  };
}

async function resizePhoto(file: File, mime: string): Promise<File> {
  if (
    typeof createImageBitmap !== "function" ||
    (file.type && file.type !== mime)
  )
    return file;
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches =
    mime === "image/jpeg"
      ? b[0] === 255 && b[1] === 216 && b[2] === 255
      : mime === "image/png"
        ? b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71
        : b[0] === 82 &&
          b[1] === 73 &&
          b[2] === 70 &&
          b[3] === 70 &&
          b[8] === 87 &&
          b[9] === 69 &&
          b[10] === 66 &&
          b[11] === 80;
  // Do not normalize a file whose asserted image format does not match its
  // signature. The server independently validates the original.
  if (!matches) return file;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const ratio = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      const encode = (type: string) =>
        new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, type, 0.85),
        );
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = mime === "image/png" ? await encode("image/png") : null;
      if (!png || png.size > WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES) {
        ctx.globalCompositeOperation = "destination-over";
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      const result =
        png && png.size <= WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES
          ? png
          : await encode("image/jpeg");
      if (!result || !["image/png", "image/jpeg"].includes(result.type))
        return file;
      const stem = sanitizeAttachmentName(file.name)
        .replace(/\.[^.]*$/, "")
        .slice(0, 75);
      return new File(
        [result],
        `${stem}.${result.type === "image/png" ? "png" : "jpg"}`,
        { type: result.type },
      );
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}

export async function prepareWorkspaceFile(file: File) {
  const { name, mimeType } = workspaceFileMetadata(file);
  if (!mimeType)
    throw new Error(
      `${name} is not supported. Attach JPEG, PNG, WebP, TXT, CSV, Markdown or JSON files.`,
    );
  const image = mimeType.startsWith("image/");
  const next = image ? await resizePhoto(file, mimeType) : file;
  if (
    !next.size ||
    next.size >
      (image
        ? WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES
        : WORKSPACE_ATTACHMENT_MAX_TEXT_BYTES)
  ) {
    throw new Error(
      `${name} must contain data and be no larger than ${image ? "1.5 MB" : "256 KB"}.`,
    );
  }
  return next;
}
