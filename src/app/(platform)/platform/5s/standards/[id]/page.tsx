import {
  StandardVisibilityEditor,
  StandardVisibilityBadge,
} from "@/components/operational/standard-visibility-field";
import {
  standardVisibleAtSite,
  isGlobalStandard,
  standardExecutionIds,
} from "@/lib/operational/standard-visibility";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";

import {
  addFiveSQuestionFromForm,
  addFiveSSectionFromForm,
  createFiveSStandardSuccessorFromForm,
  publishFiveSStandardFromForm,
  setFiveSStandardApplicableUnitsFromForm,
  setFiveSStandardScoringScaleFromForm,
  startFiveSAuditFromForm,
} from "@/app/(platform)/platform/5s/actions";
import {
  FiveSScoringScaleFields,
  FiveSScoringScaleSummary,
} from "@/components/five-s/scoring-scale-fields";
import { LiveAuthoringSaveFeedback } from "@/components/authoring/authoring-save-feedback";
import { ApplicableUnitsField } from "@/components/organisation/applicable-units-field";
import { parseAuthoringSavedKey } from "@/lib/authoring/authoring-query";
import {
  FiveSApplicabilityEditor,
  FiveSDiscardDraftControl,
  FiveSDraftAuthoringPanels,
  FiveSScoringScaleEditor,
} from "@/components/five-s/five-s-standard-authoring-client";
import { ExecutionUnitStartDialog } from "@/components/organisation/execution-unit-start-dialog";
import { PublishedExecutionHeader } from "@/components/organisation/published-execution-header";
import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  collectUnitStatuses,
  formatApplicableUnitLabels,
  formatStaleApplicabilityWarning,
  requireApplicableUnitIds,
  requireQuerySuccess,
  splitApplicabilitySelection,
} from "@/modules/operational/five-s-applicability";
import {
  FIVE_S_PERMISSIONS,
  SCHEDULE_PERMISSIONS,
} from "@/modules/operational/permissions";
import {
  isTemplateAuthoringPublishReady,
  loadTemplateAuthoringChildren,
} from "@/modules/operational/template-authoring";
import {
  buildApplicableSiteScopedUnitOptions,
  buildSiteScopedUnitOptions,
  filterUnitsForActiveSite,
} from "@/modules/organisation/site-context";
import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import {
  currentMemberHasPermission,
  currentMemberHasOrganisationScopedPermission,
} from "@/modules/platform-shell/permissions";
import {
  loadWorkplaceRecordFallback,
  loadWorkplaceRecordView,
} from "@/modules/workplace/access";
import { parseFiveSScoringScale } from "@/modules/5s/scoring-scale";
import { createServerSupabaseClient } from "@/platform/supabase/server";

function fiveSQuestionTypeLabel(questionType: string): string {
  if (questionType === "yes_no") return "Yes / No";
  if (questionType === "score") return "Score";
  if (questionType === "short_text") return "Text";
  return questionType;
}

export default async function FiveSStandardDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const workplaceView = await loadWorkplaceRecordView({
    readPermission: FIVE_S_PERMISSIONS.read,
    module: "five_s",
    recordId: id,
    title: "5S standard",
    denyWithoutAccess: false,
  });
  if (workplaceView) return workplaceView;

  const query = await searchParams;
  const savedKey = parseAuthoringSavedKey(
    Array.isArray(query.saved) ? query.saved[0] : query.saved,
  );
  const supabase = await createServerSupabaseClient();
  const [authorResult, canSchedule, { data: standard, error: standardError }] =
    await Promise.all([
      supabase.rpc("member_can_author_five_s_standard", {
        target_standard_id: id,
      }),
      currentMemberHasPermission(SCHEDULE_PERMISSIONS.manage),
      supabase
        .from("five_s_standards")
        .select("id, display_name, description, visibility_scope")
        .eq("id", id)
        .maybeSingle(),
    ]);

  requireQuerySuccess(standardError, standard, "Failed to load 5S standard");
  if (!standard) {
    const workplaceRecord = await loadWorkplaceRecordFallback({
      module: "five_s",
      recordId: id,
      title: "5S standard",
    });
    if (workplaceRecord) return workplaceRecord;
    notFound();
  }

  const [
    { data: versions, error: versionsError },
    { data: applicabilityRows, error: applicabilityError },
    { units, context },
  ] = await Promise.all([
    supabase
      .from("five_s_standard_versions")
      .select(
        "id, version_number, status, template_version_id, scoring_scale, target_threshold_percent",
      )
      .eq("standard_id", id)
      .order("version_number", { ascending: false }),
    supabase
      .from("five_s_standard_applicable_units")
      .select("unit_id")
      .eq("standard_id", id),
    loadActiveSiteContext(),
  ]);

  const loadedVersions = requireQuerySuccess(
    versionsError,
    versions ?? [],
    "Failed to load 5S standard versions",
  );

  const draftVersion = loadedVersions.find((v) => v.status === "draft");
  const publishedVersion = loadedVersions.find((v) => v.status === "published");
  const editorVersion = draftVersion ?? publishedVersion;

  const applicableIds = requireApplicableUnitIds(
    applicabilityError,
    applicabilityRows,
  );
  const scope = await resolveActiveSiteScope(supabase, context);
  if (
    !standardVisibleAtSite(
      standard.visibility_scope,
      [...applicableIds],
      scope.unitIds,
    )
  )
    notFound();
  const canManage = !authorResult.error && authorResult.data === true;
  const canShare = await currentMemberHasOrganisationScopedPermission(
    FIVE_S_PERMISSIONS.standardsManage,
  );
  const global = isGlobalStandard(standard.visibility_scope);
  async function saveVisibility(form: FormData) {
    "use server";
    const db = await createServerSupabaseClient();
    const { error } = await db.rpc("set_five_s_standard_visibility_scope", {
      target_standard_id: id,
      target_visibility_scope:
        form.get("visibilityScope") === "org" ? "org" : "site",
    });
    if (error)
      return error.code === "22023" || error.code === "42501"
        ? error.message
        : "Visibility could not be saved. Try again.";
    for (const path of [
      "/platform/5s",
      "/platform/5s/standards",
      "/platform/5s/standards/" + id,
      "/platform/5s/setup",
      "/platform/schedule",
      "/platform/leanai",
    ])
      revalidatePath(path);
    return null;
  }
  const mappedUnitIds = [...applicableIds];
  const [{ data: mappedUnits, error: mappedUnitsError }, authoring] =
    await Promise.all([
      mappedUnitIds.length > 0
        ? supabase
            .from("organisation_units")
            .select("id, status")
            .in("id", mappedUnitIds)
        : { data: [], error: null },
      loadTemplateAuthoringChildren(
        supabase,
        editorVersion?.template_version_id,
      ),
    ]);

  const unitStatusById = collectUnitStatuses(
    requireQuerySuccess(
      mappedUnitsError,
      mappedUnits ?? [],
      "Failed to load applicable organisational units",
    ),
  );
  const configurationUnits = {
    ...buildSiteScopedUnitOptions(units, context, {
      requireConcreteSite: true,
    }),
    hierarchyUnits: filterUnitsForActiveSite(units, context, {
      requireConcreteSite: true,
    }),
  };
  const applicabilitySelection = splitApplicabilitySelection(
    applicableIds,
    configurationUnits.units,
    unitStatusById,
  );
  const executionUnits = buildApplicableSiteScopedUnitOptions(
    units,
    context,
    standardExecutionIds(
      standard.visibility_scope,
      applicabilitySelection.confirmedActiveIds,
      configurationUnits.units.map((u) => u.id),
    ),
    { requireConcreteSite: true },
  );
  const applicabilityLabels = formatApplicableUnitLabels(
    applicabilitySelection.confirmedActiveIds,
    units,
  );
  const staleWarning = formatStaleApplicabilityWarning(
    applicabilitySelection.staleInactiveIds.length,
  );

  const canPublishQuestions = isTemplateAuthoringPublishReady(authoring);
  const hasApplicableUnits = global
    ? [...applicableIds].some((id) => unitStatusById.get(id) === "active")
    : applicabilitySelection.confirmedActiveIds.size > 0;
  const draftScale = parseFiveSScoringScale(draftVersion?.scoring_scale);
  const publishedScale = parseFiveSScoringScale(
    publishedVersion?.scoring_scale,
  );
  const hasScoredQuestion = authoring.sections.some((section) =>
    section.questions.some(
      (question) =>
        question.questionType === "score" ||
        question.questionType === "number" ||
        question.questionType === "percentage",
    ),
  );
  const scaleReady = !draftVersion || !hasScoredQuestion || draftScale != null;
  const canPublish = canPublishQuestions && hasApplicableUnits && scaleReady;

  const managementActions =
    (publishedVersion && !draftVersion && canManage) ||
    (canSchedule && publishedVersion) ? (
      <>
        {publishedVersion && !draftVersion && canManage ? (
          <form action={createFiveSStandardSuccessorFromForm}>
            <input type="hidden" name="standardId" value={id} />
            <Button
              type="submit"
              variant="outline"
              className="min-h-11"
              data-testid="create-successor"
            >
              Create new version
            </Button>
          </form>
        ) : null}
        {canSchedule && publishedVersion ? (
          <Button variant="outline" className="min-h-11" asChild>
            <AppLink
              href={`/platform/schedule/new?activityId=${id}&activityLabel=${encodeURIComponent(standard.display_name)}&returnTo=/platform/5s/standards/${id}`}
              data-testid="create-schedule-link"
            >
              Create schedule
            </AppLink>
          </Button>
        ) : null}
      </>
    ) : undefined;

  return (
    <div className="flex flex-col gap-8">
      <LiveAuthoringSaveFeedback savedKey={savedKey} />
      <PublishedExecutionHeader
        title={standard.display_name}
        description={standard.description ?? "5S standard configuration"}
        managementTestId="five-s-management-actions"
        executionTestId="five-s-execution-actions"
        {...(managementActions ? { managementActions } : {})}
        {...(publishedVersion
          ? {
              executionActions: (
                <ExecutionUnitStartDialog
                  dialogTitle="Start audit"
                  triggerLabel="Start audit"
                  openTestId="five-s-start-audit-open"
                  action={startFiveSAuditFromForm}
                  hiddenFields={
                    <input type="hidden" name="standardId" value={id} />
                  }
                  units={executionUnits.units}
                  requiresSiteSelection={executionUnits.requiresSiteSelection}
                  unitFieldId="five-s-unit-id"
                  label="Start audit for unit"
                  lockedLabel="Audit area"
                  submitLabel="Start audit"
                  emptyMessage="Select an active site in the sidebar before starting an audit."
                  notApplicableMessage="This standard is not applicable to the active site."
                  formTestId="five-s-start-audit-form"
                  unitSelectTestId="five-s-unit-select"
                  submitTestId="five-s-start-audit"
                />
              ),
            }
          : {})}
      />

      <div className="flex flex-wrap gap-2">
        <StandardVisibilityBadge scope={standard.visibility_scope} />
        {loadedVersions.map((version) => (
          <Badge key={version.id} variant="outline">
            v{version.version_number} · {version.status}
          </Badge>
        ))}
      </div>
      {draftVersion && !publishedVersion ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="five-s-draft-boundary"
        >
          This is an editable draft. Review the categories and questions, then
          publish when it matches how you work.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Applicability</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p data-testid="five-s-applicable-areas">
            {global ? (
              <span className="font-medium">Available on all sites</span>
            ) : applicabilityLabels.length > 0 ? (
              <>
                <span className="text-sm text-muted-foreground">
                  Applicable to:{" "}
                </span>
                <span className="font-medium">
                  {applicabilityLabels.join(", ")}
                </span>
              </>
            ) : (
              <span className="text-sm text-muted-foreground">
                No applicable areas configured. Start audit and scheduling stay
                blocked until at least one organisational unit is assigned.
              </span>
            )}
          </p>
          {canShare && (
            <StandardVisibilityEditor
              key={global ? "org" : "site"}
              global={global}
              action={saveVisibility}
            />
          )}
          {canManage && global && (
            <p className="text-sm text-muted-foreground">
              Keep at least one applicable unit for publication and any future
              Local scope.
            </p>
          )}
          {canManage ? (
            <FiveSApplicabilityEditor
              standardId={id}
              configurationUnits={configurationUnits}
              applicabilitySelection={applicabilitySelection}
              staleWarning={staleWarning}
            />
          ) : null}
        </CardContent>
      </Card>

      {publishedVersion ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Published scoring scale v{publishedVersion.version_number}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <FiveSScoringScaleSummary
              scale={publishedScale}
              thresholdPercent={publishedVersion.target_threshold_percent}
            />
          </CardContent>
        </Card>
      ) : null}

      {draftVersion ? (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle>Draft v{draftVersion.version_number}</CardTitle>
            {publishedVersion && canManage ? (
              <FiveSDiscardDraftControl
                standardId={id}
                versionId={draftVersion.id}
              />
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            <FiveSScoringScaleSummary
              scale={draftScale}
              thresholdPercent={draftVersion.target_threshold_percent}
            />
            {canManage ? (
              <FiveSScoringScaleEditor
                standardId={id}
                versionId={draftVersion.id}
                initial={draftScale}
                saved={draftScale != null}
              />
            ) : null}
            {canManage ? (
              <FiveSDraftAuthoringPanels
                standardId={id}
                versionId={draftVersion.id}
                sections={authoring.sections.map((section) => ({
                  id: section.id,
                  title: section.title,
                  questions: section.questions.map((question) => ({
                    id: question.id,
                    prompt: question.prompt,
                    questionType: question.questionType,
                  })),
                }))}
              />
            ) : (
              authoring.sections.map((section) => (
                <div
                  key={section.id}
                  className="rounded-lg border border-border p-4"
                  data-testid="authoring-section"
                >
                  <p className="font-medium">{section.title}</p>
                  {section.questions.length > 0 ? (
                    <ul className="mt-3 flex flex-col gap-2">
                      {section.questions.map((question) => (
                        <li
                          key={question.id}
                          className="rounded-md border border-border bg-surface px-3 py-2"
                          data-testid="authoring-question"
                        >
                          <p className="font-medium">{question.prompt}</p>
                          <p className="text-sm text-muted-foreground">
                            {fiveSQuestionTypeLabel(question.questionType)}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm text-muted-foreground">
                      No questions in this category yet.
                    </p>
                  )}
                </div>
              ))
            )}

            {canManage && (
              <form action={publishFiveSStandardFromForm}>
                <input type="hidden" name="versionId" value={draftVersion.id} />
                <input type="hidden" name="standardId" value={id} />
                {!canPublishQuestions ? (
                  <p
                    className="mb-3 text-sm text-muted-foreground"
                    data-testid="publish-blocked-reason"
                  >
                    Add at least one audit question before publishing this
                    standard.
                  </p>
                ) : null}
                {canPublishQuestions && !hasApplicableUnits ? (
                  <p
                    className="mb-3 text-sm text-muted-foreground"
                    data-testid="publish-blocked-reason"
                  >
                    Assign at least one applicable area before publishing this
                    standard.
                  </p>
                ) : null}
                {canPublishQuestions && hasApplicableUnits && !scaleReady ? (
                  <p
                    className="mb-3 text-sm text-muted-foreground"
                    data-testid="publish-blocked-reason"
                  >
                    Save a scoring scale before publishing scored questions.
                  </p>
                ) : null}
                <Button
                  type="submit"
                  className="min-h-11"
                  disabled={!canPublish}
                  data-testid="publish-five-s-standard"
                >
                  Publish standard
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      ) : publishedVersion ? (
        <Card>
          <CardContent className="py-6">
            <p className="text-sm text-muted-foreground">
              Published version {publishedVersion.version_number} is active for
              audits and schedules.{" "}
              <AppLink href="/platform/5s/history" className="underline">
                View audit history
              </AppLink>
            </p>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
