const COST_CAP_DATABASE_MESSAGE =
  "leanai credit allowance exceeded for this period";

export const LEANAI_COST_CAP_MESSAGE =
  "LeanAI has reached this billing period's AI usage limit for your organisation. It will be available again when the next period starts. You can keep working manually in Lean Excellence Hub.";

export function isLeanAiCostCapError(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error !== null && typeof error === "object" && "message" in error
        ? error.message
        : undefined;
  return (
    typeof message === "string" &&
    message.trim().toLowerCase() === COST_CAP_DATABASE_MESSAGE
  );
}

export function leanAiCostCapDenial(error: unknown) {
  return isLeanAiCostCapError(error)
    ? {
        ok: false as const,
        reason: "usage_limit" as const,
        message: LEANAI_COST_CAP_MESSAGE,
      }
    : null;
}
