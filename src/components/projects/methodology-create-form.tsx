"use client";

import { useState } from "react";

import { createCiProjectMethodologyDraft } from "@/app/(platform)/platform/projects/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { navigateTo } from "@/lib/navigation/navigate";

export function MethodologyCreateForm() {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [description, setDescription] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleCreate() {
    if (!name.trim() || !code.trim() || submitting) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const methodologyId = await createCiProjectMethodologyDraft({
        name: name.trim(),
        code: code.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      navigateTo(`/platform/projects/methodologies/${methodologyId}`);
    } catch (err) {
      setMessage(
        err instanceof Error ? err.message : "Failed to create methodology",
      );
      setSubmitting(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-dashed border-border p-3"
      data-testid="methodology-create-form"
    >
      <p className="text-sm font-medium text-foreground">New methodology</p>
      <p className="text-sm text-muted-foreground">
        Start a draft, then add phases and publish it before using it on a
        charter. A short unique code such as dmaic or pdca works well.
      </p>
      <Input
        placeholder="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        data-testid="methodology-create-name"
      />
      <Input
        placeholder="Code"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        data-testid="methodology-create-code"
      />
      <Textarea
        rows={2}
        placeholder="Description (optional)"
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        data-testid="methodology-create-description"
      />
      {message ? (
        <p className="text-sm text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      <Button
        size="sm"
        onClick={handleCreate}
        disabled={submitting || !name.trim() || !code.trim()}
        data-testid="methodology-create-submit"
      >
        Create draft
      </Button>
    </div>
  );
}
