import type { ReactNode } from "react";

import { AppLink } from "@/components/ui/app-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export type MethodologyCatalogItem = {
  id: string;
  name: string;
  code: string;
  description: string | null;
  status: string;
  publishedVersionNumber: number | null;
  publishedAt: string | null;
};

export function MethodologyCatalogPanel({
  methodologies,
  canManage,
  loadError,
  createForm,
}: {
  methodologies: MethodologyCatalogItem[];
  canManage: boolean;
  loadError?: string | null;
  createForm?: ReactNode;
}) {
  if (loadError) {
    return (
      <p
        className="text-sm text-destructive"
        data-testid="methodologies-load-error"
        role="alert"
      >
        {loadError}
      </p>
    );
  }

  if (methodologies.length === 0) {
    return (
      <Card data-testid="methodologies-empty-state">
        <CardHeader>
          <CardTitle className="text-base">No methodologies yet</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm text-muted-foreground">
          <p>
            Create a methodology, add at least one phase, then publish a
            version. Project charters cannot be submitted until a published
            methodology exists.
          </p>
          {canManage ? (
            createForm
          ) : (
            <p data-testid="methodologies-empty-readonly">
              You can view this page, but you need permission to manage projects
              to set a methodology up.
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid gap-4">
      {canManage ? createForm : null}
      {methodologies.map((methodology) => (
        <Card key={methodology.id}>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle className="text-base">
                <AppLink
                  href={`/platform/projects/methodologies/${methodology.id}`}
                  className="hover:underline"
                  data-testid={`methodology-link-${methodology.id}`}
                >
                  {methodology.name}
                </AppLink>
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                {methodology.code}
              </p>
            </div>
            <Badge variant="outline">{methodology.status}</Badge>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {methodology.description ? <p>{methodology.description}</p> : null}
            {methodology.publishedVersionNumber != null ? (
              <p className="mt-2">
                Published version {methodology.publishedVersionNumber}
                {methodology.publishedAt
                  ? ` · ${new Date(methodology.publishedAt).toLocaleDateString("en-GB")}`
                  : ""}
              </p>
            ) : (
              <p className="mt-2">No published version yet</p>
            )}
            {canManage ? (
              <Button size="sm" variant="outline" className="mt-3" asChild>
                <AppLink
                  href={`/platform/projects/methodologies/${methodology.id}`}
                  data-testid={`methodology-open-${methodology.id}`}
                >
                  Open editor
                </AppLink>
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
