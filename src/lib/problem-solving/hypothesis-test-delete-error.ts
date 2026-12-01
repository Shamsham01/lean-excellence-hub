/**
 * Maps a delete_hypothesis_test RPC failure to a message a facilitator can act
 * on. Supabase RPC errors are plain objects (not Error instances), so callers
 * must not rely on `instanceof Error` to read the database message.
 */
export const HYPOTHESIS_TEST_DELETE_FALLBACK_MESSAGE =
  "Hypothesis test delete failed";

type RpcErrorLike = { message?: unknown; code?: unknown };

function readRpcError(error: unknown): { message: string; code: string } {
  if (error && typeof error === "object") {
    const candidate = error as RpcErrorLike;
    return {
      message: typeof candidate.message === "string" ? candidate.message : "",
      code: typeof candidate.code === "string" ? candidate.code : "",
    };
  }
  if (typeof error === "string") return { message: error, code: "" };
  return { message: "", code: "" };
}

export function hypothesisTestDeleteErrorMessage(error: unknown): string {
  const { message, code } = readRpcError(error);
  const text = message.toLowerCase();

  if (text.includes("linked evidence or leanai source references")) {
    return "This test has linked evidence or is cited by LeanAI, so it can't be deleted. Remove the evidence link first.";
  }
  if (text.includes("only pending hypothesis tests can be deleted")) {
    return "Only pending tests can be deleted. This test already has a result.";
  }
  if (text.includes("terminal state")) {
    return "This hypothesis is already verified, rejected or superseded, so its tests can't be deleted.";
  }
  if (text.includes("case is closed")) {
    return "This case is closed, so its tests can't be changed.";
  }
  if (code === "42501" || text.includes("not authorised")) {
    return "You don't have permission to delete this test, or it no longer exists. Refresh the page and try again.";
  }
  // Unknown failures never echo the raw database text to the browser; the
  // server action logs the detail instead.
  return HYPOTHESIS_TEST_DELETE_FALLBACK_MESSAGE;
}

/** Code and message for server-side logging only (never shown to users). */
export function hypothesisTestDeleteErrorDetail(error: unknown): {
  code: string;
  message: string;
} {
  return readRpcError(error);
}
