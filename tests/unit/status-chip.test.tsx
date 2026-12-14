import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusChip, statusChipToneClass } from "@/components/ui/status-chip";

describe("StatusChip", () => {
  it("uses the accessible text tokens for semantic tones, not the raw fill hue", () => {
    expect(statusChipToneClass.success).toContain("text-success-text");
    expect(statusChipToneClass.warning).toContain("text-warning-text");
    expect(statusChipToneClass.critical).toContain("text-destructive-emphasis");
    for (const tone of ["success", "warning", "critical"] as const) {
      expect(statusChipToneClass[tone]).not.toMatch(
        /\btext-(success|warning|destructive)(\s|$)/,
      );
    }
  });

  it("keeps the semantic hue for the wash and border", () => {
    expect(statusChipToneClass.success).toContain("bg-success/10");
    expect(statusChipToneClass.warning).toContain("border-warning/25");
    expect(statusChipToneClass.critical).toContain("bg-destructive/10");
  });

  it("renders the tone classes and defaults to neutral", () => {
    render(
      <>
        <StatusChip tone="warning">At risk</StatusChip>
        <StatusChip>Draft</StatusChip>
      </>,
    );
    expect(screen.getByText("At risk").className).toContain(
      "text-warning-text",
    );
    expect(screen.getByText("Draft").className).toContain(
      "text-muted-foreground",
    );
  });
});
