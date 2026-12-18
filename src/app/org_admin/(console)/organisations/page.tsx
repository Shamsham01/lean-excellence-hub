import type { Metadata } from "next";

import { AppLink } from "@/components/ui/app-link";
import { OrganisationDirectoryTable } from "@/components/platform-admin/directory-table";
import { OrganisationDirectoryFilters } from "@/components/platform-admin/organisation-directory-filters";
import { loadPlatformDirectory } from "@/modules/platform-admin/data";
import {
  parseDirectoryQuery,
  platformDirectoryHref,
} from "@/modules/platform-admin/directory-query";
import { resolvePlatformConsoleAccess } from "@/modules/platform-admin/gate";
import { readRequestPathname } from "@/platform/http/request-path";

export const metadata: Metadata = {
  title: "Organisations",
};

export default async function PlatformOrganisationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; q?: string; status?: string }>;
}) {
  const query = parseDirectoryQuery(await searchParams);
  const access = await resolvePlatformConsoleAccess();
  if (access.kind !== "allowed") {
    return null;
  }
  const directory = await loadPlatformDirectory({
    limit: query.limit,
    offset: query.offset,
    requestPath: await readRequestPathname(),
    search: query.search,
    status: query.status,
    userId: access.userId,
  });
  const pageCount = Math.max(1, Math.ceil(directory.total / directory.limit));

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-lg font-semibold">Organisations</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {directory.total} matching organisations. Verified customers are those
          with an operational Stripe subscription.
        </p>
      </div>
      <OrganisationDirectoryFilters
        search={query.search}
        status={query.status}
      />
      {directory.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No organisations match.</p>
      ) : (
        <OrganisationDirectoryTable rows={directory.rows} />
      )}
      <nav
        aria-label="Organisation pages"
        className="flex items-center gap-3 text-sm"
      >
        {query.page > 1 ? (
          <AppLink
            href={platformDirectoryHref(
              query.search,
              query.status,
              query.page - 1,
            )}
          >
            Previous
          </AppLink>
        ) : (
          <span className="text-muted-foreground">Previous</span>
        )}
        <span className="tabular-nums">
          Page {query.page} of {pageCount}
        </span>
        {query.page < pageCount ? (
          <AppLink
            href={platformDirectoryHref(
              query.search,
              query.status,
              query.page + 1,
            )}
          >
            Next
          </AppLink>
        ) : (
          <span className="text-muted-foreground">Next</span>
        )}
      </nav>
    </div>
  );
}
