"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { standardVisibilityBadge } from "@/lib/operational/standard-visibility";

export function StandardVisibilityBadge({
  scope,
}: {
  scope?: string | null | undefined;
}) {
  return (
    <Badge
      variant="outline"
      className="ml-2"
      data-testid="standard-visibility-badge"
    >
      {standardVisibilityBadge(scope)}
    </Badge>
  );
}
export function StandardVisibilityField({
  allowed,
  global = false,
}: {
  allowed: boolean;
  global?: boolean;
}) {
  if (!allowed) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        name="visibilityScope"
        value="org"
        defaultChecked={global}
        data-testid="standard-global-checkbox"
      />
      Share across all sites (Global standard)
    </label>
  );
}

export function StandardVisibilityEditor({
  global,
  action,
}: {
  global: boolean;
  action: (form: FormData) => Promise<string | null>;
}) {
  const [error, submit, pending] = useActionState(
    (_previous: string | null, form: FormData) => action(form),
    null,
  );
  return (
    <form action={submit} className="flex flex-wrap items-center gap-3">
      <StandardVisibilityField allowed global={global} />
      <Button type="submit" variant="outline" disabled={pending}>
        Save visibility
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
