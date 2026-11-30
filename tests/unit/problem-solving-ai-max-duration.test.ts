import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

describe("Problem Solving AI maxDuration", () => {
  it("exports maxDuration = 60 from the case route, not the use-server actions module", () => {
    const actions = readFileSync(
      resolve(
        process.cwd(),
        "src/app/(platform)/platform/problem-solving/ai/actions.ts",
      ),
      "utf8",
    );
    const page = readFileSync(
      resolve(
        process.cwd(),
        "src/app/(platform)/platform/problem-solving/[caseId]/page.tsx",
      ),
      "utf8",
    );
    expect(actions).not.toMatch(/export const maxDuration/);
    expect(page).toMatch(/export const maxDuration = 60;/);
  });
});
