import {
  formatLeanAiAllowanceGbp,
  leanAiAllowanceStatus,
} from "@/modules/billing/leanai-credit-policy";

export type AiCreditPeriodSummary = {
  period_start: string;
  period_end: string;
  allowance_credits: number;
  reserved_credits: number;
  consumed_credits: number;
  remaining_credits: number;
  enforcement_enabled: boolean;
};

export function AiCreditPeriodPanel({
  summary,
  loadError,
}: {
  summary: AiCreditPeriodSummary | null;
  loadError: string | null;
}) {
  if (loadError) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="ai-credit-load-error"
      >
        LeanAI allowance is temporarily unavailable.
      </p>
    );
  }

  if (!summary) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="ai-credit-empty"
      >
        No LeanAI allowance period has been allocated yet.
      </p>
    );
  }

  const status = leanAiAllowanceStatus(
    summary.allowance_credits,
    summary.consumed_credits,
  );
  const periodEnd = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(summary.period_end));

  return (
    <div
      className="rounded-md border border-border p-4 text-sm"
      data-testid="ai-credit-period-panel"
    >
      <p className="font-medium text-foreground">
        Organisation LeanAI allowance
      </p>
      <p className="mt-1 text-muted-foreground">
        Pooled monthly allowance, not an extra charge. Resets {periodEnd} UTC.
      </p>
      <p className="mt-1 font-medium text-foreground">
        {status === "reached"
          ? "Usage limit reached"
          : "Usage limit not reached"}
      </p>
      <dl className="mt-3 grid gap-2 sm:grid-cols-2">
        {[
          ["Allowance", summary.allowance_credits],
          ["Used", summary.consumed_credits],
          ["Remaining", summary.remaining_credits],
          ["Reserved for in-progress requests", summary.reserved_credits],
        ].map(([label, credits]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono tabular-nums">
              {formatLeanAiAllowanceGbp(Number(credits), 2)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
