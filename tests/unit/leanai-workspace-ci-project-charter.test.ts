import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  type WorkspaceProjectCharterProposal,
  emptyProjectCharterProposal,
} from "@/platform/ai/workspace-interactive";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  prepareWorkspaceCiProjectCharter,
  applyWorkspaceCiProjectCharter,
  validateCiProjectCharterReceipt,
  ciProjectCharterRoutingIntent,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-charter-plan";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  scoped: vi.fn(),
  entitlement: vi.fn(),
  scope: vi.fn(),
  trial: vi.fn(),
}));
vi.mock("@/modules/platform-shell/permissions", () => ({
  currentMemberHasPermission: mocks.permission,
  currentMemberHasScopedPermission: mocks.scoped,
}));
vi.mock("@/modules/billing/assert-module-write", () => ({
  assertPlanModuleWrite: mocks.entitlement,
}));
vi.mock("@/modules/trial/load", () => ({
  loadCurrentOrganisationTrial: mocks.trial,
}));
vi.mock("@/lib/organisation/portfolio-site-scope", async (original) => ({
  ...(await original<
    typeof import("@/lib/organisation/portfolio-site-scope")
  >()),
  resolveActiveSiteScope: mocks.scope,
}));
type Row = Record<string, unknown>;
const number = "PROJ-2026-0007",
  other = "PROJ-2026-0008";
function fixture(title = "Guard retrofit") {
  const organisationId = randomUUID(),
    membershipId = randomUUID(),
    siteId = randomUUID(),
    unitId = randomUUID(),
    projectId = randomUUID();
  const site: ActiveSiteContext = {
    mode: "site",
    activeSiteId: siteId,
    sites: [{ id: siteId, name: "Packing", code: "PACK" }],
    locked: false,
  };
  const project: Row = {
    id: projectId,
    organisation_id: organisationId,
    site_unit_id: siteId,
    unit_id: unitId,
    project_number: number,
    title,
    status: "draft",
    objective: "Old objective",
    priority: "normal",
    updated_at: "2026-12-01T12:00:00Z",
    created_by_membership_id: randomUUID(),
    methodology_version_id: null,
    planned_start_date: null,
    planned_end_date: null,
  };
  const second = {
    ...project,
    id: randomUUID(),
    project_number: other,
    title: "Other project",
  };
  const tables: Record<string, Row[]> = {
    ci_projects: [project, second],
    organisation_units: [
      { id: siteId, organisation_id: organisationId, name: "Packing" },
      { id: unitId, organisation_id: organisationId, name: "Line 2" },
    ],
  };
  mocks.scope.mockResolvedValue({ unitIds: [siteId, unitId] });
  const from = vi.fn((table: string) => {
    let result = tables[table] ?? [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        result = result.filter((r) => r[k] === v);
        return q;
      },
      in: (k: string, v: unknown[]) => {
        result = result.filter((r) => v.includes(r[k]));
        return q;
      },
      order: () => q,
      range: async () => ({ data: structuredClone(result), error: null }),
    };
    return q;
  });
  const mode = { lost: false, invalid: false };
  const rpc = vi.fn(async (name: string, args: Row = {}) => {
    if (name === "get_current_organisation_billing")
      return {
        data: [
          {
            organisation_id: organisationId,
            organisation_status: "active",
            billing_state: "active",
            plan_code: "professional",
          },
        ],
        error: null,
      };
    if (name !== "update_ci_project_draft") throw Error(name);
    const row = tables.ci_projects!.find(
      (r) => r.id === args.target_project_id,
    )!;
    for (const [k, v] of Object.entries(args))
      if (k !== "target_project_id") row[k.slice(7)] = v;
    row.updated_at = new Date(Date.now() + 1).toISOString();
    if (mode.lost) throw Error("lost response");
    return { data: !mode.invalid, error: null };
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal: emptyProjectCharterProposal(
      "project.edit_charter",
    ) as WorkspaceProjectCharterProposal,
    userTexts: [] as string[],
  };
  const prepare = (text: string | string[], target: string | null = null) =>
    prepareWorkspaceCiProjectCharter({
      ...c,
      userTexts: Array.isArray(text) ? text : [text],
      proposal: {
        ...c.proposal,
        project_charter: { field: null, target, value: null },
      },
    });
  return { c, project, second, tables, rpc, prepare, mode };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.permission.mockResolvedValue(true);
  mocks.scoped.mockResolvedValue(true);
  mocks.entitlement.mockResolvedValue({ ok: true });
  mocks.trial.mockResolvedValue({
    active: true,
    status: "provisioned",
    readOnly: false,
    expiresAt: "2099-01-01",
  });
});
describe("project charter", () => {
  it("generated exact names, unknown names, status, literal delimiter titles", async () => {
    let count = 0;
    const check = async (
      f: ReturnType<typeof fixture>,
      text: string,
      positive: boolean,
      target: string | null = null,
    ) => {
      count++;
      const r = await f.prepare(text, target);
      expect(r.ok, text).toBe(positive);
      expect(f.rpc).not.toHaveBeenCalled();
    };
    for (const name of [
      number,
      "Guard retrofit",
      "GUARD   RETROFIT",
      "guard retrofit",
      '"Guard retrofit"',
    ]) {
      await check(
        fixture(),
        "Set objective of " + name + " to Reduce scrap.",
        true,
      );
      for (const extension of [
        " Phase Two",
        " Team B",
        " Project X",
        " (night)",
        " + North",
        " Extended",
      ])
        await check(
          fixture(),
          "Set objective of " + name + extension + " to Reduce scrap.",
          false,
          number,
        );
    }
    for (const title of [
      "Guard to line",
      "Guard: line",
      "Guard - Line 2",
      "Operator’s guard",
      "Check if ready",
      "Guard when ready",
      "Guard unless ready",
    ])
      await check(
        fixture(title),
        "Set objective of " + title + " to Improve to target: 2 - yes?",
        true,
      );
    for (const title of ["Unknown", "BEN-2026-0007"])
      await check(
        fixture(),
        "Set objective of " + title + " to Reduce scrap",
        false,
      );
    for (const status of [
      "draft",
      "submitted",
      "approved",
      "active",
      "on_hold",
      "completed",
      "cancelled",
    ]) {
      const f = fixture();
      f.project.status = status;
      await check(
        f,
        "Set objective of " + number + " to Reduce scrap",
        status === "draft",
      );
    }
    const f = fixture();
    f.second.title = String(f.project.title);
    await check(f, "Set objective of Guard retrofit to Reduce scrap", false);
    process.stdout.write(
      "Charter name/status matrix: " + count + " rows passed\n",
    );
  });
  it("generated field synonyms, grammar and courtesy with exact content", async () => {
    const variants: Record<string, string[]> = {
      title: ["title", "name"],
      problem_statement: ["problem statement", "problem"],
      objective: ["objective"],
      expected_impact_summary: ["expected impact", "expected impact summary"],
      scope_in: ["scope in", "in scope"],
      scope_out: ["scope out", "out of scope"],
      baseline_summary: ["baseline", "baseline summary"],
      target_summary: ["target", "target summary"],
      constraints_risks: ["constraints", "constraints and risks", "risks"],
      sustainment_expectation: ["sustainment", "sustainment expectation"],
      priority: ["priority"],
    };
    const f = fixture();
    let count = 0;
    for (const [field, synonyms] of Object.entries(variants))
      for (const synonym of synonyms)
        for (const name of [number, "Guard retrofit"])
          for (const verb of ["Set", "Change", "Update", "Edit", ""]) {
            const value =
              field === "priority" ? "HIGH" : "Improve to 2: A - B; thanks?";
            const expected = field === "priority" ? "high" : value;
            const t =
              (verb ? verb + " " : "") +
              synonym +
              " of " +
              name +
              (verb ? " to " : ": ") +
              value;
            const r = await f.prepare(t);
            expect(r, t).toMatchObject({
              ok: true,
              ciProjectCharterPlan: { field, value: expected },
            });
            count++;
          }
    for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries())
      for (const end of LIFECYCLE_REQUEST_ENDINGS) {
        const sep = [" ", ", ", ". ", "; ", " — ", "… ", "\n", " - "][i % 8];
        const t =
          opening +
          " Set objective of " +
          number +
          sep +
          end +
          " to Improve  things. Thanks";
        const r = await f.prepare(t);
        expect(r, t).toMatchObject({
          ok: true,
          ciProjectCharterPlan: { value: "Improve  things. Thanks" },
        });
        count++;
      }
    for (const t of [
      "Rename Guard retrofit to New title",
      "Set Guard retrofit priority to critical",
      "Objective of Guard retrofit: New objective",
    ]) {
      expect(await f.prepare(t), t).toMatchObject({ ok: true });
      count++;
    }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write("Charter wording matrix: " + count + " rows passed\n");
  });
  it("generated correction, follow-up and withdrawals", async () => {
    let count = 0;
    const f = fixture();
    const request = "Set objective of " + number + " to New objective";
    for (const form of [
      "Use X",
      "Actually use X",
      "No, use X",
      "Actually X",
      "Make it X",
      "Change it to X",
      "Change to X",
      "Can you change it to X?",
      "Could you use X please",
      "Can we change it to X?",
      "Actually, can you change it to X?",
    ])
      for (const name of [
        other,
        "Other project",
        "Other project Phase Two",
        "PROJ-2026-9999",
      ])
        for (const card of [false, true]) {
          const reply = form.replace("X", name),
            r = await f.prepare([
              request,
              card ? "My answers: 1) Which CI Project? → " + reply : reply,
            ]);
          expect(r, reply).toMatchObject(
            name === other || name === "Other project"
              ? { ok: true, ciProjectCharterPlan: { projectId: f.second.id } }
              : { ok: false },
          );
          count++;
        }
    for (const phrase of [
      "Cancel that",
      "Never mind",
      "Not now",
      "No",
      "Actually, leave it",
      "Scratch that",
      "Cancel that, thanks",
      "Hold off",
    ]) {
      for (const reply of [phrase, "My answers: 1) Confirm? → " + phrase]) {
        const r = await f.prepare([request, reply]);
        expect(r, reply).toMatchObject({ ok: false });
        expect(r).not.toHaveProperty("questionCard");
        count++;
      }
      const r = await f.prepare(request + ". " + phrase);
      expect(r, phrase).toMatchObject({ ok: false });
      expect(r).not.toHaveProperty("questionCard");
      count++;
    }
    for (const [texts, field, value] of [
      [
        [
          "Set objective of " + number,
          "My answers: 1) What should the objective of Guard retrofit be? → Keep the line open and cancel that alarm",
        ],
        "objective",
        "Keep the line open and cancel that alarm",
      ],
      [
        [
          "Edit charter of " + number,
          "My answers: 1) Which charter field should I change? → objective",
          "New objective",
        ],
        "objective",
        "New objective",
      ],
      [
        [request, "Change the new objective to Another objective?"],
        "objective",
        "Another objective?",
      ],
      [
        [
          "Set objective",
          "My answers: 1) Which CI Project? → " + number,
          "New objective",
        ],
        "objective",
        "New objective",
      ],
    ] as const) {
      expect(await f.prepare([...texts]), texts.join("|")).toMatchObject({
        ok: true,
        ciProjectCharterPlan: { field, value },
      });
      count++;
    }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Charter correction/withdrawal matrix: " + count + " rows passed\n",
    );
  });
  it("Step 40 pending value answers preserve user prose and keep resolved project corrections", async () => {
    let count = 0;
    const f = fixture();
    for (const target of [number, "Guard retrofit"])
      for (const value of [
        "Use standard work",
        "Make it easier for operators",
        "Change the handover process",
        "Show operators the standard work",
        "What operators need is less waiting",
        "Reduce scrap",
        "Keep the line open. Never mind the old method.",
        "Show project " + number,
      ])
        for (const answer of [
          value,
          "My answers: 1) What should the objective be? → " + value,
        ]) {
          const r = await f.prepare(["Set objective of " + target, answer]);
          expect(r, answer).toMatchObject({
            ok: true,
            ciProjectCharterPlan: {
              field: "objective",
              projectId: f.project.id,
              value,
            },
          });
          count++;
        }
    for (const target of [number, "Guard retrofit"]) {
      for (const correction of [
        "Use Other project instead",
        "Can you change it to " + other + "?",
        "Actually use " + other,
      ]) {
        const r = await f.prepare([
          "Set objective of " + target,
          correction,
          "Reduce scrap",
        ]);
        expect(r, correction).toMatchObject({
          ok: true,
          ciProjectCharterPlan: {
            field: "objective",
            projectId: f.second.id,
            value: "Reduce scrap",
          },
        });
        count++;
      }
      for (const withdrawal of [
        "Never mind",
        "Cancel that",
        "Cancel that, thanks",
        "My answers: 1) What should the objective be? → Never mind",
      ]) {
        const r = await f.prepare(["Set objective of " + target, withdrawal]);
        expect(r, withdrawal).toMatchObject({ ok: false });
        expect(r).not.toHaveProperty("questionCard");
        count++;
      }
      for (const reply of [
        "Change the value to Reduce scrap. Thanks",
        "Change the new objective to Reduce scrap. Thanks",
      ]) {
        expect(
          await f.prepare(["Set objective of " + target, reply]),
          reply,
        ).toMatchObject({
          ok: true,
          ciProjectCharterPlan: {
            field: "objective",
            projectId: f.project.id,
            value: "Reduce scrap. Thanks",
          },
        });
        count++;
      }
    }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Charter pending value phrasing matrix: " + count + " rows passed\n",
    );
  });
  it("Step 40 explicit field grammar distinguishes second field labels from literal values", async () => {
    let count = 0;
    const f = fixture();
    for (const target of [number, "Guard retrofit"])
      for (const verb of ["Set", "Change", "Update", "Edit"])
        for (const label of [
          " and priority to high",
          " and set priority to high",
          " and the priority to high",
          "; priority to high",
          "; priority: high",
          " and set the priority to high",
        ]) {
          const request =
            verb + " objective of " + target + " to Reduce scrap" + label;
          expect(await f.prepare(request), request).toMatchObject({
            ok: false,
            message: "Choose one charter field per request.",
          });
          count++;
        }
    for (const target of [number, "Guard retrofit"]) {
      for (const verb of ["Set", "Change", "Update", "Edit"])
        for (const value of [
          "Standardise priority to high",
          "Set priority to high in the standard",
          "Record the priority: high",
        ]) {
          const request = verb + " objective of " + target + " to " + value;
          expect(await f.prepare(request), request).toMatchObject({
            ok: true,
            ciProjectCharterPlan: { field: "objective", value },
          });
          count++;
        }
      expect(
        await f.prepare("Set " + target + " priority to high"),
      ).toMatchObject({
        ok: true,
        ciProjectCharterPlan: { field: "priority", value: "high" },
      });
      count++;
      expect(
        await f.prepare(
          "Rename " + target + " to New guards with priority to high",
        ),
      ).toMatchObject({
        ok: true,
        ciProjectCharterPlan: {
          field: "title",
          value: "New guards with priority to high",
        },
      });
      count++;
    }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Charter second-field phrasing matrix: " + count + " rows passed\n",
    );
  });
  it("validates values and permission gates, routes only charter requests", async () => {
    const f = fixture();
    const req = "Set objective of " + number + " to New objective";
    for (const t of [
      "Set priority of " + number + " to immediate",
      "Set title of " + number + " to " + "X".repeat(201),
      "Set objective of " + number + " to " + "X".repeat(8001),
      "Set objective of " + number + " to Old objective",
      "Clear objective of " + number,
      "Set methodology of " + number + " to DMAIC",
      "Set objective of " + number + " to One and the scope in to Two",
    ]) {
      expect(await f.prepare(t), t).toMatchObject({ ok: false });
    }
    expect(await ciProjectCharterRoutingIntent(f.c, req)).toBe(true);
    for (const wording of [
      "Set the objective of PROJ-2026-0001 to Cut scrap please.",
      "Can we change the title of PROJ-2026-0001 to Reduce scrap?",
      "Rename PROJ-2026-0001 to Better title",
      "Set PROJ-2026-0001 priority to high",
      "Problem statement of PROJ-2026-0001: Scrap increasing.",
    ])
      expect(await ciProjectCharterRoutingIntent(f.c, wording), wording).toBe(
        true,
      );
    for (const t of [
      "Set objective of Guard retrofit - Phase Two to Reduce scrap",
      "Set objective of Guard retrofit - Phase Two: Reduce scrap",
    ])
      expect(await f.prepare(t), t).toMatchObject({ ok: false });
    expect(
      await f.prepare(
        "Set objective of " + number + " to Record planned dates",
      ),
    ).toMatchObject({
      ok: true,
      ciProjectCharterPlan: { value: "Record planned dates" },
    });
    expect(
      await f.prepare("Set title of " + number + " to New title "),
    ).toMatchObject({ ok: false });

    for (const t of [
      "Submit the charter for " + number,
      "Approve " + number,
      "Start " + number,
      "Show the CI Project " + number,
      "Change it to " + other,
    ])
      expect(await ciProjectCharterRoutingIntent(f.c, t), t).toBe(false);
    mocks.permission.mockResolvedValue(false);
    mocks.scoped.mockResolvedValue(false);
    expect(await f.prepare(req)).toMatchObject({ ok: false });
    f.project.created_by_membership_id = f.c.membershipId;
    expect(await f.prepare(req)).toMatchObject({ ok: true });
    mocks.trial.mockResolvedValue({
      active: true,
      status: "provisioned",
      readOnly: true,
      expiresAt: "2099-01-01",
    });
    expect(await f.prepare(req)).toMatchObject({ ok: false });
  });
  it("Step 41: routes clear and deferred charter requests by exact number or title", async () => {
    const f = fixture();
    let count = 0;
    for (const target of [number, "Guard retrofit", '"Guard retrofit"'])
      for (const preposition of ["of", "for", "on", "in"]) {
        for (const verb of ["Clear", "Remove", "Blank", "Delete"])
          for (const field of [
            "objective",
            "title",
            "problem statement",
            "priority",
          ]) {
            const wording = `${verb} the ${field} ${preposition} ${target}`;
            expect(
              await ciProjectCharterRoutingIntent(f.c, wording),
              wording,
            ).toBe(true);
            expect(await f.prepare(wording), wording).toMatchObject({
              ok: false,
              message:
                "Fields cannot be cleared from chat. Open the CI Project page.",
            });
            count++;
          }
        for (const verb of ["Set", "Change", "Update", "Edit"])
          for (const [field, value] of [
            ["methodology", "PDCA"],
            ["planned dates", "2027-01-01"],
            ["start date", "2027-01-01"],
            ["end date", "2027-01-02"],
          ]) {
            const wording = `${verb} the ${field} ${preposition} ${target} to ${value}`;
            expect(
              await ciProjectCharterRoutingIntent(f.c, wording),
              wording,
            ).toBe(true);
            expect(await f.prepare(wording), wording).toMatchObject({
              ok: false,
              message:
                "Change methodology or planned dates on the CI Project page.",
            });
            count++;
          }
      }
    for (const wording of [
      "Clear objective of Unknown",
      "Clear objective of Guard retrofit Phase Two",
      "Set methodology of Guard retrofit Phase Two to PDCA",
      "Remove the measure from Guard retrofit",
      "Remove a team member from Guard retrofit",
      "Remove the success measure on " + number,
      "Set methodology of BEN-2026-0007 to PDCA",
      "Clear the objective of BEN-2026-0007",
    ]) {
      expect(await ciProjectCharterRoutingIntent(f.c, wording), wording).toBe(
        false,
      );
      count++;
    }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Step 41 charter clear/deferred matrix: " + count + " rows passed\n",
    );
  });
  it("Step 42: routes planned start/end dates only for exact site projects", async () => {
    const f = fixture();
    let count = 0;
    const courtesies = [
      ["", ""],
      ["Can we ", "?"],
      ["Could you ", ", please?"],
      ["Please, ", "."],
      ["Hi, could you ", " thanks!"],
      ["Kindly ", ", thanks"],
    ] as const;
    for (const target of [number, "Guard retrofit", '"Guard retrofit"'])
      for (const verb of ["Set", "Change", "Update", "Edit"])
        for (const field of ["planned start date", "planned end date"])
          for (const preposition of ["of", "for", "on", "in"])
            for (const article of ["", "the "])
              for (const [opening, ending] of courtesies) {
                const wording = `${opening}${verb} ${article}${field} ${preposition} ${target} to 2026-01-05${ending}`;
                expect(
                  await ciProjectCharterRoutingIntent(f.c, wording),
                  wording,
                ).toBe(true);
                expect(await f.prepare(wording), wording).toMatchObject({
                  ok: false,
                  message:
                    "Change methodology or planned dates on the CI Project page.",
                });
                count++;
              }
    for (const target of [
      "the audit",
      "training",
      "the training session",
      "Unknown",
      "Guard retrofit Phase Two",
      "Guard retrofit + North",
      "PROJ-2026-9999",
      number + " Phase Two",
    ])
      for (const field of ["planned start date", "planned end date"])
        for (const [opening, ending] of courtesies) {
          const wording = `${opening}set the ${field} of ${target} to Monday${ending}`;
          expect(
            await ciProjectCharterRoutingIntent(f.c, wording),
            wording,
          ).toBe(false);
          count++;
        }
    // Another site's project must not be recognised by the new grammar.
    f.project.site_unit_id = randomUUID();
    for (const target of [number, "Guard retrofit"])
      for (const field of ["planned start date", "planned end date"]) {
        const wording = `Set ${field} of ${target} to 2026-01-05`;
        expect(await ciProjectCharterRoutingIntent(f.c, wording), wording).toBe(
          false,
        );
        count++;
      }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Step 42 planned date routing matrix: " + count + " rows passed\n",
    );
  });

  it("Step 41: trims only non-title outer whitespace across all value paths", async () => {
    const f = fixture();
    let count = 0;
    for (const target of [number, "Guard retrofit"])
      for (const field of [
        "objective",
        "problem statement",
        "expected impact",
        "scope in",
        "scope out",
        "baseline summary",
        "target summary",
        "constraints and risks",
        "sustainment expectation",
        "priority",
      ])
        for (const whitespace of ["  ", "\n", "\t "]) {
          const value =
            field === "priority"
              ? "HIGH"
              : "Reduce  scrap.\nKeep  the line moving. Thanks.";
          const expected = field === "priority" ? "high" : value;
          const padded = whitespace + value + whitespace;
          const request = `Set ${field} of ${target}`;
          for (const wording of [
            [request + " to " + padded],
            [request, padded],
            [
              request,
              "My answers: 1) What should the " + field + " be? → " + padded,
            ],
            [request + " to Different", "Change the value to " + padded],
            [request, "Change the value to " + padded],
          ]) {
            expect(
              await f.prepare(wording),
              JSON.stringify(wording),
            ).toMatchObject({
              ok: true,
              ciProjectCharterPlan: { value: expected },
            });
            count++;
          }
        }
    for (const target of [number, "Guard retrofit"])
      for (const wording of [
        ["Set title of " + target + " to New title "],
        ["Set title of " + target + " to  New title"],
        ["Set title of " + target, " New title "],
        [
          "Set title of " + target,
          "My answers: 1) What should the title be? → New title ",
        ],
        ["Set title of " + target, "Change the value to New title "],
        ["Set title of " + target, "Change the value to  New title"],
      ]) {
        expect(await f.prepare(wording), JSON.stringify(wording)).toMatchObject(
          { ok: false },
        );
        count++;
      }
    expect(f.rpc).not.toHaveBeenCalled();
    process.stdout.write(
      "Step 41 charter whitespace matrix: " + count + " rows passed\n",
    );
  });
  it("writes one field only, recovers read-only and rejects stale/changed snapshots", async () => {
    for (const lost of [false, true]) {
      const f = fixture(),
        r = await f.prepare("Set objective of " + number + " to New objective");
      expect(r.ok).toBe(true);
      if (!r.ok) throw Error(r.message);
      const token = randomUUID();
      f.mode.lost = lost;
      expect(
        await applyWorkspaceCiProjectCharter(
          f.c,
          r.ciProjectCharterPlan,
          token,
        ),
      ).toMatchObject({ ok: true, id: f.project.id });
      expect(f.rpc).toHaveBeenCalledExactlyOnceWith("update_ci_project_draft", {
        target_project_id: f.project.id,
        target_objective: "New objective",
      });
      expect(
        await applyWorkspaceCiProjectCharter(
          f.c,
          r.ciProjectCharterPlan,
          token,
        ),
      ).toMatchObject({ ok: true, alreadyCreated: true });
      expect(
        await validateCiProjectCharterReceipt(
          f.c,
          r.ciProjectCharterPlan,
          String(f.project.id),
        ),
      ).toMatchObject({ ok: true });
      f.project.priority = "critical";
      expect(
        await validateCiProjectCharterReceipt(
          f.c,
          r.ciProjectCharterPlan,
          String(f.project.id),
        ),
      ).toMatchObject({ ok: false });
      expect(f.rpc).toHaveBeenCalledTimes(1);
    }
    const f = fixture(),
      r = await f.prepare("Set objective of " + number + " to New objective");
    if (!r.ok) throw Error(r.message);
    f.project.priority = "critical";
    expect(
      await applyWorkspaceCiProjectCharter(
        f.c,
        r.ciProjectCharterPlan,
        randomUUID(),
      ),
    ).toMatchObject({ ok: false });
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
