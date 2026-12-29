import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/platform/supabase/database.types";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { resolveActiveSiteScope } from "@/lib/organisation/portfolio-site-scope";
import { loadCurrentOrganisationTrial } from "@/modules/trial/load";
import { isPlanCode } from "@/modules/billing/billing-state";
import { billingStateAllowsPlatformAccess } from "@/modules/billing/entitlements";
import type { BillingState } from "@/modules/billing/types";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
import {
  phaseStatusLabel,
  projectPriorityLabel,
  projectStatusLabel,
  teamRoleLabel,
} from "@/lib/projects/status";
import { benefitStatusLabel } from "@/lib/benefits/status";
import {
  benefitClassLabel,
  benefitTypeLabel,
} from "@/lib/benefits/classification";
import {
  forecastLifecycleLabel,
  formatBenefitCurrencyAmount,
  formatMeasureValue,
} from "@/lib/benefits/forecast";
import type { ProjectDetail } from "@/lib/projects/types";
import type {
  BenefitDetail,
  BenefitForecastVersion,
  BenefitRealisationSummary,
  LinkedBenefitSummary,
} from "@/lib/benefits/types";

type Context = {
  supabase: SupabaseClient<Database>;
  site: ActiveSiteContext;
  organisationId: string;
  membershipId: string;
};
type Kind = "project" | "benefit";
type Target = { kind: Kind; title: string };
const root = (kind: Kind) =>
  "/platform/" + (kind === "project" ? "projects" : "benefits");
const safe = (value: unknown) =>
  String(value ?? "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
const key = (v: string) =>
  v.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const uuid = (v: string) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const unverifiable =
  "I couldn't verify that record at the selected site. Open the portfolio to check it.";
function check(condition: unknown, message = unverifiable): asserts condition {
  if (!condition) throw new ReadRefusal(message);
}
class ReadRefusal extends Error {}

// Keep read requests deterministic; neither an imperative write nor hypothetical
// lifecycle question is interpreted as a read that masks the normal write route.
function parseRead(text: string): Target | null {
  const input = text
    .trim()
    .replace(/[’]/g, "'")
    .replace(/\?\s*$/, "");
  const explicit =
    /^(?:(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?)(?:show(?:\s+me)?|tell\s+me|give\s+me|read|report|summari[sz]e|what(?:'s|\s+is)|how(?:'s|\s+is)|check)\s+/i.exec(
      input,
    );
  const body = explicit ? input.slice(explicit[0].length) : input;
  const metric =
    "(?:status|progress|update|lifecycle|phases?|team(?: members?)?|metrics?|linked actions?|linked benefits?|benefits?|forecast(?: history)?|realisation(?: summary)?|realization(?: summary)?|details?|summary)";
  const prefix = new RegExp(
    "^(?:(?:the|an?)\\s+)?(?:" +
      metric +
      "(?:\\s*(?:,|and)\\s*" +
      metric +
      ")*\\s+(?:of|for|on)\\s+)?(?:the\\s+)?(?:(CI\\s+)?project|(?:improvement\\s+)?benefit)\\b\\s*:?\\s*",
    "i",
  );
  const match = prefix.exec(body);
  if (!match) return null;
  const kind: Kind = /\bproject\b/i.test(match[0]) ? "project" : "benefit";
  let title = body.slice(match[0].length).trim();
  const suffix = new RegExp(
    "\\s+(?:" + metric + "|doing|going)\\s*[?.]?$",
    "i",
  );
  if (
    !explicit &&
    !suffix.test(title) &&
    !new RegExp("^(?:the\\s+)?" + metric + "\\s+", "i").test(body) &&
    !new RegExp("^" + metric + "\\s+", "i").test(title)
  )
    return null;
  // Prefer the exact unmodified target before a suffix interpretation later.
  // Side-effect requests remain under the standard approval dispatcher.
  if (
    !title ||
    /^(?:to\s+)?(?:create|assign|complete|cancel|delete|add|change|update|submit|approve|start|close|remove|skip)\b/i.test(
      title,
    )
  )
    return null;
  if (
    /\b(?:and|then)\s+(?:create|assign|complete|cancel|delete|add|change|update|submit|approve|start|close|remove|skip)\b/i.test(
      title,
    )
  )
    return null;
  title = title.replace(/\s*\.\s*$/, "").trim();
  return { kind, title };
}
export function ciProjectBenefitReadIntent(text: string): Kind | null {
  return parseRead(text)?.kind ?? null;
}

async function scope(c: Context, kind: Kind) {
  check(
    c.site.mode === "site" &&
      c.site.sites.some((s) => s.id === c.site.activeSiteId),
    "Choose a specific site to read Project or Benefit status.",
  );
  const siteId = c.site.activeSiteId!;
  const trial = await loadCurrentOrganisationTrial();
  if (trial.active) {
    check(
      trial.status === "provisioned" &&
        !trial.readOnly &&
        Date.parse(trial.expiresAt) > Date.now(),
      "LeanAI requires an active trial or subscription.",
    );
  } else {
    const billing = await c.supabase.rpc("get_current_organisation_billing");
    const row = billing.data?.[0];
    check(
      !billing.error &&
        row &&
        row.organisation_id === c.organisationId &&
        row.organisation_status === "active" &&
        isPlanCode(row.plan_code) &&
        billingStateAllowsPlatformAccess(row.billing_state as BillingState) &&
        (row.billing_state !== "past_due" ||
          !row.grace_expires_at ||
          Date.parse(row.grace_expires_at) > Date.now()),
      "LeanAI requires an active trial or subscription.",
    );
  }
  const entitlements = await loadCurrentOrganisationEntitlements();
  check(
    organisationHasModuleEntitlement(
      entitlements,
      kind === "project" ? "projects" : "benefits",
    ),
    kind === "project"
      ? "Projects is on Professional."
      : "Benefits is on Professional.",
  );
  const { unitIds } = await resolveActiveSiteScope(
    c.supabase,
    c.site,
    c.organisationId,
  );
  check(unitIds?.includes(siteId));
  return { siteId, units: unitIds!, entitlements };
}
type Table = keyof Database["public"]["Tables"];
type Row<T extends Table> = Database["public"]["Tables"][T]["Row"];
async function rows<T extends Table>(
  c: Context,
  table: T,
  filters: Record<string, string | string[]>,
): Promise<Row<T>[]> {
  type Q = {
    eq(k: string, v: string): Q;
    in(k: string, v: string[]): Q;
    order(k: string): Q;
    range(
      a: number,
      b: number,
    ): PromiseLike<{ data: unknown[] | null; error: unknown }>;
  };
  for (const [name, ids] of Object.entries(filters)) {
    if (Array.isArray(ids)) {
      if (!ids.length) return [];
      if (ids.length > 80) {
        const result: Row<T>[] = [];
        for (let i = 0; i < ids.length; i += 80)
          result.push(
            ...(await rows(c, table, {
              ...filters,
              [name]: ids.slice(i, i + 80),
            })),
          );
        return result;
      }
    }
  }
  const all: Row<T>[] = [];
  for (let offset = 0; offset < 100000; offset += 500) {
    let query = (c.supabase.from(table).select("*") as unknown as Q).eq(
      "organisation_id",
      c.organisationId,
    );
    for (const [k, v] of Object.entries(filters))
      query = typeof v === "string" ? query.eq(k, v) : query.in(k, v);
    const result = await query.order("id").range(offset, offset + 499);
    check(!result.error && result.data);
    for (const item of result.data) {
      const r = item as Record<string, unknown>;
      check(
        r.organisation_id === c.organisationId &&
          Object.entries(filters).every(([k, v]) =>
            typeof v === "string" ? r[k] === v : v.includes(String(r[k])),
          ),
      );
      all.push(item as Row<T>);
    }
    if (result.data.length < 500) return all;
  }
  throw new ReadRefusal(unverifiable);
}
type RecordRow = {
  id: string;
  title: string;
  number: string | null;
  unitId: string;
};
function resolve(records: RecordRow[], target: string) {
  const unquote = (v: string) =>
    v.replace(/^(?:"([^"]+)"|“([^”]+)”)$/, (_all, a, b) => a ?? b);
  const t = key(target);
  check(
    !uuid(unquote(t)),
    "Use the project or benefit number or title, not a record ID.",
  );
  const matches = (name: string) =>
    records.filter((r) =>
      [r.title, r.number, r.number ? r.number + " · " + r.title : null].some(
        (v) => v && key(v) === unquote(name),
      ),
    );
  // A whole title/number wins before interpreting a view qualifier as a suffix.
  const exact = matches(t);
  if (exact.length) return exact;
  const without = t.replace(
    /\s+(?:status|progress|lifecycle|phases?|team(?: members?)?|metrics?|linked actions?|linked benefits?|forecast(?: history)?|realisation(?: summary)?|realization(?: summary)?|details?|summary|doing|going)$/i,
    "",
  );
  if (without !== t) return matches(without);
  const noLeadingQualifier = t.replace(
    /^(?:status|progress|lifecycle|phases?|team(?: members?)?|metrics?|forecast(?: history)?|realisation(?: summary)?|realization(?: summary)?|details?|summary)\s+(?:of\s+|for\s+|on\s+)?/i,
    "",
  );
  return noLeadingQualifier === t ? [] : matches(noLeadingQualifier);
}
const recordLabel = (r: RecordRow) =>
  safe([r.number, r.title].filter(Boolean).join(" · "));
const limited = <T>(list: T[], format: (row: T) => string) =>
  list.length
    ? list
        .slice(0, 20)
        .map(format)
        .concat(
          list.length > 20
            ? [`… ${list.length - 20} more; open the record for the full list.`]
            : [],
        )
        .join("\n")
    : "None visible.";
const value = (v: number | null | undefined, unit?: string | null) =>
  v == null || !Number.isFinite(v)
    ? "Not recorded"
    : formatMeasureValue(v, safe(unit) || undefined);
function money(
  v: number | null | undefined,
  currency: string | null | undefined,
) {
  if (v == null || !Number.isFinite(v)) return "Not recorded";
  if (!currency || !/^[A-Z]{3}$/.test(currency))
    return (
      value(v) + (currency ? " " + safe(currency) : " (currency not specified)")
    );
  return formatBenefitCurrencyAmount(v, currency);
}
async function project(
  c: Context,
  r: RecordRow,
  units: string[],
  benefitsAllowed: boolean,
  actionsAllowed: boolean,
) {
  const result = await c.supabase.rpc("get_ci_project_detail", {
    target_project_id: r.id,
  });
  check(!result.error && result.data);
  const d = result.data as unknown as ProjectDetail;
  check(d.id === r.id && d.unit_id === r.unitId && units.includes(d.unit_id));
  const teamIds = [...new Set(d.team_members.map((x) => x.membership_id))];
  const names = await rows(c, "organisation_memberships", { id: teamIds });
  const phaseRows = [...d.phases].sort(
    (a, b) => a.display_order - b.display_order,
  );
  const current = phaseRows.filter((p) => p.status === "in_progress");
  const measures = await rows(c, "ci_project_metric_measurements", {
    metric_id: d.metrics.map((x) => x.id),
  });
  const activeTeam = d.team_members.filter((x) => x.valid_to === null);
  let linkedActions = "Not available with your plan.";
  if (actionsAllowed) {
    const contexts = await rows(c, "ci_project_action_context", {
      project_id: r.id,
    });
    const linked = await rows(c, "actions", {
      id: [...new Set(contexts.map((x) => x.action_id))],
      site_unit_id: units,
      unit_id: units,
    });
    linkedActions = limited(
      linked,
      (a) =>
        `• ${safe(a.action_number)} ${safe(a.title)} — ${safe(projectStatusLabel(a.status))}${a.due_at ? "; due " + safe(a.due_at.slice(0, 10)) : ""}`,
    );
  }
  let linkedBenefits = "Not available with your plan.";
  if (benefitsAllowed) {
    const benefits = await c.supabase.rpc("get_project_benefits", {
      target_project_id: r.id,
    });
    check(!benefits.error && benefits.data);
    const items = (
      benefits.data as unknown as { items: LinkedBenefitSummary[] }
    ).items;
    check(Array.isArray(items));
    // The linked-benefits RPC is permission filtered but doesn't return a site ID.
    const scoped = await rows(c, "improvement_benefits", {
      id: [...new Set(items.map((x) => x.id))],
      site_unit_id: units,
      organisational_unit_id: units,
    });
    linkedBenefits = limited(
      items.filter((x) => scoped.some((b) => b.id === x.id)),
      (b) => {
        const row = scoped.find((x) => x.id === b.id)!;
        return `• ${safe(b.benefit_number)} ${safe(b.title)} — ${safe(benefitStatusLabel(b.status))} (${safe(benefitTypeLabel(b.benefit_class, b.financial_type, b.non_financial_type))}; ${safe(b.relationship_role)}). Forecast: ${money(b.forecast_total_amount, row.reporting_currency_snapshot)}; validated realised: ${money(b.validated_realised_total, row.reporting_currency_snapshot)}.`;
      },
    );
  }
  const history = [...d.status_history].sort((a, b) =>
    b.changed_at.localeCompare(a.changed_at),
  )[0];
  return [
    recordLabel(r),
    `Status: ${safe(projectStatusLabel(d.status))}; priority: ${safe(projectPriorityLabel(d.priority))}.`,
    `Planned: ${safe(d.planned_start_date) || "Not set"} to ${safe(d.planned_end_date) || "Not set"}. Actual: ${safe(d.actual_start_at?.slice(0, 10)) || "Not started"} to ${safe(d.actual_end_at?.slice(0, 10)) || "Not ended"}.`,
    history
      ? `Latest status change: ${safe(projectStatusLabel(history.from_status))} → ${safe(projectStatusLabel(history.to_status))} (${safe(history.changed_at.slice(0, 10))}).`
      : "",
    "Phases:",
    current.length
      ? "Current: " + current.map((x) => safe(x.title_snapshot)).join(", ")
      : "No in-progress phase.",
    limited(
      phaseRows,
      (p) =>
        `• ${safe(p.title_snapshot)} — ${safe(phaseStatusLabel(p.status))}`,
    ),
    "Active team:",
    limited(
      activeTeam,
      (t) =>
        `• ${safe(names.find((x) => x.id === t.membership_id)?.display_name) || "Colleague"} — ${safe(teamRoleLabel(t.team_role))}`,
    ),
    d.team_members.length > activeTeam.length
      ? `${d.team_members.length - activeTeam.length} ended assignment(s).`
      : "",
    "Metrics:",
    limited(d.metrics, (m) => {
      const latest = measures
        .filter((x) => x.metric_id === m.id)
        .sort((a, b) => b.measured_at.localeCompare(a.measured_at))[0];
      return `• ${safe(m.display_name)} — baseline ${value(m.baseline_value, m.unit_label)}, target ${value(m.target_value, m.unit_label)}, latest ${latest ? value(latest.measured_value, m.unit_label) + " (" + safe(latest.measured_at.slice(0, 10)) + ")" : "Not recorded"}.`;
    }),
    "Linked Actions:",
    linkedActions,
    "Linked Benefits:",
    linkedBenefits,
  ]
    .filter(Boolean)
    .join("\n");
}
async function benefit(c: Context, r: RecordRow, units: string[]) {
  const [detail, history, realisation] = await Promise.all([
    c.supabase.rpc("get_benefit_detail", { target_benefit_id: r.id }),
    c.supabase.rpc("get_benefit_forecast_history", { target_benefit_id: r.id }),
    c.supabase.rpc("get_benefit_realisation_summary", {
      target_benefit_id: r.id,
    }),
  ]);
  check(
    !detail.error &&
      detail.data &&
      !history.error &&
      history.data &&
      !realisation.error &&
      realisation.data,
  );
  const d = detail.data as unknown as BenefitDetail;
  const versions = (
    history.data as unknown as { items: BenefitForecastVersion[] }
  ).items;
  const sum = realisation.data as unknown as BenefitRealisationSummary;
  check(
    d.id === r.id &&
      d.organisational_unit_id === r.unitId &&
      units.includes(d.organisational_unit_id) &&
      sum.benefit_id === r.id &&
      Array.isArray(versions),
  );
  const current =
    versions.find((v) => v.id === d.current_forecast_version_id) ?? null;
  const forecast = sum.forecast_version_id
    ? versions.find((v) => v.id === sum.forecast_version_id)
    : null;
  check(!sum.forecast_version_id || forecast);
  const financial = d.benefit_class === "financial";
  const format = (v: number | null | undefined) =>
    financial
      ? money(v, d.reporting_currency_snapshot)
      : value(
          v,
          forecast?.target_measure_unit ??
            current?.target_measure_unit ??
            d.baseline_measure_unit,
        );
  return [
    recordLabel(r),
    `Status: ${safe(benefitStatusLabel(d.status))}. ${safe(benefitClassLabel(d.benefit_class))} — ${safe(benefitTypeLabel(d.benefit_class, d.financial_type, d.non_financial_type))}.`,
    `Planned realisation: ${safe(d.planned_realisation_start) || "Not set"} to ${safe(d.planned_realisation_end) || "Not set"}.`,
    current
      ? `Current forecast: v${safe(current.version_number)} (${safe(forecastLifecycleLabel(current.lifecycle))}); ${financial ? money(current.forecast_total_amount, d.reporting_currency_snapshot) : value(current.target_measure_value, current.target_measure_unit)}.`
      : "No current forecast.",
    "Forecast versions:",
    limited(
      versions,
      (v) =>
        `• v${safe(v.version_number)} — ${safe(forecastLifecycleLabel(v.lifecycle))}; ${safe(v.forecast_start_date)} to ${safe(v.forecast_end_date)}; ${financial ? money(v.forecast_total_amount, d.reporting_currency_snapshot) : value(v.target_measure_value, v.target_measure_unit)}.`,
    ),
    "Realisation summary (validated actuals):",
    forecast
      ? `Based on forecast v${safe(forecast.version_number)} (${safe(forecastLifecycleLabel(sum.forecast_lifecycle ?? forecast.lifecycle))}).`
      : "No forecast basis is recorded.",
    forecast
      ? `Forecast: ${format(sum.totals.forecast_total)}; validated: ${format(sum.totals.validated_total)}; variance: ${format(sum.totals.variance_total)}.`
      : "No forecast-period totals are available.",
    limited(
      sum.periods,
      (p) =>
        `• ${safe(p.period_start)} to ${safe(p.period_end)} — forecast ${format(p.forecast_amount)}; validated ${format(p.validated_amount)}; variance ${format(p.variance_amount)}.`,
    ),
  ].join("\n");
}
export async function readWorkspaceCiProjectBenefit(
  c: Context,
  text: string,
): Promise<{ message: string; href: string }> {
  const request = parseRead(text);
  if (!request)
    return {
      message: "Ask explicitly to read a CI Project or Benefit status.",
      href: "/platform/projects",
    };
  const href = root(request.kind);
  try {
    const { units, entitlements } = await scope(c, request.kind);
    const records =
      request.kind === "project"
        ? (
            await rows(c, "ci_projects", {
              site_unit_id: units,
              unit_id: units,
            })
          ).map((x) => ({
            id: x.id,
            title: x.title,
            number: x.project_number,
            unitId: x.unit_id,
          }))
        : (
            await rows(c, "improvement_benefits", {
              site_unit_id: units,
              organisational_unit_id: units,
            })
          ).map((x) => ({
            id: x.id,
            title: x.title,
            number: x.benefit_number,
            unitId: x.organisational_unit_id,
          }));
    const selected = resolve(records, request.title);
    if (selected.length !== 1)
      return {
        message: selected.length
          ? "Several records match. Specify the exact title or number:\n" +
            limited(selected, recordLabel)
          : "No matching record at this site. Specify the exact title or number.",
        href,
      };
    const record = selected[0]!;
    check(uuid(record.id));
    const message =
      request.kind === "project"
        ? await project(
            c,
            record,
            units,
            organisationHasModuleEntitlement(entitlements, "benefits"),
            organisationHasModuleEntitlement(entitlements, "actions"),
          )
        : await benefit(c, record, units);
    return { message, href: href + "/" + record.id };
  } catch (e) {
    return {
      message: e instanceof ReadRefusal ? e.message : unverifiable,
      href,
    };
  }
}
