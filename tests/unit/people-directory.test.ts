import { describe, expect, it, vi } from "vitest";

import {
  hasActivePeopleDirectoryFilters,
  parsePeopleDirectorySearchParams,
  peopleDirectoryHref,
} from "@/lib/people/directory-query";
import { fetchPeopleDirectory } from "@/lib/people/fetch-people-directory";
import {
  membershipStatusPresentation,
  peopleDirectoryContactLine,
  peopleDirectoryRoleLabel,
} from "@/lib/people/membership-status";

describe("people directory query", () => {
  it("parses filters from search params", () => {
    expect(
      parsePeopleDirectorySearchParams({
        q: " ada ",
        unit: "11111111-1111-4111-8111-111111111111",
        status: "pending",
        page: "2",
        pageSize: "10",
        includeInactive: "1",
      }),
    ).toEqual({
      q: "ada",
      unitId: "11111111-1111-4111-8111-111111111111",
      status: "pending",
      page: 2,
      pageSize: 10,
      includeInactive: true,
    });
  });

  it("builds hrefs and detects active filters", () => {
    const filters = parsePeopleDirectorySearchParams({ q: "lee" });
    expect(peopleDirectoryHref(filters)).toBe("/platform/people?q=lee");
    expect(hasActivePeopleDirectoryFilters(filters)).toBe(true);
    expect(hasActivePeopleDirectoryFilters({ ...filters, q: null })).toBe(
      false,
    );
  });
});

describe("people directory site scope", () => {
  const site = { id: "site-a", name: "Site A", code: "a" };
  const unitId = "11111111-1111-4111-8111-111111111111";
  const filters = parsePeopleDirectorySearchParams({ unit: unitId, q: "lee" });

  it("sends the site alongside the manual unit and search arguments", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValue({ data: { total_count: 0 }, error: null });
    const result = await fetchPeopleDirectory(
      { rpc } as unknown as Parameters<typeof fetchPeopleDirectory>[0],
      filters,
      {
        canIncludeInactive: false,
        activeSite: {
          mode: "site",
          activeSiteId: site.id,
          sites: [site],
          locked: true,
        },
      },
    );

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "get_people_directory",
      expect.objectContaining({
        target_site_unit_id: site.id,
        target_unit_id: unitId,
        target_search: "lee",
      }),
    );
    expect(result.totalCount).toBe(0);
  });

  it.each(["all", "legacy"] as const)(
    "omits the site in %s mode",
    async (mode) => {
      const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
      await fetchPeopleDirectory(
        { rpc } as unknown as Parameters<typeof fetchPeopleDirectory>[0],
        filters,
        {
          canIncludeInactive: false,
          activeSite: { mode, activeSiteId: null, sites: [], locked: false },
        },
      );

      expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty("target_site_unit_id");
      expect(rpc.mock.calls[0]?.[1]).toHaveProperty("target_unit_id", unitId);
    },
  );
});

describe("people directory presentation", () => {
  it("maps membership statuses to LEH semantic pills", () => {
    expect(membershipStatusPresentation("active").variant).toBe("success");
    expect(membershipStatusPresentation("pending").label).toBe(
      "Invited / onboarding",
    );
    expect(membershipStatusPresentation("inactive").variant).toBe(
      "destructive",
    );
  });

  it("formats contact and role labels", () => {
    expect(
      peopleDirectoryContactLine({
        email: "person@example.com",
        notification_email: null,
        username: null,
      }),
    ).toBe("person@example.com");
    expect(
      peopleDirectoryContactLine({
        email: null,
        notification_email: "notify@example.com",
        username: null,
      }),
    ).toBe("notify@example.com");
    expect(
      peopleDirectoryContactLine({
        email: null,
        notification_email: null,
        username: "frontline.user",
        is_workforce_account: true,
      }),
    ).toBe("frontline.user");
    expect(
      peopleDirectoryRoleLabel({
        job_function_name: "Operator",
        job_title: "Team lead",
      }),
    ).toBe("Operator");
  });
});
