import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  narrowToActiveSite,
  resolveActiveSiteScope,
  withActiveSiteRpcArgs,
} from "@/lib/organisation/portfolio-site-scope";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";

const site: ActiveSiteContext = {
  mode: "site",
  activeSiteId: "bodmin",
  sites: [],
  locked: false,
};

function closureClient(rows: string[], error: unknown = null) {
  const query = {
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockResolvedValue({
      data: rows.map((descendant_unit_id) => ({ descendant_unit_id })),
      error,
    }),
  };
  const from = vi.fn().mockReturnValue({
    select: vi.fn().mockReturnValue(query),
  });
  return { client: { from } as unknown as SupabaseClient, query };
}

describe("active portfolio site scope", () => {
  it.each(["all", "legacy"] as const)(
    "keeps %s queries unscoped",
    async (mode) => {
      const { client } = closureClient([]);
      const context = { ...site, mode, activeSiteId: null };
      const scope = await resolveActiveSiteScope(client, context);
      const query = { in: vi.fn() };
      expect(withActiveSiteRpcArgs({ target_page: 2 }, context)).toEqual({
        target_page: 2,
      });
      expect(narrowToActiveSite(query, scope)).toBe(query);
      expect(client.from).not.toHaveBeenCalled();
      expect(query.in).not.toHaveBeenCalled();
    },
  );

  it("adds the active site's subtree without restoring excluded rows", async () => {
    const { client, query } = closureClient(["bodmin", "packing", "packing"]);
    const scope = await resolveActiveSiteScope(client, site, "organisation");
    expect(query.eq).toHaveBeenCalledWith("ancestor_unit_id", "bodmin");
    expect(query.eq).toHaveBeenCalledWith("organisation_id", "organisation");
    expect(scope.unitIds).toEqual(["bodmin", "packing"]);
    const existingRows = ["packing", "other-site"];
    const filter = {
      rows: existingRows,
      in: vi.fn(function (this: { rows: string[] }, _column, ids: string[]) {
        this.rows = this.rows.filter((row) => ids.includes(row));
        return filter;
      }),
    };
    expect(narrowToActiveSite(filter, scope)).toBe(filter);
    expect(filter.in).toHaveBeenCalledWith("site_unit_id", [
      "bodmin",
      "packing",
    ]);
    expect(filter.rows).toEqual(["packing"]);
  });

  it("never broadens the query when the site context or closure is invalid", async () => {
    const { client } = closureClient([], new Error("permission refused"));
    await expect(resolveActiveSiteScope(client, site)).rejects.toThrow(
      "The active site scope could not be loaded.",
    );
    const scope = await resolveActiveSiteScope(client, {
      ...site,
      activeSiteId: null,
    });
    const query = { in: vi.fn().mockReturnThis() };
    narrowToActiveSite(query, scope);
    expect(query.in).toHaveBeenCalledWith("site_unit_id", []);
  });
});
