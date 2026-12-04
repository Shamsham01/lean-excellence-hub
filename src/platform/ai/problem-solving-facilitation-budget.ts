/** ATL-35 stopgap. Leave the host deadline and other workflows unchanged. */
export const FACILITATION_WALL_CLOCK_MS = 35_000;
export const FACILITATION_MAX_TOOL_CALLS = 3;
export const FACILITATION_MAX_PROVIDER_HOPS = 3;
export const STAGE_DRAFT_MAX_READ_CALLS = 2;

export function stageDraftToolBudget(maxCalls: number) {
  // At the default six total calls, allow two reads and reserve four writes.
  // Lower configured limits still leave at least one proposal slot.
  const reads = Math.min(STAGE_DRAFT_MAX_READ_CALLS, Math.max(0, maxCalls - 1));
  return { reads, proposals: maxCalls - reads };
}

const HISTORY_MESSAGES = 6; // Up to three recent user/assistant exchanges.
const HISTORY_FIELD_CHARS = 800;
const TOOL_RESULT_CHARS = 1_200;

type Message = { role: "user" | "assistant"; content: string };

export function compactFacilitationHistory(history: Message[]): Message[] {
  return history.slice(-HISTORY_MESSAGES).map(({ role, content }) => ({
    role,
    content: clip(content, HISTORY_FIELD_CHARS),
  }));
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function normalized(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** Keep missing details and IDs; do not echo entire strings already in the brief. */
export function compactFacilitationToolResult(
  result: Record<string, unknown>,
  brief: string | null | undefined,
): string {
  const covered = brief ? normalized(brief) : "";
  const serialized = JSON.stringify(result, (_key, value: unknown) => {
    if (typeof value !== "string") return value;
    const text = normalized(value);
    // UUIDs/opaque IDs still ground proposals and citations.
    if (text.length >= 16 && /\s/.test(text) && covered.includes(text)) {
      return "(already in the case brief)";
    }
    return clip(value, HISTORY_FIELD_CHARS);
  });
  return clip(serialized, TOOL_RESULT_CHARS);
}

export function facilitationInputMetrics(
  systemPrompt: string,
  messages: Message[],
  tools: Array<Record<string, unknown>>,
) {
  // An estimate, not billable tokens. Count tool schemas but not the fixed
  // provider-specific response schema or message framing.
  const inputChars =
    systemPrompt.length +
    messages.reduce((chars, message) => chars + message.content.length, 0) +
    JSON.stringify(tools).length;
  return {
    input_chars: inputChars,
    input_tokens_estimate: Math.ceil(inputChars / 4),
    tool_schema_count: tools.length,
  };
}
