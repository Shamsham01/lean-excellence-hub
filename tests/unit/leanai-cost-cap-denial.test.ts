import { describe, expect, it } from "vitest";
import {
  LEANAI_COST_CAP_MESSAGE,
  leanAiCostCapDenial,
} from "@/modules/billing/leanai-cost-cap-denial";

describe("LeanAI hard cap denial", () => {
  const message = "leanai credit allowance exceeded for this period";

  it.each([message, new Error(message), { message, code: "42501" }])(
    "maps the database signal to the same safe response (%j)",
    (error) => {
      expect(leanAiCostCapDenial(error)).toEqual({
        ok: false,
        reason: "usage_limit",
        message: LEANAI_COST_CAP_MESSAGE,
      });
    },
  );

  it.each([null, {}, { message: "not authorised", code: "42501" }])(
    "does not turn ordinary errors into cap denials (%j)",
    (error) => expect(leanAiCostCapDenial(error)).toBeNull(),
  );
});
