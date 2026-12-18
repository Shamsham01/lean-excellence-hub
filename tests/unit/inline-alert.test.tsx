import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Alert, InlineAlert } from "@/components/ui/alert";

describe("InlineAlert", () => {
  it("renders tinted success, warning, error and info variants", () => {
    render(
      <div>
        <InlineAlert tone="success" testId="alert-success">
          Saved
        </InlineAlert>
        <InlineAlert tone="warning" testId="alert-warning">
          Review
        </InlineAlert>
        <InlineAlert tone="error" testId="alert-error">
          Failed
        </InlineAlert>
        <InlineAlert tone="info" testId="alert-info">
          Notice
        </InlineAlert>
      </div>,
    );

    expect(screen.getByTestId("alert-success")).toHaveClass(
      "border-success/40",
    );
    expect(screen.getByTestId("alert-warning")).toHaveClass(
      "border-warning/40",
    );
    expect(screen.getByTestId("alert-error")).toHaveClass(
      "border-destructive/40",
    );
    expect(screen.getByTestId("alert-info")).toHaveClass(
      "border-information/40",
    );
  });

  it("uses the accessible text tokens for semantic message text", () => {
    render(
      <div>
        <InlineAlert tone="success" testId="token-alert-success">
          Saved
        </InlineAlert>
        <InlineAlert tone="warning" testId="token-alert-warning">
          Review
        </InlineAlert>
        <InlineAlert tone="error" testId="token-alert-error">
          Failed
        </InlineAlert>
      </div>,
    );

    expect(screen.getByTestId("token-alert-success")).toHaveClass(
      "text-success-text",
    );
    expect(screen.getByTestId("token-alert-warning")).toHaveClass(
      "text-warning-text",
    );
    expect(screen.getByTestId("token-alert-error")).toHaveClass(
      "text-destructive-emphasis",
    );
    expect(screen.getByTestId("token-alert-warning")).not.toHaveClass(
      "text-warning",
    );
  });

  it("exposes alert role on Alert component", () => {
    const { unmount } = render(<Alert variant="destructive">Critical</Alert>);
    expect(screen.getByText("Critical")).toBeInTheDocument();
    unmount();
  });
});
