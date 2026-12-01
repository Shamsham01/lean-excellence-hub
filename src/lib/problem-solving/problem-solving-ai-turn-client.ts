import {
  AI_TURN_STILL_WORKING_MESSAGE,
  isProblemSolvingTurnInProgressMessage,
  problemSolvingClientTurnError,
  retainProblemSolvingTurnKey,
} from "@/platform/ai/ai-turn-messages";

type ActionResult<T> = { error?: string; ok?: true; data?: T };

/**
 * Total time the client keeps re-collecting an in-flight turn, measured from
 * when the turn was sent. Comfortably above the ADR-0019 45s server budget and
 * the 60s host limit, so a live turn always lands before we give up.
 */
export const PROBLEM_SOLVING_TURN_WAIT_CAP_MS = 75_000;

/** Backoff between re-collect checks; the last value repeats. */
export const PROBLEM_SOLVING_TURN_POLL_DELAYS_MS = [
  1_500, 2_000, 3_000, 4_000, 5_000,
] as const;

export function normalizeProblemSolvingTurnFailure(message: string): string {
  return problemSolvingClientTurnError(message);
}

export function shouldRetainProblemSolvingTurnKey(message: string): boolean {
  return retainProblemSolvingTurnKey(message);
}

/** A result that means the same idempotent turn is still running server-side. */
export function isProblemSolvingTurnPending(
  result: ActionResult<unknown>,
): boolean {
  if (result.error) {
    return isProblemSolvingTurnInProgressMessage(result.error);
  }
  const data = result.data;
  return (
    data !== null &&
    typeof data === "object" &&
    (data as { state?: unknown }).state === "in_progress"
  );
}

export type TurnWaitOptions = {
  /** When the turn was first sent (ms epoch). Defaults to now. */
  startedAt?: number;
  capMs?: number;
  delaysMs?: readonly number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Run the first check without waiting (e.g. a user-pressed Retry). */
  checkImmediately?: boolean;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Re-collect an in-flight turn by idempotency key until it settles or the cap
 * passes. `reconcile` must be read-only (it never calls the provider), so this
 * cannot create a second ai_run or a second bill.
 */
export async function waitForProblemSolvingTurn<T>(
  reconcile: () => Promise<ActionResult<T>>,
  options: TurnWaitOptions = {},
): Promise<ActionResult<T>> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const capMs = options.capMs ?? PROBLEM_SOLVING_TURN_WAIT_CAP_MS;
  const delays = options.delaysMs ?? PROBLEM_SOLVING_TURN_POLL_DELAYS_MS;
  const startedAt = options.startedAt ?? now();

  for (let attempt = 0; ; attempt += 1) {
    const delay =
      attempt === 0 && options.checkImmediately
        ? 0
        : (delays[Math.min(attempt, delays.length - 1)] ?? 2_000);
    if (now() + delay - startedAt > capMs) {
      return { error: AI_TURN_STILL_WORKING_MESSAGE };
    }
    if (delay > 0) await sleep(delay);
    let result: ActionResult<T>;
    try {
      result = await reconcile();
    } catch {
      // Transport blip on a read-only check: keep waiting within the cap.
      continue;
    }
    if (!isProblemSolvingTurnPending(result)) {
      return result.error
        ? { error: normalizeProblemSolvingTurnFailure(result.error) }
        : result;
    }
  }
}

/**
 * Wrap a server-action call so Next.js / proxy transport failures surface as
 * user-facing Lean AI recovery copy instead of the generic RSC error string.
 * When the turn is still running server-side, keep re-collecting the same
 * idempotent turn (no new provider call) until it settles or the cap passes.
 */
export async function invokeProblemSolvingTurnAction<
  TInvoke,
  TReconcile = TInvoke,
>(input: {
  invoke: () => Promise<ActionResult<TInvoke>>;
  reconcile?: () => Promise<ActionResult<TReconcile>>;
  wait?: TurnWaitOptions;
}): Promise<ActionResult<TInvoke | TReconcile>> {
  const startedAt = input.wait?.startedAt ?? (input.wait?.now ?? Date.now)();
  const settle = async (
    result: ActionResult<TInvoke | TReconcile>,
  ): Promise<ActionResult<TInvoke | TReconcile>> => {
    if (input.reconcile && isProblemSolvingTurnPending(result)) {
      return waitForProblemSolvingTurn<TInvoke | TReconcile>(input.reconcile, {
        ...input.wait,
        startedAt,
      });
    }
    return result;
  };

  try {
    const result = await input.invoke();
    if (result.error) {
      return settle({
        error: normalizeProblemSolvingTurnFailure(result.error),
      });
    }
    return settle(result);
  } catch (error) {
    const raw =
      error instanceof Error
        ? error.message
        : "Lean AI could not complete this turn.";
    const display = normalizeProblemSolvingTurnFailure(raw);
    if (input.reconcile && shouldRetainProblemSolvingTurnKey(raw)) {
      try {
        const reconciled = await input.reconcile();
        if (isProblemSolvingTurnPending(reconciled)) {
          return settle(reconciled);
        }
        if (reconciled.ok && reconciled.data) {
          return reconciled;
        }
        if (reconciled.error) {
          return {
            error: normalizeProblemSolvingTurnFailure(reconciled.error),
          };
        }
      } catch {
        // Fall through to the mapped transport error.
      }
    }
    return { error: display };
  }
}
