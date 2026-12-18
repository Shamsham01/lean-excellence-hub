export type AiRecentRunRow = {
  id: string;
  started_at: string;
  completed_at: string | null;
  status: string;
  error_category: string | null;
  model: string;
};

const londonDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatStarted(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return londonDateTime.format(date);
}

function formatDuration(startedAt: string, completedAt: string | null): string {
  if (!completedAt) return "—";
  const started = new Date(startedAt).getTime();
  const completed = new Date(completedAt).getTime();
  if (!Number.isFinite(started) || !Number.isFinite(completed)) return "—";
  const elapsed = completed - started;
  if (elapsed < 0) return "—";
  if (elapsed < 1000) return `${elapsed} ms`;
  return `${(elapsed / 1000).toFixed(1)} s`;
}

export function AiRecentRunsPanel({
  runs,
  loadError,
}: {
  runs: AiRecentRunRow[];
  loadError: string | null;
}) {
  return (
    <section className="flex flex-col gap-3" data-testid="ai-recent-runs-panel">
      <div className="flex flex-col gap-1">
        <h2 className="typography-section-title">Recent LeanAI attempts</h2>
        <p className="text-sm text-muted-foreground">
          Latest ten attempts your access can read in this organisation. Times
          are Europe/London. Duration runs from start to completion.
        </p>
      </div>
      {loadError ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="ai-recent-runs-error"
        >
          Recent attempts could not be loaded ({loadError}).
        </p>
      ) : runs.length === 0 ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="ai-recent-runs-empty"
        >
          No LeanAI attempts are visible yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table
            className="min-w-full text-sm"
            data-testid="ai-recent-runs-table"
          >
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Started</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Error category</th>
                <th className="px-3 py-2 font-medium">Model</th>
                <th className="px-3 py-2 font-medium">Duration</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-t border-border">
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                    {formatStarted(run.started_at)}
                  </td>
                  <td className="px-3 py-2">{run.status}</td>
                  <td className="px-3 py-2 font-mono text-xs">
                    {run.error_category ?? "—"}
                  </td>
                  <td className="px-3 py-2">{run.model}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {formatDuration(run.started_at, run.completed_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
