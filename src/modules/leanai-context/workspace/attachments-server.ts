import "server-only";

import {
  sanitizeAttachmentName,
  WORKSPACE_ATTACHMENT_MAX_COUNT,
  WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES,
  WORKSPACE_ATTACHMENT_MAX_TEXT_BYTES,
  WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES,
  type WorkspaceAttachment,
  type WorkspaceImageMime,
} from "./attachments";

const imageTypes: Record<string, WorkspaceImageMime> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const textTypes: Record<string, readonly string[]> = {
  txt: ["text/plain"],
  csv: [
    "text/plain",
    "text/csv",
    "application/csv",
    "application/vnd.ms-excel",
  ],
  md: ["text/plain", "text/markdown", "text/x-markdown"],
  json: ["text/plain", "application/json", "text/json"],
};
const ascii = (bytes: Uint8Array, offset: number, value: string) =>
  Array.from(value).every(
    (char, index) => bytes[offset + index] === char.charCodeAt(0),
  );
const starts = (bytes: Uint8Array, signature: number[]) =>
  signature.every((byte, index) => bytes[index] === byte);

function imageType(bytes: Uint8Array): WorkspaceImageMime | undefined {
  if (starts(bytes, [255, 216, 255])) return "image/jpeg";
  if (starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) return "image/webp";
}

type Dimensions = [number, number];
function dimensions(
  bytes: Uint8Array,
  type: WorkspaceImageMime,
): Dimensions | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === "image/png") {
    if (
      bytes.length >= 33 &&
      view.getUint32(8) === 13 &&
      ascii(bytes, 12, "IHDR")
    )
      return [view.getUint32(16), view.getUint32(20)];
  } else if (type === "image/jpeg") {
    for (let i = 2; i + 4 <= bytes.length;) {
      if (bytes[i++] !== 255) return;
      while (bytes[i] === 255) i++;
      const marker = bytes[i++];
      if (
        marker === undefined ||
        marker === 0xda ||
        marker === 0xd9 ||
        i + 2 > bytes.length
      )
        return;
      const length = view.getUint16(i);
      if (length < 2 || i + length > bytes.length) return;
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      ) {
        if (length < 8) return;
        return [view.getUint16(i + 5), view.getUint16(i + 3)];
      }
      i += length;
    }
  } else if (bytes.length >= 20) {
    const riffEnd = view.getUint32(4, true) + 8;
    const length = view.getUint32(16, true);
    if (riffEnd > bytes.length || 20 + length > riffEnd) return;
    const le24 = (i: number) =>
      bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16);
    if (ascii(bytes, 12, "VP8X") && length >= 10)
      return [1 + le24(24), 1 + le24(27)];
    if (ascii(bytes, 12, "VP8L") && length >= 5 && bytes[20] === 47) {
      const bits = view.getUint32(21, true);
      return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
    }
    if (
      ascii(bytes, 12, "VP8 ") &&
      length >= 10 &&
      starts(bytes.subarray(23), [157, 1, 42])
    )
      return [
        view.getUint16(26, true) & 0x3fff,
        view.getUint16(28, true) & 0x3fff,
      ];
  }
}

function binarySignature(bytes: Uint8Array) {
  return (
    [
      "%PDF",
      "PK",
      "GIF87a",
      "GIF89a",
      "RIFF",
      "Rar!",
      "OggS",
      "ID3",
      "FLAC",
      "8BPS",
    ].some((sig) => ascii(bytes, 0, sig)) ||
    [
      [31, 139],
      [127, 69, 76, 70],
      [55, 122, 188, 175, 39, 28],
      [208, 207, 17, 224, 161, 177, 26, 225],
    ].some((sig) => starts(bytes, sig)) ||
    ascii(bytes, 4, "ftyp")
  );
}

function csvExcerptEnd(text: string, limit: number): number {
  let quoted = false;
  let rowStart = true;
  let rows = 0;
  for (let i = 0; i < limit; i++) {
    const char = text[i];
    if (char === '"' && (quoted || rowStart)) {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && (char === "\r" || char === "\n")) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      if (++rows === 50) return Math.min(limit, i + 1);
    }
    rowStart = !quoted && (char === "," || char === "\r" || char === "\n");
  }
  return limit;
}

const fail = (message: string) => ({ ok: false as const, message });

export async function validateWorkspaceAttachments(
  files: File[],
): Promise<
  { ok: true; attachments: WorkspaceAttachment[] } | ReturnType<typeof fail>
> {
  if (files.length > WORKSPACE_ATTACHMENT_MAX_COUNT)
    return fail("Attach no more than 3 files per message.");
  if (
    files.reduce((total, file) => total + file.size, 0) >
    WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES
  )
    return fail("Attachments must total 4 MB or less.");
  const attachments: WorkspaceAttachment[] = [];
  let remainingText = 12000;
  let totalBytes = 0;
  for (const file of files) {
    const name = sanitizeAttachmentName(file.name);
    const ext =
      /\.([a-z]+)$/iu
        .exec(file.name.split(/[\\/]/u).at(-1) ?? "")?.[1]
        ?.toLowerCase() ?? "";
    const image = Object.hasOwn(imageTypes, ext) ? imageTypes[ext] : undefined;
    const textMimes = Object.hasOwn(textTypes, ext)
      ? textTypes[ext]
      : undefined;
    if (!image && !textMimes)
      return fail(
        `${name} is not supported. Attach JPEG, PNG, WebP, TXT, CSV, Markdown or JSON files.`,
      );
    const max = image
      ? WORKSPACE_ATTACHMENT_MAX_IMAGE_BYTES
      : WORKSPACE_ATTACHMENT_MAX_TEXT_BYTES;
    const sizeMessage = `${name} exceeds the ${image ? "1.5 MB image" : "256 KB text file"} limit.`;
    if (file.size > max) return fail(sizeMessage);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return fail(`${name} could not be read.`);
    }
    if (bytes.length > max) return fail(sizeMessage);
    totalBytes += bytes.length;
    if (totalBytes > WORKSPACE_ATTACHMENT_MAX_TOTAL_BYTES)
      return fail("Attachments must total 4 MB or less.");
    if (!bytes.length) return fail(`${name} is empty.`);
    const declared = file.type.toLowerCase();
    const detected = imageType(bytes);
    const metadata = { name, sizeBytes: bytes.length };
    if (image) {
      if (
        detected !== image ||
        (declared &&
          declared !== "application/octet-stream" &&
          declared !== image)
      )
        return fail(`${name} does not match its image format.`);
      const size = dimensions(bytes, image);
      if (!size || size[0] <= 0 || size[1] <= 0)
        return fail(`${name} has an unreadable image header.`);
      if (size[0] * size[1] > 40_000_000)
        return fail(`${name} exceeds the 40 megapixel image limit.`);
      attachments.push({
        ...metadata,
        kind: "image",
        mimeType: image,
        dataBase64: Buffer.from(bytes).toString("base64"),
      });
    } else {
      if (
        detected ||
        binarySignature(bytes) ||
        bytes.includes(0) ||
        (declared &&
          declared !== "application/octet-stream" &&
          !textMimes?.includes(declared))
      )
        return fail(`${name} does not match its text format.`);
      let original: string;
      try {
        original = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return fail(`${name} is not valid UTF-8 text.`);
      }
      if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(original))
        return fail(`${name} contains binary data rather than text.`);
      let end = Math.min(original.length, 6000, remainingText);
      if (ext === "csv") end = csvExcerptEnd(original, end);
      if (
        end &&
        end < original.length &&
        /[\uD800-\uDBFF]/u.test(original[end - 1]!)
      )
        end--;
      const excerpt = original.slice(0, end);
      remainingText -= excerpt.length;
      attachments.push({
        ...metadata,
        kind: "text",
        mimeType: "text/plain",
        excerpt,
        truncated: end < original.length,
      });
    }
  }
  return { ok: true, attachments };
}
