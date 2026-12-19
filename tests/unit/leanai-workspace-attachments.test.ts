import { readFileSync } from "node:fs";
import { File } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import {
  attachmentSummary,
  sanitizeAttachmentName,
} from "@/modules/leanai-context/workspace/attachments";
import { validateWorkspaceAttachments } from "@/modules/leanai-context/workspace/attachments-server";

vi.mock("server-only", () => ({}));
const file = (
  data: string | Uint8Array<ArrayBuffer>,
  name: string,
  type = "",
) => new File([data], name, { type }) as unknown as globalThis.File;
const image = (ext: string) =>
  new Uint8Array(
    readFileSync(`tests/fixtures/maturity-evidence/sample.${ext}`),
  );

describe("LeanAI workspace attachments", () => {
  it.each([
    ["jpg", "jpeg"],
    ["png", "png"],
    ["webp", "webp"],
  ])("accepts real %s headers", async (ext, mime) => {
    const input = image(ext);
    expect(
      await validateWorkspaceAttachments([
        file(input, `bench.${ext}`, `image/${mime}`),
      ]),
    ).toMatchObject({
      ok: true,
      attachments: [
        {
          kind: "image",
          mimeType: `image/${mime}`,
          sizeBytes: input.length,
          dataBase64: Buffer.from(input).toString("base64"),
        },
      ],
    });
  });
  it.each([
    ["txt", "text/plain"],
    ["csv", "text/csv"],
    ["md", "text/markdown"],
    ["json", "application/json"],
  ])("accepts UTF-8 %s", async (ext, mime) => {
    expect(
      await validateWorkspaceAttachments([file("héllo", `a.${ext}`, mime)]),
    ).toMatchObject({
      ok: true,
      attachments: [{ kind: "text", excerpt: "héllo", truncated: false }],
    });
  });
  it("rejects spoofed types, unsupported formats and invalid text", async () => {
    for (const input of [
      file(image("png"), "bench.jpg", "image/jpeg"),
      file(image("png"), "bench.png", "text/plain"),
      file(image("png"), "bench.txt", "text/plain"),
      file("no image", "bench.png", "image/png"),
      file("no image", "bench.txt", "image/png"),
      file("%PDF-1.7", "bench.csv", "text/csv"),
      file("PK\u0003\u0004", "bench.csv", "text/csv"),
      file(new Uint8Array([0xc3, 0x28]), "bench.csv", "text/csv"),
      file("x\0x", "bench.csv", "text/csv"),
      file("unsupported", "bench.pdf"),
    ]) {
      expect(await validateWorkspaceAttachments([input])).toMatchObject({
        ok: false,
      });
    }
  });
  it("rejects count and individual and aggregate oversize requests", async () => {
    await expect(
      validateWorkspaceAttachments(
        Array.from({ length: 4 }, () => file("a", "a.txt")),
      ),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("3 files"),
    });
    await expect(
      validateWorkspaceAttachments([file("a".repeat(256 * 1024 + 1), "a.txt")]),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("256 KB"),
    });
    await expect(
      validateWorkspaceAttachments([
        file(new Uint8Array(1.5 * 1024 * 1024 + 1), "a.png"),
      ]),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("1.5 MB"),
    });
    await expect(
      validateWorkspaceAttachments(
        Array.from({ length: 3 }, () =>
          file(new Uint8Array(1.5 * 1024 * 1024), "a.png"),
        ),
      ),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("4 MB"),
    });
  });
  it("rejects oversized or unreadable image headers", async () => {
    const bytes = image("png");
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 10000);
    view.setUint32(20, 10000);
    await expect(
      validateWorkspaceAttachments([file(bytes, "a.png")]),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("40 megapixel"),
    });
    await expect(
      validateWorkspaceAttachments([file(bytes.slice(0, 9), "a.png")]),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("unreadable"),
    });
  });
  it("bounds excerpts per file and per turn, including quoted CSV rows", async () => {
    const csv = '"first\nsecond",2\r\n'.repeat(51);
    const result = await validateWorkspaceAttachments([
      file("a".repeat(7000), "a.md"),
      file(csv, "a.csv"),
      file("b".repeat(7000), "b.txt"),
    ]);
    if (!result.ok) throw Error(result.message);
    const [a, b, c] = result.attachments;
    expect(a).toMatchObject({ truncated: true, excerpt: "a".repeat(6000) });
    const expectedCsv = '"first\nsecond",2\r\n'.repeat(50);
    expect(b).toMatchObject({ truncated: true, excerpt: expectedCsv });
    expect(c).toMatchObject({
      truncated: true,
      excerpt: "b".repeat(6000 - expectedCsv.length),
    });
  });
  it("uses safe basenames and metadata-only summaries", () => {
    expect(sanitizeAttachmentName("C:\\tmp\\path/na\nme\u202e.png")).toBe(
      "name.png",
    );
    expect(Array.from(sanitizeAttachmentName("😃".repeat(81)))).toHaveLength(
      80,
    );
    expect(
      attachmentSummary([
        { name: "C:/tmp/bench.png", mimeType: "image/png", sizeBytes: 1025 },
      ]),
    ).toBe("[Attached: bench.png (PNG, 2 KB)]");
  });
});
