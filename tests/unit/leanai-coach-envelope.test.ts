import { describe, expect, it } from "vitest";

import {
  fallbackCoachEnvelope,
  parseCoachEnvelope,
} from "@/platform/ai/coach-envelope";

describe("parseCoachEnvelope", () => {
  it("keeps an in-app next step and bounded follow-ups", () => {
    const envelope = parseCoachEnvelope({
      message: "Publish a Maturity Framework.",
      next_step_label: "Open Maturity Frameworks",
      next_step_route: "/platform/maturity/models",
      permission_note: "",
      follow_up_prompts: ["What should the first version include?", ""],
    });

    expect(envelope.suggested_next_step).toEqual({
      label: "Open Maturity Frameworks",
      route: "/platform/maturity/models",
    });
    expect(envelope.follow_up_prompts).toEqual([
      "What should the first version include?",
    ]);
    expect(envelope.permission_note).toBeNull();
  });

  it("rejects external routes from untrusted model output", () => {
    const envelope = parseCoachEnvelope({
      message: "Go elsewhere.",
      next_step_label: "Leave",
      next_step_route: "https://evil.example",
      permission_note: "  ",
      follow_up_prompts: [],
    });
    expect(envelope.suggested_next_step).toBeNull();
  });

  it("rejects protocol-relative, backslash, and control-character routes", () => {
    for (const route of [
      "//evil.example",
      "/platform\\admin",
      "/platform/\u0000setup",
    ]) {
      const envelope = parseCoachEnvelope({
        message: "Open this next.",
        next_step_label: "Continue",
        next_step_route: route,
        permission_note: "",
        follow_up_prompts: [],
      });
      expect(envelope.suggested_next_step).toBeNull();
    }
  });

  it("accepts one bounded display-only proposal only on workspace turns", () => {
    const input = {
      message: "A draft for you.",
      proposal: {
        title: "  Proposed \u202e agenda  ",
        target: "Tier 1 meeting",
        rows: [
          { label: "Owner", value: "Team lead", before: null },
          { label: "Duration", value: "15 min", before: "30 min" },
        ],
        why: "Keep the meeting focused.",
      },
    };
    expect(parseCoachEnvelope(input).proposal).toBeUndefined();
    expect(
      parseCoachEnvelope(input, { workspaceDrafts: true }).proposal,
    ).toEqual({
      title: "Proposed  agenda",
      target: "Tier 1 meeting",
      rows: [
        { label: "Owner", value: "Team lead" },
        { label: "Duration", value: "15 min", before: "30 min" },
      ],
      why: "Keep the meeting focused.",
    });
  });

  it("rejects oversized or malformed drafts but keeps the answer", () => {
    const draft = {
      title: "Draft",
      target: "Tier 1",
      rows: [{ label: "Owner", value: "Lead", before: null }],
      why: "Clarify ownership.",
    };
    for (const proposal of [
      { ...draft, title: "x".repeat(121) },
      { ...draft, rows: Array(9).fill(draft.rows[0]) },
      { ...draft, rows: [{ label: "Owner", value: "Lead", extra: "write" }] },
      { ...draft, why: " " },
    ]) {
      expect(
        parseCoachEnvelope(
          { message: "Here is some help.", proposal },
          {
            workspaceDrafts: true,
          },
        ),
      ).toMatchObject({ message: "Here is some help." });
      expect(
        parseCoachEnvelope(
          { message: "Answer", proposal },
          {
            workspaceDrafts: true,
          },
        ).proposal,
      ).toBeUndefined();
    }
  });

  it("keeps a typed setup proposal only on the dedicated workspace envelope", () => {
    const record_proposal = {
      type: "five_s_quick_start.publish",
      suggestion: null,
      action: null,
      unit: null,
      setup: {
        names: null,
        name: null,
        review_target_days: null,
        threshold_percent: 85,
        areas: ["Packing"],
      },
      why: "Start with the canonical standard.",
    };
    const input = { message: "Review this starter.", record_proposal };
    expect(parseCoachEnvelope(input).record_proposal).toBeUndefined();
    expect(
      parseCoachEnvelope(input, { workspaceDrafts: true }).record_proposal,
    ).toEqual(record_proposal);
    expect(
      parseCoachEnvelope(
        {
          ...input,
          record_proposal: {
            ...record_proposal,
            setup: { ...record_proposal.setup, unit_ids: ["model-id"] },
          },
        },
        { workspaceDrafts: true },
      ).record_proposal,
    ).toBeUndefined();
  });

  it("falls back to a safe empty envelope", () => {
    expect(fallbackCoachEnvelope("").message).toMatch(/could not complete/i);
  });
});
