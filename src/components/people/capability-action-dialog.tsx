"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { createCapabilityAction } from "@/app/(platform)/platform/training/actions";
import { Button } from "@/components/ui/button";
import { DialogClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResponsiveFormDialog } from "@/components/ui/responsive-form-dialog";
import { Textarea } from "@/components/ui/textarea";

type CapabilityActionDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  membershipId: string;
  displayName: string;
  gapType: "training_gap" | "skill_gap" | "skill_assessment_follow_up";
  courseId?: string;
  skillId?: string;
  defaultTitle: string;
};

export function CapabilityActionDialog({
  open,
  onOpenChange,
  membershipId,
  displayName,
  gapType,
  courseId,
  skillId,
  defaultTitle,
}: CapabilityActionDialogProps) {
  const router = useRouter();
  const [title, setTitle] = useState(defaultTitle);
  const [description, setDescription] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);

  function resetDraft() {
    setTitle(defaultTitle);
    setDescription("");
    setDueAt("");
    setError(null);
  }

  // The parent opens the dialog directly, so start each open from the
  // current gap's default title rather than a stale draft.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) resetDraft();
  }

  function handleDialogOpenChange(next: boolean) {
    if (submitting.current) return;
    onOpenChange(next);
  }

  // The prefilled title is not a user edit; changing it (including clearing
  // it) is, so the discard guard engages only after a real change.
  const titleEdited = title.trim() !== defaultTitle.trim();

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!open || submitting.current || pending) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Title is required.");
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await createCapabilityAction({
        title: trimmedTitle,
        gapType,
        membershipId,
        ...(courseId ? { courseId } : {}),
        ...(skillId ? { skillId } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(dueAt ? { dueAt: new Date(dueAt).toISOString() } : {}),
      });
      if (result.error) {
        setError(result.error);
        return;
      }
    } catch {
      setError("The action could not be created. Try again.");
      return;
    } finally {
      submitting.current = false;
      setPending(false);
    }
    resetDraft();
    onOpenChange(false);
    router.refresh();
  }

  return (
    <ResponsiveFormDialog
      open={open}
      onOpenChange={handleDialogOpenChange}
      title="Create action"
      description={`Link a Universal Action to ${displayName}'s capability gap. Actions are never auto-created from gaps.`}
      testId="capability-action-dialog"
      enableGuard
      guardPending={pending}
      guardFormRef={formRef}
      guardDraftFieldNames={["description", "due_at", "title_edited"]}
      onGuardReset={resetDraft}
      guardDiscardTestId="capability-action-discard-confirm"
    >
      <form
        ref={formRef}
        className="flex min-w-0 flex-col gap-4"
        onSubmit={handleSubmit}
        data-testid="capability-action-form"
      >
        <input
          type="hidden"
          name="title_edited"
          value={titleEdited ? "1" : ""}
        />
        <div className="flex flex-col gap-2">
          <Label htmlFor="capability-action-title">Title</Label>
          <Input
            id="capability-action-title"
            name="title"
            value={title}
            disabled={pending}
            onChange={(e) => setTitle(e.target.value)}
            data-testid="capability-action-title"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="capability-action-description">Description</Label>
          <Textarea
            id="capability-action-description"
            name="description"
            value={description}
            disabled={pending}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="capability-action-due">Due date (optional)</Label>
          <Input
            id="capability-action-due"
            name="due_at"
            type="date"
            value={dueAt}
            disabled={pending}
            onChange={(e) => setDueAt(e.target.value)}
          />
        </div>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          {/* Close through the dialog root so Cancel goes through the same
              discard-draft guard as Escape and clicking outside. */}
          <DialogClose asChild>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              data-testid="capability-action-cancel"
            >
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            disabled={pending || !title.trim()}
            data-testid="capability-action-create"
          >
            {pending ? "Creating…" : "Create action"}
          </Button>
        </div>
      </form>
    </ResponsiveFormDialog>
  );
}
