import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import type { Database } from "@/platform/supabase/database.types";
import {
  type CiProjectAccessContext,
  scope,
  rows,
  permitted,
  label,
  hash,
  locks,
} from "./ci-project-benefit-plan";
import { requireValid, ScheduleRefusal } from "./schedule-create-plan";

type Project = Database["public"]["Tables"]["ci_projects"]["Row"];
type Metric = Database["public"]["Tables"]["ci_project_metrics"]["Row"];
export type CiProjectMeasurementPlan = {
  operation: "record_measurement";
  projectId: string;
  unitId: string;
  siteId: string;
  metricId: string;
  preparedAt: number;
  snapshotHash: string;
  status: string;
  value: string;
  measuredAt: string | null;
  measurementIds: string[];
};
export const measurementSnapshot = (project: Project, metric: Metric) =>
  hash({ project, metric });
const stale =
  "This CI Project or success measure changed. Request a new proposal before approving.";
const uncertain =
  "I couldn't verify the measurement. Check the CI Project before trying again.";
const duplicateWarning =
  "More than one matching measurement may have been recorded. Check the CI Project page.";
const unavailable =
  "Measurements can be recorded only on an Active, On hold or Completed CI Project.";
const archived =
  "That success measure is archived, so measurements cannot be recorded on it.";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const allowed = ["active", "on_hold", "completed"];
const fail = (message: string) => ({ ok: false as const, message });
const exception = (e: unknown) =>
  fail(e instanceof ScheduleRefusal ? e.message : uncertain);
const attempts = new Map<
  string,
  { expires: number; invalid: boolean; id?: string }
>();
export function canonicalDecimal(value: string) {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!m) return "";
  const mantissa = m[2]! + (m[3] ?? "");
  const digits = mantissa.replace(/^0+/, "").replace(/0+$/, "");
  if (!digits) return "0";
  const exponent =
    Number(m[4] ?? 0) +
    m[2]!.length -
    (mantissa.match(/^0*/)?.[0].length ?? 0) -
    1;
  return (m[1] === "-" ? "-" : "") + digits + "e" + exponent;
}
async function reread(c: CiProjectAccessContext, p: CiProjectMeasurementPlan) {
  requireValid(
    p.operation === "record_measurement" &&
      uuid.test(p.projectId) &&
      uuid.test(p.metricId) &&
      typeof p.value === "string" &&
      /^-?\d+(?:\.\d+)?$/.test(p.value) &&
      Array.isArray(p.measurementIds) &&
      p.measurementIds.every((id) => typeof id === "string" && uuid.test(id)) &&
      Number.isFinite(p.preparedAt) &&
      (p.measuredAt === null ||
        (typeof p.measuredAt === "string" &&
          /^\d{4}-\d\d-\d\dT12:00:00(?:\.000)?Z$/.test(p.measuredAt) &&
          Number.isFinite(Date.parse(p.measuredAt)) &&
          p.measuredAt.slice(0, 10) >= "2000-01-01" &&
          p.measuredAt.slice(0, 10) <= new Date().toISOString().slice(0, 10))),
    stale,
  );
  const { site, unitIds } = await scope(c);
  requireValid(site.id === p.siteId, stale);
  const projects = await rows(c, "ci_projects", { id: p.projectId });
  requireValid(projects.length === 1, stale);
  const project = projects[0]!;
  requireValid(
    project.site_unit_id === p.siteId && project.unit_id === p.unitId,
    stale,
  );
  await permitted(c, project, unitIds);
  requireValid(allowed.includes(project.status), unavailable);
  const metrics = await rows(c, "ci_project_metrics", {
    id: p.metricId,
    project_id: p.projectId,
  });
  requireValid(metrics.length === 1, stale);
  const metric = metrics[0]!;
  requireValid(metric.archived_at === null, archived);
  const measurements = await rows(c, "ci_project_metric_measurements", {
    metric_id: p.metricId,
  });
  return { project, metric, measurements };
}
function matchingMeasurements(
  c: CiProjectAccessContext,
  p: CiProjectMeasurementPlan,
  x: Awaited<ReturnType<typeof reread>>,
) {
  const signed = canonicalDecimal(p.value);
  const old = new Set(p.measurementIds);
  return x.measurements.filter(
    (m) =>
      !old.has(m.id) &&
      m.recorded_by_membership_id === c.membershipId &&
      Date.parse(m.created_at) >= p.preparedAt &&
      signed !== "" &&
      canonicalDecimal(String(m.measured_value)) === signed &&
      m.note === null &&
      (p.measuredAt === null
        ? Date.parse(m.measured_at) >= p.preparedAt
        : Date.parse(m.measured_at) === Date.parse(p.measuredAt)),
  );
}
function recovered(
  c: CiProjectAccessContext,
  p: CiProjectMeasurementPlan,
  x: Awaited<ReturnType<typeof reread>>,
  id?: string,
) {
  const matches = matchingMeasurements(c, p, x);
  requireValid(matches.length <= 1, duplicateWarning);
  requireValid(
    matches.length === 1 &&
      uuid.test(matches[0]!.id) &&
      (!id || matches[0]!.id === id),
    uncertain,
  );
  return matches[0]!;
}
// A second server may have passed its preflight before our RPC committed.
// Give concurrent appends time to settle before claiming success. This is
// deliberately not an atomic or durable idempotency guarantee.
async function settledRead(
  c: CiProjectAccessContext,
  p: CiProjectMeasurementPlan,
) {
  await delay(1500);
  return reread(c, p);
}
function result(p: CiProjectMeasurementPlan, project: Project, id: string) {
  return {
    ok: true as const,
    id,
    label: label(project),
    href: "/platform/projects/" + p.projectId,
  };
}
export async function validateCiProjectMeasurementReceipt(
  c: CiProjectAccessContext,
  p: CiProjectMeasurementPlan,
  id: string,
) {
  try {
    const x = await settledRead(c, p);
    return result(p, x.project, recovered(c, p, x, id).id);
  } catch (e) {
    return exception(e);
  }
}
export async function applyWorkspaceCiProjectMeasurement(
  c: CiProjectAccessContext,
  p: CiProjectMeasurementPlan,
  token: string,
) {
  const lock = c.organisationId + ":metric:" + p.metricId;
  if (locks.has(lock)) return fail("This success measure is being saved.");
  locks.add(lock);
  try {
    for (const [k, a] of attempts)
      if (a.expires < Date.now()) attempts.delete(k);
    const key = hash(token),
      prior = attempts.get(key);
    let x = await reread(c, p);
    if (prior) {
      requireValid(!prior.invalid, uncertain);
      x = await settledRead(c, p);
      return {
        ...result(p, x.project, recovered(c, p, x, prior.id).id),
        alreadyCreated: true as const,
      };
    }
    requireValid(
      measurementSnapshot(x.project, x.metric) === p.snapshotHash &&
        p.status === x.project.status,
      stale,
    );
    // If a matching append occurred after preparation but this process has no
    // attempt record, it is unsafe to retry or claim it as our own.
    const matches = matchingMeasurements(c, p, x);
    requireValid(matches.length <= 1, duplicateWarning);
    requireValid(matches.length === 0, uncertain);
    // Existing measurement IDs are deliberately not part of the stale comparison.
    // Record no second attempt even when the first result is uncertain.
    const attempt: { expires: number; invalid: boolean; id?: string } = {
      expires: Date.now() + 31 * 60000,
      invalid: false,
    };
    attempts.set(key, attempt);
    try {
      const r = await c.supabase.rpc("record_metric_measurement", {
        target_metric_id: p.metricId,
        target_measured_value: p.value as unknown as number,
        ...(p.measuredAt !== null ? { target_measured_at: p.measuredAt } : {}),
      });
      if (
        r.error &&
        ["42501", "P0002", "22023", "23514", "55000"].includes(r.error.code)
      ) {
        attempt.invalid = true;
        return fail(
          r.error.code === "42501"
            ? "You do not have permission to record this measurement."
            : r.error.code === "P0002"
              ? "The success measure could not be found."
              : r.error.code === "55000"
                ? "The success measure is archived or the CI Project status no longer permits measurement recording."
                : "The measurement was not accepted. Check the value and date on the CI Project page.",
        );
      }
      if (!r.error) {
        if (typeof r.data !== "string" || !uuid.test(r.data)) {
          attempt.invalid = true;
          return fail(uncertain);
        }
        attempt.id = r.data;
      }
    } catch {
      /* Read only to recover this exact attempted approval. */
    }
    x = await settledRead(c, p);
    return result(p, x.project, recovered(c, p, x, attempt.id).id);
  } catch (e) {
    return exception(e);
  } finally {
    locks.delete(lock);
  }
}
