import { notFound } from "next/navigation";

import { PageHeader } from "@/components/platform/page-header";
import { MethodologyCatalogPanel } from "@/components/projects/methodology-catalog-panel";
import { MethodologyCreateForm } from "@/components/projects/methodology-create-form";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { untypedFrom } from "@/lib/projects/supabase-untyped";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function ProjectMethodologiesPage() {
  const canRead = await currentMemberHasPermission("projects.read");
  const canManage = await currentMemberHasPermission("projects.manage");
  if (!canRead && !canManage) {
    notFound();
  }

  const supabase = await createServerSupabaseClient();
  const { data: methodologies, error: methodologiesError } = await untypedFrom(
    supabase,
    "ci_project_methodologies",
  )
    .select("id, name, code, description, status")
    .order("name");

  const { data: versions, error: versionsError } = await untypedFrom(
    supabase,
    "ci_project_methodology_versions",
  )
    .select("id, methodology_id, version_number, status, published_at")
    .order("version_number");

  const methodologyRows =
    (methodologies as Array<{
      id: string;
      name: string;
      code: string;
      description: string | null;
      status: string;
    }> | null) ?? [];

  const versionRows =
    (versions as Array<{
      id: string;
      methodology_id: string;
      version_number: number;
      status: string;
      published_at: string | null;
    }> | null) ?? [];

  const publishedByMethodology = new Map(
    versionRows
      .filter((version) => version.status === "published")
      .map((version) => [version.methodology_id, version]),
  );

  const loadError =
    methodologiesError || versionsError
      ? "Methodologies could not be loaded. Try again, or contact support if this continues."
      : null;

  const catalogItems = methodologyRows.map((methodology) => {
    const published = publishedByMethodology.get(methodology.id);
    return {
      id: methodology.id,
      name: methodology.name,
      code: methodology.code,
      description: methodology.description,
      status: methodology.status,
      publishedVersionNumber: published?.version_number ?? null,
      publishedAt: published?.published_at ?? null,
    };
  });

  return (
    <div className="flex flex-col gap-8" data-testid="methodology-manager-page">
      <PageHeader
        title="Project methodologies"
        actions={
          <Button variant="outline" size="sm" asChild>
            <AppLink
              href="/platform/projects"
              data-testid="methodologies-hub-back-link"
            >
              Back to projects
            </AppLink>
          </Button>
        }
      />

      <MethodologyCatalogPanel
        methodologies={catalogItems}
        canManage={canManage}
        loadError={loadError}
        createForm={canManage ? <MethodologyCreateForm /> : null}
      />
    </div>
  );
}
