import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AiRecentRunsPanel } from "@/components/settings/ai-recent-runs-panel";

afterEach(() => {
  cleanup();
});

describe("AiRecentRunsPanel", () => {
  it("shows the latest attempts with status, category, model and duration", () => {
    render(
      <AiRecentRunsPanel
        loadError={null}
        runs={[
          {
            id: "run-1",
            started_at: "2026-12-07T20:31:31.000Z",
            completed_at: "2026-12-07T20:31:33.600Z",
            status: "failed",
            error_category: "provider_quota_exhausted",
            model: "gpt-6.1-terra",
          },
        ]}
      />,
    );

    expect(screen.getByTestId("ai-recent-runs-table")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.getByText("provider_quota_exhausted")).toBeTruthy();
    expect(screen.getByText("gpt-6.1-terra")).toBeTruthy();
    expect(screen.getByText("2.6 s")).toBeTruthy();
    expect(screen.getByText(/Europe\/London/)).toBeTruthy();
  });

  it("shows an empty state and a load error without attempt rows", () => {
    const { rerender } = render(
      <AiRecentRunsPanel loadError={null} runs={[]} />,
    );
    expect(screen.getByTestId("ai-recent-runs-empty")).toBeTruthy();

    rerender(<AiRecentRunsPanel loadError="permission denied" runs={[]} />);
    expect(screen.getByTestId("ai-recent-runs-error").textContent).toContain(
      "permission denied",
    );
    expect(screen.queryByTestId("ai-recent-runs-table")).toBeNull();
  });
});
