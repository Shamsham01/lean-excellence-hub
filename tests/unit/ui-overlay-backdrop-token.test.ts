import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

function block(css: string, selector: string): string {
  const start = css.indexOf(selector + " {");
  expect(start, selector + " block").toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

function backdropLightness(decls: string): number {
  const match = decls.match(
    /--backdrop:\s*oklch\(\s*([\d.]+)\s+[\d.]+\s+[\d.]+\s*\/\s*([\d.]+)\s*\)/,
  );
  expect(match, "--backdrop declared as oklch with alpha").not.toBeNull();
  const alpha = Number(match![2]);
  expect(alpha).toBeGreaterThan(0.2);
  expect(alpha).toBeLessThan(1);
  return Number(match![1]);
}

describe("modal and sheet backdrop token", () => {
  const css = read("src/app/globals.css");

  it("defines a dark scrim in both light and dark themes", () => {
    expect(backdropLightness(block(css, ":root"))).toBeLessThan(0.4);
    // Dark mode previously used bg-foreground/*, which is near-white there and hazed the page.
    expect(backdropLightness(block(css, ".dark"))).toBeLessThan(0.4);
    expect(block(css, "@theme inline")).toContain(
      "--color-backdrop: var(--backdrop);",
    );
  });

  it.each(["src/components/ui/dialog.tsx", "src/components/ui/sheet.tsx"])(
    "%s overlay uses the backdrop token, not the foreground colour",
    (file) => {
      const overlay = read(file).match(/Overlay className="([^"]+)"/);
      expect(overlay).not.toBeNull();
      expect(overlay![1]).toContain("bg-backdrop");
      expect(overlay![1]).not.toMatch(/bg-foreground\//);
    },
  );
});
