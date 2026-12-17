import { Award } from "lucide-react";
import { EmptyState } from "@/components/platform/empty-state";
import { SkillCreateDialog } from "@/components/skills/skill-create-dialog";
import { PageHeader } from "@/components/platform/page-header";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { SKILLS_PERMISSIONS } from "@/modules/operational/permissions";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { loadWorkplaceModuleView } from "@/modules/workplace/access";
import { createServerSupabaseClient } from "@/platform/supabase/server";

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SkillsCatalogPage({ searchParams }: PageProps) {
  const workplaceView = await loadWorkplaceModuleView({
    readPermission: SKILLS_PERMISSIONS.read,
    module: "skills",
    title: "Skills",
    denyWithoutAccess: false,
  });
  if (workplaceView) return workplaceView;

  const query = await searchParams;
  const newRequested = Array.isArray(query.new) ? query.new[0] : query.new;
  const supabase = await createServerSupabaseClient();
  const canManageCatalog = await currentMemberHasPermission(
    SKILLS_PERMISSIONS.catalogManage,
  );
  const { data: skills } = await supabase
    .from("skills")
    .select("id, name, code, category, status")
    .order("name");
  const { data: publishedScales } = await supabase
    .from("skill_proficiency_scale_versions")
    .select("id, scale_id, status, created_at")
    .eq("status", "published");
  const { data: draftScales } = await supabase
    .from("skill_proficiency_scale_versions")
    .select("scale_id, created_at")
    .eq("status", "draft")
    .order("created_at", { ascending: false })
    .limit(1);

  const isEmpty = !skills?.length;
  const openCreateDialog = canManageCatalog && newRequested === "1";
  const draftScaleId = draftScales?.[0]?.scale_id ?? null;
  const scaleHref = draftScaleId
    ? `/platform/skills/scales/${draftScaleId}`
    : "/platform/skills/scales/new";

  return (
    <div
      className="flex min-w-0 flex-col gap-8"
      data-testid="skills-catalog-page"
    >
      <PageHeader
        title="Skills catalogue"
        actions={
          <div className="flex flex-wrap gap-2">
            {canManageCatalog && !isEmpty ? (
              <SkillCreateDialog
                existingCodes={(skills ?? []).map((skill) => skill.code)}
                hasPublishedScale={(publishedScales ?? []).length > 0}
                scaleHref={scaleHref}
                defaultOpen={openCreateDialog}
              />
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <AppLink
                href="/platform/skills"
                data-testid="skills-catalog-back-link"
              >
                Back to skills
              </AppLink>
            </Button>
          </div>
        }
      />

      {isEmpty ? (
        <EmptyState
          testId="skills-catalog-empty"
          title="No skills yet"
          description="Add the first operational skill. Publish a proficiency scale before you connect it to a job function."
          icon={<Award className="size-5 text-primary" aria-hidden />}
          action={
            canManageCatalog ? (
              <SkillCreateDialog
                existingCodes={[]}
                hasPublishedScale={(publishedScales ?? []).length > 0}
                scaleHref={scaleHref}
                defaultOpen={openCreateDialog}
              />
            ) : undefined
          }
        />
      ) : null}

      {!isEmpty ? (
        <ul className="divide-y divide-border border-y border-border">
          {skills?.map((skill) => (
            <li
              key={skill.id}
              className="flex min-w-0 flex-col gap-1 py-3 text-sm sm:flex-row sm:items-baseline sm:justify-between"
            >
              <AppLink
                href={`/platform/skills/${skill.id}`}
                className="font-medium hover:underline"
                data-testid={`skills-catalog-link-${skill.id}`}
              >
                {skill.name}
              </AppLink>
              <span className="text-muted-foreground">
                {skill.category ? `${skill.category} · ` : ""}
                {skill.code}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
