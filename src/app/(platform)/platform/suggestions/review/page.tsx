import { loadActiveSiteContext } from "@/modules/organisation/site-context-server";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/platform/page-header";
import {
  ReviewQueueList,
  ReviewQueueTabs,
} from "@/components/suggestions/review-queue-list";
import { ReviewWorkspace } from "@/components/suggestions/review-workspace";
import { AppLink } from "@/components/ui/app-link";
import { Card, CardContent } from "@/components/ui/card";
import { fetchSuggestionPortfolio } from "@/lib/suggestions/fetch-suggestion-portfolio";
import { fetchSuggestionReviewContext } from "@/lib/suggestions/fetch-suggestion-review-context";
import { parseSuggestionReviewQueueSearchParams } from "@/lib/suggestions/review-queue-query";
import { suggestionsReviewPermissionKeys } from "@/lib/suggestions/suggestion-page-permission-keys";
import {
  currentMemberHasPermission,
  prefetchMemberPermissions,
} from "@/modules/platform-shell/permissions";
import { createServerSupabaseClient } from "@/platform/supabase/server";

export default async function SuggestionReviewQueuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await prefetchMemberPermissions([...suggestionsReviewPermissionKeys]);
  const canReview = await currentMemberHasPermission("suggestions.review");
  const canManage = await currentMemberHasPermission("suggestions.manage");

  if (!canReview && !canManage) {
    notFound();
  }

  const params = await searchParams;
  const queueState = parseSuggestionReviewQueueSearchParams(params);
  const [supabase, { context }] = await Promise.all([
    createServerSupabaseClient(),
    loadActiveSiteContext(),
  ]);
  const activeSite =
    context.mode === "site"
      ? context.sites.find(({ id }) => id === context.activeSiteId)
      : undefined;

  const portfolioFilters = {
    q: null,
    status: null,
    programme: null,
    category: null,
    originUnit: null,
    reviewer: queueState.queue,
    sort: "newest" as const,
    page: queueState.page,
    pageSize: 25,
  };

  const portfolio = await fetchSuggestionPortfolio(
    supabase,
    portfolioFilters,
    context,
  );

  let requestedSuggestionId = queueState.suggestionId;
  let outOfScopeSuggestionId: string | null = null;
  if (
    requestedSuggestionId &&
    context.mode === "site" &&
    !portfolio.items.some(({ id }) => id === requestedSuggestionId)
  ) {
    // A reviewer can follow a deep link outside the current queue page, but
    // never load its workspace if it is outside the selected site.
    const scope = await resolveActiveSiteScope(supabase, context);
    const { data } = await supabase
      .from("improvement_suggestions")
      .select("id, site_unit_id")
      .eq("id", requestedSuggestionId)
      .maybeSingle();
    const inScope =
      data?.site_unit_id && scope.unitIds?.includes(data.site_unit_id);
    outOfScopeSuggestionId = data && !inScope ? data.id : null;
    requestedSuggestionId = data && inScope ? data.id : null;
  }
  const selectedSuggestionId =
    requestedSuggestionId ?? portfolio.items[0]?.id ?? null;
  const reviewContext = selectedSuggestionId
    ? await fetchSuggestionReviewContext(supabase, selectedSuggestionId)
    : null;

  return (
    <div className="flex flex-col gap-6" data-testid="suggestion-review-queue">
      <PageHeader title="Suggestion review" />
      {context.mode !== "legacy" ? (
        <p
          data-testid="suggestion-review-site-scope"
          className="text-sm text-muted-foreground"
        >
          Showing: {activeSite?.name ?? "All sites"}
        </p>
      ) : null}

      <ReviewQueueTabs
        queue={queueState.queue}
        selectedSuggestionId={selectedSuggestionId}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <ReviewQueueList
          items={portfolio.items}
          totalCount={portfolio.total_count}
          page={portfolio.page}
          pageSize={portfolio.page_size}
          queue={queueState.queue}
          siteName={activeSite?.name}
          canSwitchToAllSites={Boolean(activeSite && !context.locked)}
          selectedSuggestionId={selectedSuggestionId}
        />

        <div className="flex min-w-0 flex-col gap-3">
          {outOfScopeSuggestionId ? (
            <p className="text-sm text-muted-foreground">
              The linked suggestion is outside this queue’s site.{" "}
              <AppLink
                href={`/platform/suggestions/${outOfScopeSuggestionId}`}
                className="underline"
              >
                Open suggestion details
              </AppLink>
            </p>
          ) : null}
          {reviewContext ? (
            <ReviewWorkspace context={reviewContext} />
          ) : (
            <Card data-testid="review-workspace-empty">
              <CardContent className="pt-6 text-sm text-muted-foreground">
                Select a suggestion from the queue to review it.
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
