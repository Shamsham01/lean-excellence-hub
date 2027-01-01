import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  type WorkspaceProjectMetricProposal,
  emptyProjectMetricProposal,
} from "@/platform/ai/workspace-interactive";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  prepareWorkspaceCiProjectMetric,
  applyWorkspaceCiProjectMetric,
  validateCiProjectMetricReceipt,
  ciProjectMetricRoutingIntent,
  ciProjectMetricOutOfScope,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-metric-plan";

import { ciProjectMeasurementRoutingIntent } from "@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan";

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
  const second: Row = {
    ...project,
    id: randomUUID(),
    project_number: other,
    title: "Other project",
  };
  const tables: Record<string, Row[]> = {
    ci_projects: [project, second],
    ci_project_metrics: [],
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
    if (name !== "create_ci_project_metric") throw Error(name);
    const id = randomUUID();
    tables.ci_project_metrics!.push({
      id,
      organisation_id: organisationId,
      project_id: args.target_project_id,
      metric_key: args.target_metric_key,
      display_name: args.target_display_name,
      unit_label: args.target_unit_label ?? null,
      baseline_value: args.target_baseline_value ?? null,
      target_value: args.target_target_value ?? null,
      archived_at: null,
      created_by_membership_id: membershipId,
      created_at: new Date(Date.now() + 1).toISOString(),
      updated_at: new Date(Date.now() + 1).toISOString(),
      is_locked: false,
    });
    if (mode.lost) throw Error("lost response");
    return { data: mode.invalid ? false : id, error: null };
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal: emptyProjectMetricProposal(
      "project.add_metric",
    ) as WorkspaceProjectMetricProposal,
    userTexts: [] as string[],
  };
  const prepare = (
    text: string | string[],
    target: string | null = null,
    awaiting?: string,
  ) =>
    prepareWorkspaceCiProjectMetric({
      ...c,
      ...(awaiting ? { awaiting } : {}),
      userTexts: Array.isArray(text) ? text : [text],
      proposal: {
        ...c.proposal,
        project_metric: {
          name: null,
          target,
          unit: null,
          baseline: null,
          target_value: null,
        },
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

const proposal = (name: string, project = number) =>
  "Add a success measure called " + name + " to " + project;
const option = (prompt: string, answer: string) =>
  "My answers: 1) " + prompt + " → " + answer;
function value(r: Awaited<ReturnType<ReturnType<typeof fixture>["prepare"]>>) {
  if (!r.ok) throw Error(r.message);
  return r.ciProjectMetricPlan;
}
function prompt(r: Awaited<ReturnType<ReturnType<typeof fixture>["prepare"]>>) {
  if (r.ok) throw Error("Unexpected proposal");
  return "questionCard" in r ? r.questionCard?.questions[0]?.prompt : undefined;
}

describe("project success measure", () => {
  it("generated literal and longer unknown project names, decorated names, every status", async () => {
    let rows = 0;
    for (const target of [
      number,
      "Guard retrofit",
      "GUARD    RETROFIT",
      "guard retrofit",
      '"Guard retrofit"',
      "the Guard retrofit project",
    ]) {
      const f = fixture();
      expect(value(await f.prepare(proposal("Scrap", target))).projectId).toBe(
        f.project.id,
      );
      rows++;
      for (const suffix of [
        " Phase Two",
        " Team B",
        " Project X",
        " Extended",
        " (night)",
        " + North",
      ]) {
        expect(
          (await f.prepare(proposal("Scrap", target + suffix), number)).ok,
          target + suffix,
        ).toBe(false);
        rows++;
      }
      expect(f.rpc).not.toHaveBeenCalled();
    }
    for (const title of [
      "Guard to Line 2",
      "Guard for line",
      "Guard on Line 2",
      "Guard: Line 2",
      "Guard - Line 2",
      "Operator’s guard",
      "Check if ready",
      "Guard when ready",
      "Guard unless ready",
      "Thanks for packing",
      "Guard retrofit please",
      "Guard retrofit?",
      "Guard retrofit, unit North",
    ]) {
      const f = fixture(title);
      expect(
        value(await f.prepare(proposal("Flow to line on target", title)))
          .projectId,
      ).toBe(f.project.id);
      rows++;
    }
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
      expect((await f.prepare(proposal("Scrap"))).ok, status).toBe(
        ["draft", "submitted", "approved"].includes(status),
      );
      rows++;
    }
    const f = fixture();
    for (const target of ["Unknown title", "BEN-2026-0007", "PROJ-2026-9999"]) {
      expect((await f.prepare(proposal("Scrap", target), number)).ok).toBe(
        false,
      );
      rows++;
    }
    f.second.title = f.project.title;
    expect((await f.prepare(proposal("Scrap", "Guard retrofit"))).ok).toBe(
      false,
    );
    rows++;
    expect((await f.prepare(proposal("Scrap", number))).ok).toBe(true);
    rows++;
    const first = fixture("Guard retrofit, unit North");
    first.second.title = "Guard retrofit";
    expect(
      value(
        await first.prepare(proposal("Scrap", "Guard retrofit, unit North")),
      ).projectId,
    ).toBe(first.project.id);
    rows++;
    const options = await first.prepare("Add a metric called Scrap");
    if (options.ok || !("questionCard" in options))
      throw Error("Expected a project card");
    const offered = options.questionCard!.questions[0]!.options.find((o) =>
      o.label.includes(number),
    )!;
    expect(
      value(
        await first.prepare([
          "Add a metric called Scrap",
          option("Which CI Project?", offered.value!),
        ]),
      ).projectId,
    ).toBe(first.project.id);
    rows++;
    console.info("Step 40 name/status rows:", rows);
  }, 30000);

  it("generated every grammar synonym and conversational opening/ending with labelled options", async () => {
    const f = fixture(),
      failures: string[] = [];
    let rows = 0;
    const checks = async (request: string, expectedName = "Scrap rate") => {
      rows++;
      const r = await f.prepare(request);
      if (
        !r.ok ||
        r.ciProjectMetricPlan.name !== expectedName ||
        r.ciProjectMetricPlan.projectId !== f.project.id
      )
        failures.push(
          request + " => " + (r.ok ? r.ciProjectMetricPlan.name : r.message),
        );
    };
    const separators = [
      " ",
      ", ",
      ". ",
      " ; ",
      " - ",
      "... ",
      "… ",
      "\n",
      "! ",
      "? ",
    ];
    let rotated = 0;
    for (const target of [number, "Guard retrofit"]) {
      for (const noun of ["success measure", "measure", "metric", "kpi"]) {
        for (const verb of ["Add", "Create"]) {
          for (const delimiter of ["to", "for", "on", "in"]) {
            for (const named of ["", "called ", "named "]) {
              const req =
                verb +
                " a new " +
                noun +
                " " +
                named +
                "Scrap rate " +
                delimiter +
                " " +
                target;
              await checks(req);
              const i = rotated++;
              await checks(
                LIFECYCLE_REQUEST_OPENINGS[
                  i % LIFECYCLE_REQUEST_OPENINGS.length
                ]! +
                  separators[i % separators.length]! +
                  req +
                  separators[(i + 3) % separators.length] +
                  LIFECYCLE_REQUEST_ENDINGS[
                    (i + 5) % LIFECYCLE_REQUEST_ENDINGS.length
                  ],
              );
            }
          }
        }
        await checks("Add " + target + " a " + noun + " called Scrap rate");
      }
      for (const [i, opening] of LIFECYCLE_REQUEST_OPENINGS.entries()) {
        await checks(
          opening +
            separators[i % separators.length] +
            proposal("Scrap rate", target),
        );
      }
      for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries()) {
        await checks(
          proposal("Scrap rate", target) +
            separators[i % separators.length] +
            ending,
        );
      }
      for (const name of [
        "Thanks",
        "Please check?",
        "scrap; rework",
        "baseline variation",
        "Flow to line for packing on time",
        "cycle time - seconds",
      ]) {
        await checks(proposal(name, target), name);
      }
      for (const ordered of [
        "unit kg, baseline -1.25, target 4.50",
        "target 4.50, baseline -1.25, unit kg",
        "baseline -1.25, target 4.50, unit kg",
        "unit kg, target 4.50, baseline -1.25",
        "baseline -1.25, unit kg, target 4.50",
        "target 4.50, unit kg, baseline -1.25",
      ]) {
        const r = value(
          await f.prepare(proposal("Scrap rate", target) + " with " + ordered),
        );
        rows++;
        expect([r.unit, r.baseline, r.targetValue]).toEqual([
          "kg",
          "-1.25",
          "4.50",
        ]);
      }
    }
    expect(failures).toEqual([]);
    expect(f.rpc).not.toHaveBeenCalled();
    console.info("Step 40 wording rows:", rows);
  }, 30000);

  it("guided questions are one at a time; answers are authored, not inferred", async () => {
    let rows = 0;
    for (const name of [
      "Use standard work",
      "Make it easier",
      "Change the handover process",
      "Show operators",
      "What operators need",
      "Scrap; rework",
      "Please",
    ]) {
      for (const target of [
        number,
        "Guard retrofit",
        "the Guard retrofit project",
      ]) {
        const f = fixture();
        const a = await f.prepare("Add a metric");
        rows++;
        expect(prompt(a)).toBe(
          "Which CI Project should I add the success measure to?",
        );
        for (const reply of [
          target,
          option(
            "Which CI Project should I add the success measure to?",
            target,
          ),
        ]) {
          const b = await f.prepare(["Add a metric", reply]);
          rows++;
          expect(prompt(b)).toMatch(/^What should the success measure/);
          for (const answer of [
            name,
            option(
              "What should the success measure on project be called?",
              name,
            ),
          ]) {
            const r = value(
              await f.prepare(
                ["Add a metric", reply, answer],
                null,
                "project_metric_name",
              ),
            );
            rows++;
            expect(r.name).toBe(name);
            expect([r.unit, r.baseline, r.targetValue]).toEqual([
              null,
              null,
              null,
            ]);
          }
        }
        expect(f.rpc).not.toHaveBeenCalled();
      }
    }
    console.info("Step 40 guided rows:", rows);
  }, 30000);

  it("Step 42 generated labelled optional answers retain values while asking for the name", async () => {
    let rows = 0;
    for (const target of [number, "Guard retrofit"]) {
      const f = fixture();
      const start = "Add a success measure to " + target;
      const nameQuestion = await f.prepare(start);
      const namePrompt = prompt(nameQuestion)!;
      expect(namePrompt).toMatch(/^What should the success measure/);
      rows++;
      for (const [field, answer, key] of [
        ["target", "10", "targetValue"],
        ["target value", "4.50", "targetValue"],
        ["baseline", "-12.50", "baseline"],
        ["unit", "%", "unit"],
      ] as const) {
        for (const wording of [
          field + (field === "unit" ? ": " : " ") + answer,
          "Set " + field + " to " + answer,
          "Set the " + field + " to " + answer,
          "Could you set " + field + " to " + answer,
        ]) {
          for (const reply of [wording, option(namePrompt, wording)]) {
            const pending = await f.prepare(
              [start, reply],
              null,
              "project_metric_name",
            );
            expect(prompt(pending), reply).toBe(namePrompt);
            rows++;
            for (const suppliedName of [
              "Scrap rate",
              option(namePrompt, "Scrap rate"),
            ]) {
              const r = value(
                await f.prepare(
                  [start, reply, suppliedName],
                  null,
                  "project_metric_name",
                ),
              );
              expect(r.name, reply).toBe("Scrap rate");
              expect(r[key], reply).toBe(answer);
              rows++;
            }
          }
        }
      }
      for (const field of ["target", "baseline"]) {
        for (const bad of ["1e3", "NaN", "2%", "1,000", "wrong"]) {
          for (const wording of [
            field + ": " + bad,
            "Set " + field + " to " + bad,
          ]) {
            for (const reply of [wording, option(namePrompt, wording)]) {
              const pending = await f.prepare(
                [start, reply],
                null,
                "project_metric_name",
              );
              const ambiguousPrompt = prompt(pending)!;
              expect(ambiguousPrompt, reply).toMatch(
                /^Is “.*” the name of the success measure\?$/,
              );
              const choice = option(ambiguousPrompt, "No, set the " + field);
              const fieldQuestion = await f.prepare(
                [start, reply, choice],
                null,
                "project_metric_confirmation",
              );
              const numberPrompt = prompt(fieldQuestion)!;
              expect(numberPrompt, reply).toBe(
                "Enter a number such as 12 or 4.5.",
              );
              rows++;
              for (const corrected of ["4.50", option(numberPrompt, "4.50")]) {
                const history = [start, reply, choice, corrected];
                expect(
                  prompt(
                    await f.prepare(history, null, "project_metric_number"),
                  ),
                ).toBe(namePrompt);
                rows++;
                const r = value(
                  await f.prepare(
                    [...history, "Scrap rate"],
                    null,
                    "project_metric_name",
                  ),
                );
                expect(r.name).toBe("Scrap rate");
                expect(field === "target" ? r.targetValue : r.baseline).toBe(
                  "4.50",
                );
                rows++;
              }
            }
          }
        }
      }
      // Several labelled answers accumulate rather than replacing each other.
      const r = value(
        await f.prepare(
          [start, "Set target to 10", "baseline 12", "unit: %", "Scrap rate"],
          null,
          "project_metric_name",
        ),
      );
      expect([r.name, r.targetValue, r.baseline, r.unit]).toEqual([
        "Scrap rate",
        "10",
        "12",
        "%",
      ]);
      rows++;
      expect(f.rpc).not.toHaveBeenCalled();
    }
    console.info("Step 42 labelled optional answer rows:", rows);
  }, 30000);

  it("Step 43 ambiguity, incomplete decimal and guided courtesy matrix", async () => {
    let rows = 0;
    for (const target of [number, "Guard retrofit"]) {
      const f = fixture();
      const start = "Add a success measure to " + target;
      const namePrompt = prompt(await f.prepare(start))!;
      for (const [name, field, key, fieldValue] of [
        ["Unit of measure", "unit", "unit", "kg"],
        ["Target to actual variance", "target", "targetValue", "10"],
        ["Target is too high", "target", "targetValue", "10"],
        ["Baseline of production", "baseline", "baseline", "4.5"],
        ["unit = twenty characters here", "unit", "unit", "%"],
        ["unit: longerthan12chars", "unit", "unit", "kg"],
      ] as const) {
        for (const reply of [name, option(namePrompt, name)]) {
          const pending = await f.prepare(
            [start, reply],
            null,
            "project_metric_name",
          );
          const q = prompt(pending)!;
          expect(q).toBe(`Is “${name}” the name of the success measure?`);
          rows++;
          for (const choice of [
            "Yes",
            option(q, "Yes"),
            "Yes, use it as the name",
            option(q, "Yes, use it as the name"),
          ]) {
            const plan = value(
              await f.prepare(
                [start, reply, choice],
                null,
                "project_metric_confirmation",
              ),
            );
            expect(plan.name).toBe(name);
            expect(plan[key]).toBeNull();
            rows++;
          }
          for (const choice of [
            "No",
            option(q, "No"),
            "No, set the " + field,
            option(q, "No, set the " + field),
          ]) {
            const ask = await f.prepare(
              [start, reply, choice],
              null,
              "project_metric_confirmation",
            );
            expect(prompt(ask)).toBe(
              field === "unit"
                ? "What unit should I use?"
                : "Enter a number such as 12 or 4.5.",
            );
            rows++;
            if (field !== "unit") {
              for (const invalid of ["7.", option(prompt(ask)!, "7.")]) {
                expect(
                  prompt(
                    await f.prepare(
                      [start, reply, choice, invalid],
                      null,
                      "project_metric_number",
                    ),
                  ),
                ).toBe("Enter a number such as 12 or 4.5.");
                rows++;
              }
            }
            for (const answer of [
              fieldValue,
              option(prompt(ask)!, fieldValue),
            ]) {
              const history = [start, reply, choice, answer];
              expect(
                prompt(
                  await f.prepare(
                    history,
                    null,
                    field === "unit"
                      ? "project_metric_unit"
                      : "project_metric_number",
                  ),
                ),
              ).toBe(namePrompt);
              const plan = value(
                await f.prepare(
                  [...history, "Scrap rate"],
                  null,
                  "project_metric_name",
                ),
              );
              expect(plan.name).toBe("Scrap rate");
              expect(plan[key]).toBe(fieldValue);
              rows++;
            }
          }
        }
      }
      for (const [field, key] of [
        ["baseline", "baseline"],
        ["target", "targetValue"],
      ] as const) {
        for (const n of ["7.", "7.0", "7.50"]) {
          const reply = field + " is " + n;
          for (const text of [reply, option(namePrompt, reply)]) {
            const history = [start, text];
            const q = prompt(
              await f.prepare(history, null, "project_metric_name"),
            );
            expect(q).toBe(
              n === "7." ? "Enter a number such as 12 or 4.5." : namePrompt,
            );
            const planHistory = n === "7." ? [...history, "7.0"] : history;
            expect(
              value(
                await f.prepare(
                  [...planHistory, "Scrap rate"],
                  null,
                  "project_metric_name",
                ),
              )[key],
            ).toBe(n === "7." ? "7.0" : n);
            rows++;
          }
          for (const history of [
            [start + ", " + reply],
            [proposal("Scrap rate", target) + ", " + reply],
            [proposal("Scrap rate", target), "Set " + field + " to " + n],
            [
              proposal("Scrap rate", target) + ", " + field + ": wrong",
              option(
                "Enter a number such as 12 or 4.5.",
                "Set " + field + " to " + n,
              ),
            ],
          ]) {
            const result = await f.prepare(history);
            if (n === "7.")
              expect(prompt(result)).toBe("Enter a number such as 12 or 4.5.");
            else if (history[0]!.startsWith(start))
              expect(prompt(result)).toBe(namePrompt);
            else expect(value(result)[key]).toBe(n);
            rows++;
          }
        }
      }
      for (const [reply, expected] of [
        ["Please use Unit price", "Unit price"],
        ["Could you use Unit price", "Unit price"],
        ["Please call it Unit price", "Unit price"],
        ["Could you name it Unit price", "Unit price"],
        ["“Please use Unit price”", "Please use Unit price"],
        ["Please set target to 10", null],
      ] as const) {
        for (const text of [reply, option(namePrompt, reply)]) {
          const history = [start, text];
          const result = await f.prepare(history, null, "project_metric_name");
          if (expected === null) {
            expect(prompt(result)).toBe(namePrompt);
            expect(
              value(
                await f.prepare(
                  [...history, "Scrap rate"],
                  null,
                  "project_metric_name",
                ),
              ).targetValue,
            ).toBe("10");
          } else expect(value(result).name).toBe(expected);
          rows++;
        }
      }
      expect(f.rpc).not.toHaveBeenCalled();
    }
    console.info("Step 43 metric leftovers rows:", rows);
  }, 30000);

  it("Step 42 joined measure names require confirmation unless quoted", async () => {
    let rows = 0;
    for (const target of [number, "Guard retrofit"]) {
      const f = fixture();
      const unnamed = "Add a success measure to " + target;
      const namePrompt = prompt(await f.prepare(unnamed))!;
      for (const name of [
        "Scrap rate and Defects",
        "Scrap rate, Defects",
        "Scrap rate AND Defects",
      ]) {
        const starts = [
          [proposal(name, target)],
          ["Add " + target + " a metric called " + name],
          [unnamed, name],
          [unnamed, option(namePrompt, name)],
          [
            "Add a metric called Scrap to " + target,
            "Change the name to " + name,
          ],
        ];
        for (const start of starts) {
          const pending = await f.prepare(
            start,
            null,
            start.length === 1 ? undefined : "project_metric_name",
          );
          expect(pending.ok, start.join(" // ")).toBe(false);
          if (pending.ok || !pending.questionCard)
            throw Error("Missing confirmation");
          const question = pending.questionCard.questions[0]!;
          expect(question.field_key).toBe("project_metric_confirmation");
          expect(question.prompt).toBe(
            "Should I add “" + name + "” as one success measure?",
          );
          expect(question.options.map((o) => o.label)).toEqual([
            "Yes, one measure",
            "No, add them one at a time",
          ]);
          rows++;
          for (const yes of [
            "Yes",
            "Yes, one measure",
            option(question.prompt, "Yes, one measure"),
          ]) {
            const r = value(
              await f.prepare(
                [...start, yes],
                null,
                "project_metric_confirmation",
              ),
            );
            expect(r.name, yes).toBe(name);
            rows++;
          }
          for (const no of [
            "No",
            "No, add them one at a time",
            option(question.prompt, "No, add them one at a time"),
          ]) {
            const refused = await f.prepare(
              [...start, no],
              null,
              "project_metric_confirmation",
            );
            expect(refused.ok, no).toBe(false);
            expect(refused.ok ? "" : refused.message).toBe(
              "Add one success measure per request.",
            );
            expect(prompt(refused)).toBeUndefined();
            rows++;
          }
          const unknown = await f.prepare(
            [...start, option(question.prompt, "Maybe")],
            null,
            "project_metric_confirmation",
          );
          expect(prompt(unknown)).toBe(question.prompt);
          rows++;
        }
        for (const [open, close] of [
          ['"', '"'],
          ["“", "”"],
          ["'", "'"],
          ["‘", "’"],
        ]) {
          const quoted = open + name + close;
          for (const start of [
            [proposal(quoted, target)],
            [unnamed, quoted],
            [unnamed, option(namePrompt, quoted)],
          ]) {
            expect(
              value(await f.prepare(start, null, "project_metric_name")).name,
            ).toBe(name);
            rows++;
          }
        }
        const plural = await f.prepare(
          "Add success measures " + name + " to " + target,
        );
        expect(plural.ok).toBe(false);
        expect(plural.ok ? "" : plural.message).toBe(
          "Add only one success measure per request.",
        );
        expect(prompt(plural)).toBeUndefined();
        rows++;
      }
      const unselected = "Add a metric called Scrap rate and Defects";
      expect(prompt(await f.prepare(unselected))).toBe(
        "Which CI Project should I add the success measure to?",
      );
      rows++;
      const confirmationPrompt =
        "Should I add “Scrap rate and Defects” as one success measure?";
      for (const reply of [target, option("Which CI Project?", target)]) {
        expect(prompt(await f.prepare([unselected, reply]))).toBe(
          confirmationPrompt,
        );
        rows++;
        expect(prompt(await f.prepare([unselected, "Yes", reply]))).toBe(
          confirmationPrompt,
        );
        rows++;
      }
      expect(f.rpc).not.toHaveBeenCalled();
    }
    console.info("Step 42 joined-name confirmation rows:", rows);
  }, 30000);

  it("invalid input, duplicate and archived names", async () => {
    const f = fixture();
    let rows = 0;
    for (const name of ["", " ".repeat(4), "x".repeat(161)]) {
      expect((await f.prepare(proposal(name))).ok).toBe(false);
      rows++;
    }
    for (const field of ["baseline", "target"]) {
      for (const bad of [
        "1,000",
        "2%",
        "4 kg",
        "1e3",
        "NaN",
        "Infinity",
        "4..5",
      ]) {
        const r = await f.prepare(proposal("Scrap") + ", " + field + " " + bad);
        rows++;
        expect(prompt(r)).toBe("Enter a number such as 12 or 4.5.");
      }
      for (const unset of ["none", "skip", "no unit"]) {
        const r = value(
          await f.prepare(proposal("Scrap") + ", " + field + " " + unset),
        );
        rows++;
        expect(field === "baseline" ? r.baseline : r.targetValue).toBeNull();
      }
    }
    const existing = {
      id: randomUUID(),
      organisation_id: f.c.organisationId,
      project_id: f.project.id,
      metric_key: "old",
      display_name: " SCRAP ",
      archived_at: null,
    };
    f.tables.ci_project_metrics!.push(existing);
    expect((await f.prepare(proposal("Scrap"))).ok).toBe(false);
    rows++;
    Object.assign(existing, { archived_at: "2026-12-01" });
    expect((await f.prepare(proposal("Scrap"))).ok).toBe(true);
    rows++;
    expect(
      value(await f.prepare(proposal("  Scrap  ") + ", unit    kg / h   "))
        .unit,
    ).toBe("kg / h");
    rows++;
    expect(f.rpc).not.toHaveBeenCalled();
    console.info("Step 40 value rows:", rows);
  }, 30000);

  it("withdrawals and project/field corrections never silently fall back", async () => {
    let rows = 0;
    for (const target of [number, "Guard retrofit"]) {
      const f = fixture();
      const req = proposal("Scrap", target);
      for (const verb of [
        "Use",
        "Actually use",
        "No, use",
        "Make it",
        "Change it to",
        "Change to",
        "Can you change it to",
        "Could you use",
      ]) {
        for (const correction of [
          other,
          "Other project",
          "PROJ-2026-9999",
          "Other project Phase Two",
        ]) {
          for (const end of ["", " please"]) {
            const text = verb + " " + correction + end;
            for (const follow of [text, option("Which CI Project?", text)]) {
              const r = await f.prepare([req, follow]);
              rows++;
              if ([other, "Other project"].includes(correction))
                expect(value(r).projectId, text).toBe(f.second.id);
              else expect(r.ok, text).toBe(false);
            }
          }
        }
      }
      for (const [field, v, key] of [
        ["name", "Defects", "name"],
        ["unit", "%", "unit"],
        ["baseline", "-1.5", "baseline"],
        ["target", "4.50", "targetValue"],
      ] as const) {
        for (const intro of [
          "Change the ",
          "Can you change the ",
          "Could you set ",
        ]) {
          const text = intro + field + " to " + v;
          for (const follow of [text, option("Confirm?", text)]) {
            const r = value(await f.prepare([req, follow]));
            rows++;
            expect(r[key]).toBe(v);
          }
        }
      }
      for (const withdrawal of [
        "Cancel that",
        "Never mind",
        "Not now",
        "Hold off",
        "Cancel the request",
        "Cancel that, thanks",
        "Scratch that",
        "Actually, leave it",
      ]) {
        for (const start of [
          req,
          "Add a measure",
          "Add a metric to " + target,
        ]) {
          for (const follow of [
            withdrawal,
            option("What should the success measure be called?", withdrawal),
          ]) {
            const r = await f.prepare([start, follow]);
            rows++;
            expect(r.ok).toBe(false);
            expect(prompt(r)).toBeUndefined();
          }
        }
      }
      for (const form of [
        "Use",
        "Actually use",
        "No, use",
        "Make it",
        "Change it to",
        "Change to",
        "Can you change it to",
        "Could you use",
      ]) {
        for (const ending of ["", " please"]) {
          for (const target of [other, "Other project"]) {
            const follow = form + " " + target + ending;
            // Model repeating old target never overrides the actual correction.
            expect((await f.prepare([req, follow], number)).ok).toBe(false);
            rows++;
            f.second.status = "active";
            for (const answer of [
              follow,
              option("Which CI Project?", follow),
            ]) {
              expect((await f.prepare([req, answer])).ok).toBe(false);
              rows++;
            }
            f.second.status = "draft";
          }
          const duplicate = {
            ...f.second,
            id: randomUUID(),
            project_number: "PROJ-2026-9998",
          };
          f.tables.ci_projects!.push(duplicate);
          for (const answer of [
            form + " Other project" + ending,
            option("Which CI Project?", form + " Other project" + ending),
          ]) {
            expect((await f.prepare([req, answer])).ok).toBe(false);
            rows++;
          }
          f.tables.ci_projects!.pop();
        }
      }
      f.second.status = "active";
      expect((await f.prepare([req, "Use " + other + " instead"])).ok).toBe(
        false,
      );
      rows++;
      expect(
        (await f.prepare([req, "Use " + other + " instead"], number)).ok,
      ).toBe(false);
      rows++;
      expect(f.rpc).not.toHaveBeenCalled();
    }
    console.info("Step 40 correction/withdrawal rows:", rows);
  }, 30000);

  it("routing refuses unrelated and unsupported actions without writing", async () => {
    const f = fixture();
    for (const text of [
      "Show project metrics",
      "Add a containment measure to PS-0007",
      "Set objective of Guard retrofit to add measure",
      "Start Guard retrofit",
      "Submit forecast for BEN-2026-1",
    ])
      expect(await ciProjectMetricRoutingIntent(f.c, text), text).toBe(false);
    for (const text of [
      "Add a measure",
      "Create a metric called Scrap to Guard retrofit",
      "Record measurement for " + number,
      "Remove a metric from " + number,
      "Edit a success measure on " + number,
    ])
      expect(await ciProjectMetricRoutingIntent(f.c, text), text).toBe(true);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("keeps metric creation and other modules distinct from measurement recording", async () => {
    const f = fixture();
    const cases = [
      ["Record a measurement on " + number, true, true],
      ["Record a reading of 4.5 for Scrap on " + number, true, false],
      ["Record Scrap on " + number + " as 4.5", true, false],
      ["Can we record a measurement for Scrap on Guard retrofit?", true, true],
      ["Add metric Scrap to " + number, false, false],
      ["Remove a metric from " + number, false, true],
      ["Edit a success measure on " + number, false, true],
      ["Show metrics on " + number, false, false],
      ["Add a containment measure to PS-0007", false, false],
    ] as const;
    for (const [text, measurement, oldBlock] of cases) {
      expect(await ciProjectMeasurementRoutingIntent(f.c, text), text).toBe(
        measurement,
      );
      expect(ciProjectMetricOutOfScope(text), text).toBe(oldBlock);
    }
    expect(f.rpc).not.toHaveBeenCalled();
    console.info("Step 41 metric routing rows:", cases.length);
  });
  it("creator and scoped access, exact RPC, stale snapshot, receipt and read-only recovery", async () => {
    for (const status of ["draft", "submitted", "approved"]) {
      const f = fixture();
      f.project.status = status;
      mocks.scoped.mockResolvedValue(false);
      expect((await f.prepare(proposal("Scrap"))).ok).toBe(false);
      f.project.created_by_membership_id = f.c.membershipId;
      const plan = value(
        await f.prepare(proposal("Scrap") + ", unit kg, baseline -3.50"),
      );
      expect(f.rpc).not.toHaveBeenCalled();
      f.mode.lost = true;
      const applied = await applyWorkspaceCiProjectMetric(
        f.c,
        plan,
        randomUUID(),
      );
      expect(applied.ok).toBe(true);
      expect(f.rpc).toHaveBeenCalledExactlyOnceWith(
        "create_ci_project_metric",
        {
          target_project_id: f.project.id,
          target_metric_key: plan.metricKey,
          target_display_name: "Scrap",
          target_unit_label: "kg",
          target_baseline_value: "-3.50",
        },
      );
      if (!applied.ok) throw Error(applied.message);
      expect(
        (await validateCiProjectMetricReceipt(f.c, plan, applied.id)).ok,
      ).toBe(true);
      f.project.status = "active";
      expect(
        (await validateCiProjectMetricReceipt(f.c, plan, applied.id)).ok,
      ).toBe(false);
    }
    const f = fixture();
    mocks.scoped.mockResolvedValue(true);
    const plan = value(await f.prepare(proposal("Scrap")));
    f.project.updated_at = "2026-12-30T00:00:00Z";
    expect(
      (await applyWorkspaceCiProjectMetric(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("rechecks subscription, scope, module and trial eligibility", async () => {
    const f = fixture();
    const plan = value(await f.prepare(proposal("Scrap")));
    mocks.entitlement.mockResolvedValue({
      ok: false,
      error: "Projects entitlement required",
    });
    expect((await f.prepare(proposal("Scrap"))).ok).toBe(false);
    expect(
      (await applyWorkspaceCiProjectMetric(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    mocks.entitlement.mockResolvedValue({ ok: true });
    mocks.trial.mockResolvedValue({
      active: true,
      readOnly: true,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    expect((await f.prepare(proposal("Scrap"))).ok).toBe(false);
    expect(
      (await applyWorkspaceCiProjectMetric(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    mocks.trial.mockResolvedValue({
      active: true,
      readOnly: false,
      status: "provisioned",
      expiresAt: "2099-01-01",
    });
    mocks.scope.mockResolvedValue({ unitIds: [] });
    expect((await f.prepare(proposal("Scrap"))).ok).toBe(false);
    expect(
      (await applyWorkspaceCiProjectMetric(f.c, plan, randomUUID())).ok,
    ).toBe(false);
    expect(f.rpc).not.toHaveBeenCalled();
  });
});
