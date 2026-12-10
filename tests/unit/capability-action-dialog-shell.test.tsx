import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCapabilityAction } from "@/app/(platform)/platform/training/actions";
import { CapabilityActionDialog } from "@/components/people/capability-action-dialog";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("@/app/(platform)/platform/training/actions", () => ({
  createCapabilityAction: vi.fn(),
}));

function mockViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: mobile && query.includes("max-width: 639px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function Harness(
  props: Partial<React.ComponentProps<typeof CapabilityActionDialog>>,
) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="harness-open">{open ? "open" : "closed"}</span>
      <CapabilityActionDialog
        open={open}
        onOpenChange={setOpen}
        membershipId="member-1"
        displayName="Sam"
        gapType="training_gap"
        courseId="course-1"
        defaultTitle="Complete forklift refresher"
        {...props}
      />
    </>
  );
}

describe("CapabilityActionDialog shared shell", () => {
  beforeEach(() => {
    mockViewport(false);
    vi.mocked(createCapabilityAction).mockResolvedValue(
      {} as Awaited<ReturnType<typeof createCapabilityAction>>,
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders in the responsive form shell with the standard title and CTA", async () => {
    render(<Harness />);
    const shell = await screen.findByTestId("capability-action-dialog");
    expect(shell).toHaveAttribute("role", "dialog");
    expect(
      screen.getByRole("dialog", { name: "Create action" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("capability-action-title")).toHaveValue(
      "Complete forklift refresher",
    );
    expect(screen.getByTestId("capability-action-create")).toHaveTextContent(
      "Create action",
    );
  });

  it("uses the bottom sheet on phone-width viewports", async () => {
    mockViewport(true);
    render(<Harness />);
    const shell = await screen.findByTestId("capability-action-dialog");
    await waitFor(() => expect(shell.className).toMatch(/max-h-\[min\(90dvh/));
  });

  it("closes without a prompt when only the default title is present", async () => {
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("asks before discarding a dirty draft", async () => {
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Book the next session" },
    });
    fireEvent.keyDown(screen.getByLabelText("Description"), {
      key: "Escape",
    });
    expect(
      await screen.findByTestId("form-dialog-discard-dialog"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
    fireEvent.click(screen.getByTestId("capability-action-discard-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createCapabilityAction).not.toHaveBeenCalled();
  });

  it("closes on Cancel without a prompt when only the default title is present", async () => {
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.click(screen.getByTestId("capability-action-cancel"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it.each([false, true])(
    "asks before Cancel discards a dirty draft (phone sheet: %s)",
    async (mobile) => {
      mockViewport(mobile);
      render(<Harness />);
      await screen.findByTestId("capability-action-dialog");
      fireEvent.change(screen.getByLabelText("Title"), {
        target: { value: "Refresher with a buddy" },
      });
      fireEvent.click(screen.getByTestId("capability-action-cancel"));
      expect(
        await screen.findByTestId("form-dialog-discard-dialog"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
      expect(screen.getByLabelText("Title")).toHaveValue(
        "Refresher with a buddy",
      );
      fireEvent.click(screen.getByTestId("capability-action-discard-confirm"));
      await waitFor(() =>
        expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
      );
      expect(createCapabilityAction).not.toHaveBeenCalled();
    },
  );

  it("asks before discarding when the prefilled title is cleared", async () => {
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "" } });
    fireEvent.keyDown(screen.getByLabelText("Title"), { key: "Escape" });
    expect(
      await screen.findByTestId("form-dialog-discard-dialog"),
    ).toBeInTheDocument();
  });

  it("creates the capability action with the gap context and refreshes", async () => {
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "  Book the next session  " },
    });
    fireEvent.submit(screen.getByTestId("capability-action-form"));
    await waitFor(() =>
      expect(screen.getByTestId("harness-open")).toHaveTextContent("closed"),
    );
    expect(createCapabilityAction).toHaveBeenCalledTimes(1);
    expect(createCapabilityAction).toHaveBeenCalledWith({
      title: "Complete forklift refresher",
      gapType: "training_gap",
      membershipId: "member-1",
      courseId: "course-1",
      description: "Book the next session",
    });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId("form-dialog-discard-dialog")).toBeNull();
  });

  it("keeps the dialog open and shows the server error", async () => {
    vi.mocked(createCapabilityAction).mockResolvedValue({
      error: "Not allowed",
    } as Awaited<ReturnType<typeof createCapabilityAction>>);
    render(<Harness />);
    await screen.findByTestId("capability-action-dialog");
    fireEvent.submit(screen.getByTestId("capability-action-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed");
    expect(screen.getByTestId("harness-open")).toHaveTextContent("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("starts a reopened dialog from the current gap's default title", async () => {
    const onOpenChange = vi.fn();
    const base = {
      onOpenChange,
      membershipId: "member-1",
      displayName: "Sam",
      gapType: "skill_gap" as const,
      skillId: "skill-1",
    };
    const { rerender } = render(
      <CapabilityActionDialog {...base} open defaultTitle="First gap" />,
    );
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Edited" },
    });
    rerender(
      <CapabilityActionDialog
        {...base}
        open={false}
        defaultTitle="First gap"
      />,
    );
    rerender(
      <CapabilityActionDialog {...base} open defaultTitle="Second gap" />,
    );
    expect(await screen.findByLabelText("Title")).toHaveValue("Second gap");
  });
});
