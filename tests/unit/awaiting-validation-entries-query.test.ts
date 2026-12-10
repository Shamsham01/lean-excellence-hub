import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { resolveActiveSiteScope } = vi.hoisted(() => ({
  resolveActiveSiteScope: vi.fn(),
}));

vi.mock("@/lib/organisation/portfolio-site-scope", () => ({
  resolveActiveSiteScope,
}));

import { loadAwaitingValidationEntries } from "@/lib/benefits/load-awaiting-validation-entries";

const context = {
  mode: "site" as const,
  activeSiteId: "11111111-1111-4111-8111-111111111111",
  locked: false,
  sites: [],
};

function queryClient() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const query: {
    in: ReturnType<typeof vi.fn>;
    order: ReturnType<typeof vi.fn>;
    range: ReturnType<typeof vi.fn>;
  } = {
    in: vi.fn((...args: unknown[]) => {
      calls.push({ method: "in", args });
      return query;
    }),
    order: vi.fn((...args: unknown[]) => {
      calls.push({ method: "order", args });
      return query;
    }),
    range: vi.fn(async (...args: unknown[]) => {
      calls.push({ method: "range", args });
      return { data: [], error: null, count: 0 };
    }),
  };
  const eq = vi.fn((...args: unknown[]) => {
    calls.push({ method: "eq", args });
    return query;
  });
  const supabase = {
    from: vi.fn((table: string) => {
      calls.push({ method: "from", args: [table] });
      return {
        select: vi.fn(() => ({ eq })),
      };
    }),
  };

  return { supabase, calls };
}

describe("loadAwaitingValidationEntries", () => {
  beforeEach(() => {
    resolveActiveSiteScope.mockReset();
  });

  it("loads submitted realisation entries in the active site without a validator filter", async () => {
    resolveActiveSiteScope.mockResolvedValue({
      unitIds: ["11111111-1111-4111-8111-111111111111"],
    });
    const { supabase, calls } = queryClient();

    await loadAwaitingValidationEntries(supabase as never, context, 1);

    expect(calls).toContainEqual({
      method: "from",
      args: ["benefit_realisation_entries"],
    });
    expect(calls).toContainEqual({
      method: "eq",
      args: ["status", "submitted"],
    });
    expect(calls).toContainEqual({
      method: "in",
      args: [
        "improvement_benefits.site_unit_id",
        ["11111111-1111-4111-8111-111111111111"],
      ],
    });
    expect(calls.map((call) => call.method)).not.toContain("validator");
    expect(JSON.stringify(calls)).not.toContain("validator_membership_id");
  });

  it("does not add a site filter when every site is in scope", async () => {
    resolveActiveSiteScope.mockResolvedValue({ unitIds: null });
    const { supabase, calls } = queryClient();

    await loadAwaitingValidationEntries(supabase as never, context, 1);

    expect(calls.some((call) => call.method === "in")).toBe(false);
    expect(calls).toContainEqual({
      method: "eq",
      args: ["status", "submitted"],
    });
  });
});
