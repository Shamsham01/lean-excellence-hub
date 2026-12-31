import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import {
  type WorkspaceProjectMeasurementProposal,
  emptyProjectMeasurementProposal,
} from "@/platform/ai/workspace-interactive";
import {
  LIFECYCLE_REQUEST_OPENINGS,
  LIFECYCLE_REQUEST_ENDINGS,
} from "@/app/(platform)/platform/leanai/assistant/strict-name-match";
import {
  prepareWorkspaceCiProjectMeasurement,
  ciProjectMeasurementRoutingIntent,
  ciProjectMeasurementFollowup,
  ciProjectMeasurementCancelledSince,
} from "@/app/(platform)/platform/leanai/assistant/ci-project-measurement-plan";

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
    status: "active",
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
    ci_project_metric_measurements: [],
    organisation_units: [
      { id: siteId, organisation_id: organisationId, name: "Packing" },
      { id: unitId, organisation_id: organisationId, name: "Line 2" },
    ],
  };
  const metric: Row = {
    id: randomUUID(),
    organisation_id: organisationId,
    project_id: projectId,
    display_name: "Scrap",
    archived_at: null,
    unit_label: "kg",
    baseline_value: 10,
    target_value: 3,
    updated_at: "2026-12-01T12:00:00Z",
  };
  tables.ci_project_metrics!.push(metric, {
    ...metric,
    id: randomUUID(),
    project_id: second.id,
  });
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
  const rpc = vi.fn(async (name: string) => {
    throw Error(name);
  });
  const c = {
    supabase: { from, rpc } as unknown as SupabaseClient<Database>,
    site,
    organisationId,
    membershipId,
    proposal: emptyProjectMeasurementProposal(
      "project.record_measurement",
    ) as WorkspaceProjectMeasurementProposal,
    userTexts: [] as string[],
  };
  const prepare = (
    text: string | string[],
    target: string | null = null,
    awaiting?: string,
    pendingApproval?: boolean,
  ) =>
    prepareWorkspaceCiProjectMeasurement({
      ...c,
      ...(awaiting ? { awaiting } : {}),
      ...(pendingApproval ? { pendingApproval } : {}),
      userTexts: Array.isArray(text) ? text : [text],
      proposal: {
        ...c.proposal,
        project_measurement: {
          target,
          measure: null,
          value: null,
          measured_on: null,
        },
      },
    });
  return { c, project, second, metric, tables, rpc, prepare };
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

const request = (target = number, measure = "Scrap", value = "7") =>
  "Record a measurement of " + value + " for " + measure + " on " + target;
const answer = (prompt: string, value: string) =>
  "My answers: 1) " + prompt + " → " + value;
function plan(r: Awaited<ReturnType<ReturnType<typeof fixture>["prepare"]>>) {
  if (!r.ok) throw Error(r.message);
  return r.ciProjectMeasurementPlan;
}
function field(r: Awaited<ReturnType<ReturnType<typeof fixture>["prepare"]>>) {
  if (r.ok) throw Error("unexpected proposal");
  return r.questionCard?.questions[0]?.field_key;
}
describe("record one measurement", () => {
  it("generated names and status", async () => {
    let count = 0;
    for (const title of [
      "Guard retrofit",
      "Guard on Line 2",
      "Guard for north",
      "Guard as planned",
      "Guard: Line 2",
      "Guard - Line 2",
      "Operator’s guard",
      "Guard retrofit please",
      "Check if ready",
    ]) {
      const f = fixture(title);
      for (const target of [
        number,
        title,
        title.toUpperCase(),
        title.toLowerCase(),
        "“" + title + "”",
      ]) {
        expect(plan(await f.prepare(request(target))).projectId, target).toBe(
          f.project.id,
        );
        count++;
        for (const suffix of [
          " Phase Two",
          " (night)",
          " + North",
          " Team B",
        ]) {
          expect(
            (await f.prepare(request(target + suffix), number)).ok,
            target + suffix,
          ).toBe(false);
          count++;
        }
      }
    }
    for (const name of [
      "Scrap",
      "Scrap on Line 2",
      "Scrap for guard",
      "Scrap as planned",
      "Scrap: Line 2",
      "Scrap - Line 2",
      "Operator’s scrap",
      "Scrap please",
    ]) {
      const f = fixture();
      f.metric.display_name = name;
      for (const n of [
        name,
        name.toUpperCase(),
        name.toLowerCase(),
        '"' + name + '"',
      ]) {
        expect(plan(await f.prepare(request(number, n))).metricId, n).toBe(
          f.metric.id,
        );
        count++;
        expect((await f.prepare(request(number, n + " Phase Two"))).ok).toBe(
          false,
        );
        count++;
      }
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
      expect((await f.prepare(request())).ok, status).toBe(
        ["active", "on_hold", "completed"].includes(status),
      );
      count++;
    }
    const f = fixture();
    f.second.title = f.project.title;
    expect((await f.prepare(request("Guard retrofit"))).ok).toBe(false);
    count++;
    f.metric.archived_at = "2026-01-01";
    expect((await f.prepare(request())).ok).toBe(false);
    count++;
    expect(f.rpc).not.toHaveBeenCalled();
    console.log("measurement names/status:", count);
  }, 30000);
  it("generated everyday wording", async () => {
    const f = fixture();
    let count = 0;
    const forms = (target: string) => [
      request(target),
      "Record a reading of 7 against the metric Scrap for " + target,
      "Record value 7 on KPI Scrap in " + target,
      "Record Scrap on " + target + " as 7",
      "Record Scrap for " + target + " as 7",
      "Scrap on " + target + " measured 7",
    ];
    for (const target of [number, "Guard retrofit"])
      for (const form of forms(target)) {
        for (const opening of LIFECYCLE_REQUEST_OPENINGS) {
          expect(
            plan(await f.prepare(opening + ", " + form + "?")).value,
            opening + " " + form,
          ).toBe("7");
          count++;
        }
        for (const [i, ending] of LIFECYCLE_REQUEST_ENDINGS.entries()) {
          const separator = [" ", ", ", ". ", "; ", " - ", "… ", "\n"][i % 7];
          expect(
            plan(await f.prepare(form + separator + ending + "!")).value,
            form + ending,
          ).toBe("7");
          count++;
        }
      }
    console.log("measurement everyday wording:", count);
    expect(f.rpc).not.toHaveBeenCalled();
  }, 30000);
  it("generated values and dates", async () => {
    const f = fixture();
    let count = 0;
    for (const v of ["7", "4.5", "-3", "0", "0.00001", "00.45"]) {
      expect(plan(await f.prepare(request(number, "Scrap", v))).value).toBe(v);
      count++;
    }
    for (const v of ["seven", "7%", "7 kg", "1,000", "1e3", "7 and 8", "+2"]) {
      expect((await f.prepare(request(number, "Scrap", v))).ok, v).toBe(false);
      count++;
    }
    for (const date of ["2020-12-30", "30/12/2020"]) {
      expect(plan(await f.prepare(request() + " on " + date)).measuredAt).toBe(
        "2020-12-30T12:00:00.000Z",
      );
      count++;
    }
    for (const date of [
      "2020-02-30",
      "1999-01-01",
      "2099-01-01",
      "2020-12-30T12:30:00Z",
    ]) {
      expect((await f.prepare(request() + " dated " + date)).ok, date).toBe(
        false,
      );
      count++;
    }
    expect((await f.prepare(request() + ", note: scrap reduced")).ok).toBe(
      false,
    );
    count++;
    console.log("measurement values/dates:", count);
  });
  it("generated guided, correction and withdrawal flow", async () => {
    const f = fixture();
    let count = 0;
    const bare = "Record a measurement";
    expect(field(await f.prepare(bare))).toBe("project_measurement_target");
    count++;
    for (const target of [
      number,
      "Guard retrofit",
      "the Guard retrofit project",
      answer("Which CI Project is the measurement for?", number),
    ]) {
      const history = [bare, target];
      expect(field(await f.prepare(history))).toBe(
        "project_measurement_measure",
      );
      count++;
      for (const measure of [
        "Scrap",
        answer("Which success measure on Guard retrofit?", "Scrap"),
      ]) {
        expect(field(await f.prepare([...history, measure]))).toBe(
          "project_measurement_value",
        );
        count++;
        for (const value of [
          "7",
          answer("What value should I record?", "-3.5"),
        ]) {
          expect(
            plan(await f.prepare([...history, measure, value])).projectId,
          ).toBe(f.project.id);
          count++;
        }
        for (const w of [
          "Cancel that",
          "Never mind",
          "Not now",
          "No, cancel",
        ]) {
          expect((await f.prepare([...history, measure, w])).ok).toBe(false);
          count++;
          expect(
            (
              await f.prepare([
                ...history,
                measure,
                answer("What value should I record?", w),
              ])
            ).ok,
          ).toBe(false);
          count++;
        }
      }
    }
    for (const form of [
      "Use X instead",
      "Actually use X",
      "Can you change it to X?",
      "No, use X",
      "Change the project to X",
      "Could you use X please",
    ]) {
      for (const target of [
        other,
        "Other project",
        "PROJ-2026-9999",
        "Guard retrofit Phase Two",
      ]) {
        const t = form.replace("X", target);
        const r = await f.prepare([request(), t]);
        if (target === other || target === "Other project")
          expect(plan(r).projectId, t).toBe(f.second.id);
        else expect(r.ok, t).toBe(false);
        count++;
      }
    }
    for (const opening of ["", "Can you ", "Could you "]) {
      expect(
        plan(await f.prepare([request(), opening + "change the value to -3?"]))
          .value,
      ).toBe("-3");
      count++;
      expect(
        plan(
          await f.prepare([
            request(),
            opening + "change the date to 2020-01-01?",
          ]),
        ).measuredAt,
      ).toBe("2020-01-01T12:00:00.000Z");
      count++;
      expect(
        (
          await f.prepare([
            request(),
            opening + "change the measure to Scrap Phase Two?",
          ])
        ).ok,
      ).toBe(false);
      count++;
    }
    console.log("measurement guided/correction/withdrawal:", count);
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("expanded correction and withdrawal matrix", async () => {
    const f = fixture();
    const secondMeasure = {
      ...f.metric,
      id: randomUUID(),
      display_name: "Waste",
    };
    f.tables.ci_project_metrics!.push(secondMeasure);
    let count = 0;
    for (const pending of [
      ["Record a measurement"],
      ["Record a measurement", number],
      ["Record a measurement", number, "Scrap"],
      [request()],
    ]) {
      for (const phrase of [
        "Actually, leave it",
        "Actually, cancel that",
        "Cancel that",
        "Scratch that",
        "No, cancel",
        "Never mind",
        "Forget it",
        "Don't bother",
        "Stop",
        "Leave it",
        "Cancel the request",
        "Hold off",
        "Not now",
      ]) {
        for (const ending of ["", " please", ", thanks"]) {
          for (const history of [
            [...pending, phrase + ending],
            [...pending, answer("Confirm?", phrase + ending)],
            [...pending.slice(0, -1), pending.at(-1) + ". " + phrase + ending],
          ]) {
            const r = await f.prepare(history);
            expect(r.ok, history.join(" / ")).toBe(false);
            if (!r.ok)
              expect(r.questionCard, history.join(" / ")).toBeUndefined();
            count++;
          }
        }
      }
    }
    for (const field of ["measure", "value", "date", "project"]) {
      const good =
        field === "measure"
          ? "Waste"
          : field === "value"
            ? "-3.5"
            : field === "date"
              ? "2020-12-30"
              : other;
      const bad =
        field === "measure"
          ? "Waste Phase Two"
          : field === "value"
            ? "five"
            : field === "date"
              ? "2099-12-30"
              : "PROJ-2026-9999";
      for (const opening of ["", "Can you ", "Could we "])
        for (const ending of ["", " please?"]) {
          for (const v of [good, bad]) {
            const content =
              opening + "Change the " + field + " to " + v + ending;
            for (const correction of [content, answer("Confirm?", content)]) {
              const r = await f.prepare([request(), correction]);
              expect(r.ok, correction).toBe(v === good);
              if (r.ok) {
                if (field === "measure")
                  expect(r.ciProjectMeasurementPlan.metricId).toBe(
                    secondMeasure.id,
                  );
                if (field === "value")
                  expect(r.ciProjectMeasurementPlan.value).toBe(good);
                if (field === "date")
                  expect(r.ciProjectMeasurementPlan.measuredAt).toBe(
                    good + "T12:00:00.000Z",
                  );
                if (field === "project")
                  expect(r.ciProjectMeasurementPlan.projectId).toBe(
                    f.second.id,
                  );
              }
              count++;
            }
          }
        }
    }
    expect(
      (await f.prepare([request(), "Use " + other + " instead"], number)).ok,
    ).toBe(false);
    count++;
    expect(f.rpc).not.toHaveBeenCalled();
    console.log("measurement expanded withdrawal and corrections:", count);
  }, 30000);
  it("ambiguous corrections, notes and multiple-measurement safety", async () => {
    const f = fixture();
    let count = 0;
    for (const text of [
      request() + ", note: scrap reduced",
      request() + ": note: scrap reduced",
      request() + " dated 2020-01-01, note: scrap reduced",
      "Record Scrap on " + number + " as 7 with note: reduced",
      request() + " and record " + "another measurement",
      request() + "; record a reading of 8 for Scrap on " + number,
      request() + " and another reading of 8",
      request() + " if approved",
      request() + " when ready",
      request() + " unless cancelled",
      "Don't " + request(),
    ]) {
      expect((await f.prepare(text)).ok, text).toBe(false);
      count++;
    }
    for (const form of [
      "Use " + other + " instead",
      "Can you change it to " + other + "?",
    ]) {
      for (const reply of [form, answer("Which CI Project?", form)]) {
        const old = await f.prepare([request(), reply], number);
        expect(old.ok).toBe(false);
        count++;
        f.second.status = "draft";
        expect((await f.prepare([request(), reply])).ok).toBe(false);
        count++;
        f.second.status = "active";
      }
    }
    f.tables.ci_project_metrics!.find(
      (m) => m.project_id === f.second.id,
    )!.archived_at = "2026-01-01";
    expect((await f.prepare([request(), "Use " + other + " instead"])).ok).toBe(
      false,
    );
    count++;
    f.second.title = "Other duplicate";
    f.tables.ci_projects!.push({
      ...f.second,
      id: randomUUID(),
      project_number: "PROJ-2026-0010",
    });
    expect(
      (await f.prepare([request(), "Use Other duplicate instead"])).ok,
    ).toBe(false);
    count++;
    for (const measure of ["Waste Phase Two", "Unknown KPI"]) {
      for (const opening of ["", "Please ", "Can you "]) {
        expect(
          (
            await f.prepare([
              request(),
              opening + "Change the measure to " + measure,
            ])
          ).ok,
        ).toBe(false);
        count++;
      }
    }
    console.log("measurement extra safety:", count);
  });
  it("offers a uniquely resolvable active measure when an archived measure shares its name", async () => {
    const f = fixture();
    f.tables.ci_project_metrics!.push({
      ...f.metric,
      id: randomUUID(),
      archived_at: "2026-01-01T00:00:00Z",
    });
    const start = "Record a measurement of 7 on " + number;
    const ask = await f.prepare(start);
    expect(ask.ok).toBe(false);
    if (ask.ok) throw Error("unexpected proposal");
    const options = ask.questionCard?.questions[0]?.options;
    expect(options).toHaveLength(1);
    const picked = options![0]!.value;
    expect(picked).toContain("Active");
    if (typeof picked !== "string")
      throw Error("Expected an offered measure label");
    const selected = await f.prepare([
      start,
      answer("Which success measure?", picked),
    ]);
    expect(plan(selected).metricId).toBe(f.metric.id);
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("Step 42 resolves active measures before archived duplicates in every mode", async () => {
    let count = 0;
    for (const state of ["active + archived", "two active", "archived only"]) {
      const f = fixture();
      f.tables.ci_project_metrics!.push(
        {
          ...f.metric,
          id: randomUUID(),
          display_name: "SCRAP",
          archived_at: "2026-01-01",
        },
        { ...f.metric, id: randomUUID(), display_name: "Waste" },
      );
      if (state === "two active") {
        f.tables.ci_project_metrics!.push({
          ...f.metric,
          id: randomUUID(),
          display_name: "scrap",
        });
      } else if (state === "archived only") {
        f.metric.archived_at = "2026-01-01";
      }
      for (const n of ["Scrap", "scrap", "SCRAP", '"Scrap"']) {
        for (const history of [
          [request(number, n)],
          ["Record a measurement of 7 on " + number, n],
          [
            "Record a measurement of 7 on " + number,
            answer("Which success measure?", n),
          ],
          [request(number, "Waste"), "Change the measure to " + n],
          [
            request(number, "Waste"),
            answer("Confirm?", "Change the measure to " + n),
          ],
        ]) {
          const r = await f.prepare(history);
          if (state === "active + archived") {
            expect(plan(r).metricId, history.join(" / ")).toBe(f.metric.id);
          } else if (state === "archived only") {
            expect(r.ok, history.join(" / ")).toBe(false);
            if (r.ok) throw Error("unexpected proposal");
            expect(r.message).toContain("That success measure is archived");
          } else {
            expect(field(r), history.join(" / ")).toBe(
              "project_measurement_measure",
            );
            if (r.ok) throw Error("unexpected proposal");
            const options = r.questionCard!.questions[0]!.options!;
            expect(options).toHaveLength(2);
            expect(new Set(options.map((o) => o.value)).size).toBe(2);
            for (const option of options) {
              expect(option.label).not.toContain("Archived");
              expect(option.label).not.toContain("Waste");
              expect(option.label).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
              const picked = await f.prepare([
                ...history,
                answer("Which success measure?", String(option.value)),
              ]);
              expect(plan(picked).metricId).not.toBe(
                f.tables.ci_project_metrics![2]!.id,
              );
              count++;
            }
          }
          count++;
        }
      }
      expect(f.rpc).not.toHaveBeenCalled();
    }
    const f = fixture();
    f.tables.ci_project_metrics!.push({
      ...f.metric,
      id: randomUUID(),
      display_name: "Scrap please",
      archived_at: "2026-01-01",
    });
    const longer = await f.prepare(request(number, "Scrap please"));
    expect(longer.ok).toBe(false);
    if (!longer.ok) expect(longer.message).toContain("archived");
    count++;
    console.log("Step 42 archived measure preference:", count);
  });
  it("Step 42 accepts valid pending measurement changes, leaves invalid or note changes approvable", async () => {
    const f = fixture();
    let count = 0;
    const cancelledSince = (content: string) =>
      ciProjectMeasurementCancelledSince(
        {
          messages: [
            { id: "proposal", role: "assistant", content: "Review" },
            { id: "later", role: "user", content },
          ],
        },
        "proposal",
      );
    for (const [content, kind, expected, valid] of [
      ["on 2020-12-20", "date", "2020-12-20T12:00:00.000Z", true],
      ["dated 20/12/2020", "date", "2020-12-20T12:00:00.000Z", true],
      ["date: 2020-12-20.", "date", "2020-12-20T12:00:00.000Z", true],
      [
        "Change the date to 2020-12-20",
        "date",
        "2020-12-20T12:00:00.000Z",
        true,
      ],
      ["8", "value", "8", true],
      ["4.50", "value", "4.50", true],
      ["value: -3.5", "value", "-3.5", true],
      ["Could you change the value to 9?", "value", "9", true],
      ["on 2099-12-20", "date", "Enter a date", false],
      ["on 2020-02-30", "date", "Enter a date", false],
      ["dated Monday", "date", "Enter a date", false],
      ["Change the date to invalid", "date", "Enter a date", false],
      ["7.", "value", "Enter the measured value as a number", false],
      ["8 kg", "value", "Enter the measured value as a number", false],
      ["seven", "value", "Enter the measured value as a number", false],
      [
        "Change the value to unknown",
        "value",
        "Enter the measured value as a number",
        false,
      ],
      [
        "Add a note: checked",
        "note",
        "The pending measurement has no note.",
        false,
      ],
    ] as const) {
      for (const message of [content, answer("Confirm?", content)]) {
        expect(ciProjectMeasurementFollowup(message), message).toBe(kind);
        expect(cancelledSince(message), message).toBe(valid);
        const r = await f.prepare([request(), message], null, undefined, true);
        expect(r.ok, message).toBe(valid);
        if (r.ok) {
          if (kind === "date")
            expect(r.ciProjectMeasurementPlan.measuredAt).toBe(expected);
          else expect(r.ciProjectMeasurementPlan.value).toBe(expected);
        } else expect(r.message, message).toContain(expected);
        count++;
      }
    }
    for (const message of [
      "Thank you",
      "What is the project status?",
      "Show actions",
      "Interesting",
      "One more thing: show my actions",
      "5S audit results",
      "On another topic, show my actions",
    ]) {
      expect(ciProjectMeasurementFollowup(message)).toBeNull();
      expect(cancelledSince(message)).toBe(false);
      count++;
    }
    for (const message of [
      "Cancel that",
      "Never mind",
      answer("Confirm?", "Cancel"),
    ]) {
      expect(cancelledSince(message)).toBe(true);
      const r = await f.prepare([request(), message], null, undefined, true);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.questionCard).toBeUndefined();
      count++;
    }
    // Invalid prior edits do not poison the unchanged approval when a later
    // valid change is submitted.
    expect(
      plan(
        await f.prepare(
          [request(), "8 kg", "on 2020-12-20"],
          null,
          undefined,
          true,
        ),
      ).value,
    ).toBe("7");
    expect(
      plan(
        await f.prepare(
          [request(), "on 2099-12-20", "8"],
          null,
          undefined,
          true,
        ),
      ).measuredAt,
    ).toBeNull();
    count += 2;
    expect(f.rpc).not.toHaveBeenCalled();
    console.log("Step 42 pending measurement changes:", count);
  });
  it("Step 42 asks again for incomplete decimals and preserves valid decimal and date controls", async () => {
    let count = 0;
    const f = fixture();
    const start = "Record a measurement on " + number;
    for (const value of ["7.", "7.0", "7.50", "-7.", "-7.0"]) {
      for (const history of [
        [request(number, "Scrap", value)],
        [start, "Scrap", value],
        [start, "Scrap", answer("What value should I record?", value)],
        [request(), "Change the value to " + value],
      ]) {
        const r = await f.prepare(history);
        if (/\.$/.test(value)) {
          expect(field(r), history.join(" / ")).toBe(
            "project_measurement_value",
          );
          if (!r.ok)
            expect(r.message).toContain("Enter the measured value as a number");
        } else expect(plan(r).value).toBe(value);
        count++;
      }
    }
    for (const message of [
      request(number + "."),
      request("Guard retrofit."),
      request() + " on 2020-12-20.",
    ]) {
      expect(plan(await f.prepare(message)).value).toBe("7");
      count++;
    }
    expect(f.rpc).not.toHaveBeenCalled();
    console.log("Step 42 incomplete decimal and period controls:", count);
  });
  it("shows the latest earlier measurement and a non-blocking UTC-date duplicate warning", async () => {
    const f = fixture();
    for (const [value, measured_at] of [
      [6, "2026-01-01T12:00:00Z"],
      [7, "2026-01-02T12:00:00Z"],
      [9, "2026-01-03T12:00:00Z"],
    ] as const) {
      f.tables.ci_project_metric_measurements!.push({
        id: randomUUID(),
        metric_id: f.metric.id,
        organisation_id: f.c.organisationId,
        measured_value: value,
        measured_at,
        created_at: measured_at,
        recorded_by_membership_id: f.c.membershipId,
        note: null,
      });
    }
    const r = await f.prepare(request() + " on 2026-01-02");
    expect(r.ok).toBe(true);
    if (!r.ok) throw Error(r.message);
    expect(r.preview.note).toContain(
      "A measurement with this value already exists for this date.",
    );
    expect(r.preview.changes).toContainEqual({
      label: "Latest measurement",
      value: "6 · 2026-01-01",
    });
    expect(r.ciProjectMeasurementPlan.measurementIds).toHaveLength(3);
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("gates and routing", async () => {
    const f = fixture();
    expect(await ciProjectMeasurementRoutingIntent(f.c, request())).toBe(true);
    for (const t of [
      "Add a success measure to " + number,
      "Remove Scrap from " + number,
      "Show measurements on " + number,
      "Add a containment measure",
      "Record a value for BEN-2026-0001",
    ]) {
      expect(await ciProjectMeasurementRoutingIntent(f.c, t), t).toBe(false);
    }
    mocks.scoped.mockResolvedValue(false);
    f.project.created_by_membership_id = f.c.membershipId;
    expect((await f.prepare(request())).ok).toBe(false);
    mocks.scoped.mockResolvedValue(true);
    mocks.permission.mockResolvedValue(false);
    expect((await f.prepare(request())).ok).toBe(false);
  });
});
