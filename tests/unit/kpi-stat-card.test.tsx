import { render, screen, within } from "@testing-library/react";
import { ClipboardList } from "lucide-react";
import { describe, expect, it } from "vitest";

import {
  KpiStatCard,
  trendToneClass,
} from "@/components/platform/kpi-stat-card";
import { KpiStatGrid } from "@/components/platform/kpi-stat-grid";

describe("KpiStatCard", () => {
  it("applies destructive tone for lower-is-better KPIs with a positive value", () => {
    render(
      <KpiStatCard
        label="Overdue"
        value={3}
        icon={ClipboardList}
        polarity="lower-is-better"
        testId="kpi-overdue"
      />,
    );
    const value = screen.getByTestId("kpi-overdue-value");
    expect(value.className).toContain("text-destructive-emphasis");
    expect(value.className).not.toContain("text-success");
    expect(screen.getByText("Overdue", { selector: "p" })).toBeTruthy();
  });

  it("applies emerald tone for higher-is-better KPIs with a positive value", () => {
    render(
      <KpiStatCard
        label="Completed"
        value={2}
        icon={ClipboardList}
        polarity="higher-is-better"
        testId="kpi-completed"
      />,
    );
    const value = screen.getByTestId("kpi-completed-value");
    expect(value.className).toContain("text-success-text");
  });

  it("colours the trend arrow by KPI polarity", () => {
    expect(trendToneClass("up", "higher-is-better")).toBe("text-success-text");
    expect(trendToneClass("down", "higher-is-better")).toBe(
      "text-destructive-emphasis",
    );
    expect(trendToneClass("up", "lower-is-better")).toBe(
      "text-destructive-emphasis",
    );
    expect(trendToneClass("down", "lower-is-better")).toBe("text-success-text");
    expect(trendToneClass("up", "neutral")).toBe("text-muted-foreground");
    expect(trendToneClass("down", "neutral")).toBe("text-muted-foreground");
    expect(trendToneClass("flat", "higher-is-better")).toBe(
      "text-muted-foreground",
    );
  });

  it("does not colour a rising neutral KPI as good", () => {
    const { container } = render(
      <KpiStatCard
        label="Opened"
        value={4}
        icon={ClipboardList}
        trend={{ current: 4, previous: 2, percent: 100, direction: "up" }}
        testId="kpi-opened"
      />,
    );
    const trend = within(container).getByText("vs prior period").parentElement;
    expect(trend?.className).toContain("text-muted-foreground");
    expect(trend?.className).not.toContain("text-success");
  });

  it("marks a rising lower-is-better KPI as needing attention", () => {
    const { container } = render(
      <KpiStatCard
        label="Overdue"
        value={5}
        icon={ClipboardList}
        polarity="lower-is-better"
        trend={{ current: 5, previous: 2, percent: 150, direction: "up" }}
        testId="kpi-overdue-trend"
      />,
    );
    const trend = within(container).getByText("vs prior period").parentElement;
    expect(trend?.className).toContain("text-destructive-emphasis");
  });

  it("uses responsive columns when tileCount is set", () => {
    const { container } = render(
      <KpiStatGrid tileCount={4}>
        <KpiStatCard label="A" value={1} icon={ClipboardList} />
        <KpiStatCard label="B" value={2} icon={ClipboardList} />
      </KpiStatGrid>,
    );
    const grid = container.querySelector('[data-testid="kpi-stat-grid"]');
    expect(grid?.className).toContain("grid-cols-1");
    expect(grid?.className).toContain("sm:grid-cols-2");
    expect(grid?.getAttribute("style")).toContain("--kpi-tile-count");
  });
});
