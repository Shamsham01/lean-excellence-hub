import { describe, expect, it } from "vitest";

import {
  AUDIT_HISTORY_SEARCH_MAX_LENGTH,
  buildSnapshotSearchFilter,
  parseAuditHistorySearch,
} from "@/lib/filters/audit-history-filters";

describe("parseAuditHistorySearch", () => {
  it("returns null when there is no search", () => {
    expect(parseAuditHistorySearch({})).toBeNull();
    expect(parseAuditHistorySearch(new URLSearchParams("search="))).toBeNull();
    expect(parseAuditHistorySearch({ search: "   " })).toBeNull();
  });

  it("trims the search and reads the first repeated value", () => {
    expect(parseAuditHistorySearch({ search: "  Line 3 " })).toBe("Line 3");
    expect(parseAuditHistorySearch({ search: ["Packing", "Other"] })).toBe(
      "Packing",
    );
  });

  it("caps very long searches", () => {
    const long = "a".repeat(AUDIT_HISTORY_SEARCH_MAX_LENGTH + 50);
    expect(parseAuditHistorySearch({ search: long })).toHaveLength(
      AUDIT_HISTORY_SEARCH_MAX_LENGTH,
    );
  });
});

describe("buildSnapshotSearchFilter", () => {
  it("matches the term on every snapshot column", () => {
    expect(
      buildSnapshotSearchFilter("Line 3", [
        "standard_name_snapshot",
        "unit_name_snapshot",
      ]),
    ).toBe(
      'standard_name_snapshot.ilike."%Line 3%",unit_name_snapshot.ilike."%Line 3%"',
    );
  });

  it("escapes LIKE wildcards and PostgREST quoting", () => {
    expect(
      buildSnapshotSearchFilter('50%_off "A"', ["definition_name_snapshot"]),
    ).toBe('definition_name_snapshot.ilike."%50\\\\%\\\\_off \\"A\\"%"');
  });
});
