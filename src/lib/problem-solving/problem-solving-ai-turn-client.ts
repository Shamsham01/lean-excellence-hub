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

/**
 * Returned when the caller aborted the wait (e.g. the panel unmounted). The
 * turn keeps its idempotency key; callers should drop the result silently.
 */
export const PROBLEM_SOLVING_TURN_WAIT_ABORTED = "__leanai_turn_wait_aborted__";

export type TurnWaitOptions = {
  /** When the turn was first sent (ms epoch). Defaults to now. */
  startedAt?: number;
  capMs?: number;
  delaysMs?: readonly number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Run the first check without waiting (e.g. a user-pressed Retry). That first
   * check always runs, even when the cap has already passed.
   */
  checkImmediately?: boolean;
  /** Stops polling (no further checks) once aborted, e.g. on unmount. */
  signal?: AbortSignal | undefined;
};

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function reconcileWithinWait<T>(
  reconcile: () => Promise<ActionResult<T>>,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<ActionResult<T>> {
  if (signal?.aborted) {
    return Promise.resolve({ error: PROBLEM_SOLVING_TURN_WAIT_ABORTED });
  }

  // A Server Action already in flight cannot be cancelled by its caller.
  // Drop its result and stop waiting at unmount or the original deadline.
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    function onAbort() {
      cleanup();
      resolve({ error: PROBLEM_SOLVING_TURN_WAIT_ABORTED });
    }
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            cleanup();
            resolve({ error: AI_TURN_STILL_WORKING_MESSAGE });
          }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() =>
        signal?.aborted
          ? { error: PROBLEM_SOLVING_TURN_WAIT_ABORTED }
          : reconcile(),
      )
      .then(
        (result) => {
          cleanup();
          resolve(result);
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );
  });
}

/**
 * Re-collect an in-flight turn by idempotency key until it settles or the cap
 * passes. `reconcile` must never call the provider, so this cannot create a
 * second ai_run or a second bill. It is not strictly read-only: each check may
 * settle the caller's own abandoned `running` rows older than the 65s stale
 * window (AI_STALE_RUN_AFTER_MS) via `fail_ai_run`.
 */
export async function waitForProblemSolvingTurn<T>(
  reconcile: () => Promise<ActionResult<T>>,
  options: TurnWaitOptions = {},
): Promise<ActionResult<T>> {
  const now = options.now ?? Date.now;
  const capMs = options.capMs ?? PROBLEM_SOLVING_TURN_WAIT_CAP_MS;
  const delays = options.delaysMs ?? PROBLEM_SOLVING_TURN_POLL_DELAYS_MS;
  const sleep =
    options.sleep ?? ((ms: number) => abortableSleep(ms, options.signal));
  const startedAt = options.startedAt ?? now();
  const aborted = () => options.signal?.aborted === true;

  for (let attempt = 0; ; attempt += 1) {
    if (aborted()) return { error: PROBLEM_SOLVING_TURN_WAIT_ABORTED };
    const immediate = attempt === 0 && options.checkImmediately === true;
    const delay = immediate
      ? 0
      : (delays[Math.min(attempt, delays.length - 1)] ?? 2_000);
    if (!immediate && now() + delay - startedAt > capMs) {
      return { error: AI_TURN_STILL_WORKING_MESSAGE };
    }
    if (delay > 0) await sleep(delay);
    if (aborted()) return { error: PROBLEM_SOLVING_TURN_WAIT_ABORTED };
    const remaining = startedAt + capMs - now();
    if (!immediate && remaining <= 0) {
      return { error: AI_TURN_STILL_WORKING_MESSAGE };
    }
    let result: ActionResult<T>;
    try {
      result = await reconcileWithinWait(
        reconcile,
        options.signal,
        remaining > 0 ? remaining : undefined,
      );
    } catch {
      // Transport blip on a check: keep waiting within the cap.
      continue;
    }
    if (aborted()) return { error: PROBLEM_SOLVING_TURN_WAIT_ABORTED };
    if (result.error === AI_TURN_STILL_WORKING_MESSAGE) return result;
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
  const aborted = () => input.wait?.signal?.aborted;
  const abortedResult = { error: PROBLEM_SOLVING_TURN_WAIT_ABORTED };
  if (aborted()) return abortedResult;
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
    if (aborted()) return abortedResult;
    if (result.error) {
      return settle({
        error: normalizeProblemSolvingTurnFailure(result.error),
      });
    }
    return settle(result);
  } catch (error) {
    if (aborted()) return abortedResult;
    const raw =
      error instanceof Error
        ? error.message
        : "Lean AI could not complete this turn.";
    const display = normalizeProblemSolvingTurnFailure(raw);
    if (input.reconcile && shouldRetainProblemSolvingTurnKey(raw)) {
      try {
        const remaining =
          startedAt +
          (input.wait?.capMs ?? PROBLEM_SOLVING_TURN_WAIT_CAP_MS) -
          (input.wait?.now ?? Date.now)();
        if (remaining <= 0) return { error: AI_TURN_STILL_WORKING_MESSAGE };
        const reconciled = await reconcileWithinWait(
          input.reconcile,
          input.wait?.signal,
          remaining,
        );
        if (aborted()) return abortedResult;
        if (reconciled.error === AI_TURN_STILL_WORKING_MESSAGE)
          return reconciled;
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
