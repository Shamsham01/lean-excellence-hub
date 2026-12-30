import "server-only";
import {
  cardAnswerValues,
  normalizeStrictName,
  resolveStrictName,
  strictNameOptions,
} from "./strict-name-match";
import { isWithdrawn } from "./withdrawal";
import type { WorkspaceQuestionCard } from "@/platform/ai/workspace-interactive";
import {
  AWAITING_VALIDATION_BENEFIT_STATUS,
  AWAITING_VALIDATION_REALISATION_STATUS,
  benefitsAwaitingValidationHref,
} from "@/lib/benefits/awaiting-validation";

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
type Target = {
  kind: Kind;
  title: string;
  history?: boolean;
  validation?: boolean;
  withdrawn?: boolean;
};
const root = (kind: Kind) =>
  "/platform/" + (kind === "project" ? "projects" : "benefits");
const safe = (value: unknown) =>
  String(value ?? "")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "[redacted]")
    .replace(/[<>\p{Cc}\p{Cf}]/gu, " ")
    .trim();
const uuid = (v: string) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const unverifiable =
  "I couldn't verify that record at the selected site. Open the portfolio to check it.";
function check(condition: unknown, message = unverifiable): asserts condition {
  if (!condition) throw new ReadRefusal(message);
}
export class ReadRefusal extends Error {}

// Keep read requests deterministic; neither an imperative write nor hypothetical
// lifecycle question is interpreted as a read that masks the normal write route.
function parseRead(text: string): Target | null {
  const input = text
    .trim()
    .replace(/[’]/g, "'")
    .replace(/\?\s*$/, "");
  const polite =
    /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?/i;
  const body = input.replace(polite, "");
  const read =
    "(?:show(?:\\s+me)?|tell\\s+me|give\\s+me|read|report|summari[sz]e|what(?:'s|\\s+is)|how(?:'s|\\s+is)|check)";
  const type = "(?:CI\\s+)?project|(?:improvement\\s+)?benefit";
  const metric =
    "(?:status|progress|update|lifecycle|phases?|team(?: members?)?|metrics?|linked actions?|linked benefits?|benefits?|forecast(?: history)?|realisation(?: summary)?|realization(?: summary)?|details?|summary|team history)";
  const valid = (kind: Kind, title: string): Target | null => {
    if (
      !title.trim() ||
      /\b(?:and|then)\s+(?:create|assign|complete|cancel|delete|add|change|update|submit|approve|start|close|remove|skip)\b/i.test(
        title,
      )
    )
      return null;
    return {
      kind,
      title: title.trim(),
      history:
        /\b(?:team history|assignment history|ended assignments)\b/i.test(body),
    };
  };
  const fromType = (v: string): Kind =>
    /project/i.test(v) ? "project" : "benefit";
  const fromNumber = (v: string): Kind | null =>
    /^(?:["“])?(?:PROJ-\d{4}-\d+|CI-\d+)\b/i.test(v)
      ? "project"
      : /^(?:["“])?BEN-\d+(?:-\d+)?\b/i.test(v)
        ? "benefit"
        : null;
  if (
    /^(?:which|show(?: me)?)\s+benefits\s+(?:are\s+)?(?:waiting|awaiting)\s+(?:for\s+)?validation[.]?$/i.test(
      body,
    )
  )
    return { kind: "benefit", title: "", validation: true };
  // Slot boundaries are grammar productions, not arbitrary suffix exceptions.
  // A command with an explicit type prefix captures the full remaining name.
  const patterns = [
    new RegExp("^(?:which|what) phase is (?:the )?(.+) project on$", "i"),
    new RegExp("^who is on (?:the )?project team (?:for|of|on) (.+)$", "i"),
    new RegExp("^" + read + " (?:the )?benefits linked to (.+)$", "i"),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(body);
    if (match) return valid("project", match[1]!);
  }
  const suffixType = new RegExp(
    "^" +
      read +
      " (?:the )?" +
      metric +
      " (?:of|for|on) (?:the )?(.+) (" +
      type +
      ")$",
    "i",
  ).exec(body);
  if (suffixType) return valid(fromType(suffixType[2]!), suffixType[1]!);
  const named = new RegExp(
    "^(?:" +
      read +
      " )?(?:the )?(?:" +
      metric +
      " (?:of|for|on) (?:the )?)?(" +
      type +
      ")\\b\\s*:?\\s+(.+)$",
    "i",
  ).exec(body);
  if (
    named &&
    (new RegExp("^" + read + " ", "i").test(body) ||
      new RegExp("^(?:the )?" + metric + " ", "i").test(body))
  ) {
    // Preserve the pre-existing explicit 'show project <number> status'
    // and 'how is ... doing' views without shortening arbitrary title slots.
    let title = named[2]!;
    if (/^how(?:'s| is) /i.test(body)) title = title.replace(/\s+doing$/i, "");
    if (fromNumber(title)) title = title.replace(/\s+status$/i, "");
    return valid(fromType(named[1]!), title);
  }
  const numbered = new RegExp(
    "^(?:" + read + " )?(?:the )?" + metric + " (?:of|for|on) (?:the )?(.+)$",
    "i",
  ).exec(body);
  if (numbered) {
    const kind = fromNumber(numbered[1]!);
    if (kind) return valid(kind, numbered[1]!);
  }
  return null;
}
function readRequest(
  text: string,
  history: readonly string[] = [],
): Target | null {
  const direct = parseRead(text);
  if (direct)
    return isWithdrawn(text) ? { ...direct, withdrawn: true } : direct;
  const previous = [...history]
    .reverse()
    .map(parseRead)
    .find((x) => x && !x.validation);
  // The prompt identifies only a read view, never its record. A process
  // restart need not lose this harmless read continuation: re-resolve the
  // supplied label against the currently readable site catalogue.
  const standaloneCard =
    /^my answers:\s*(?:1\)\s*)?Which (CI Project|Benefit) status should I show\?\s*→\s*/i.exec(
      text,
    );
  const fallback: Target | null = standaloneCard
    ? {
        kind:
          standaloneCard[1]!.toLowerCase() === "benefit"
            ? "benefit"
            : "project",
        title: "",
      }
    : null;
  const context = previous ?? fallback;
  if (!context) return null;
  if (isWithdrawn(text)) return { ...context, withdrawn: true };
  const answers = /^my answers:/i.test(text) ? cardAnswerValues(text) : [text];
  return { ...context, title: answers.length === 1 ? answers[0]! : "" };
}
export function ciProjectBenefitReadIntent(
  text: string,
  history: readonly string[] = [],
): Kind | null {
  return readRequest(text, history)?.kind ?? null;
}

export async function readProjectBenefitScope(c: Context, kind: Kind) {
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
  status: string;
  createdAt: string;
  unitName: string;
};
const recordLabel = (r: RecordRow) =>
  safe([r.number, r.title].filter(Boolean).join(" · "));
function catalogue(records: RecordRow[], kind: Kind) {
  return records.map((r) => ({
    ...r,
    name: r.title,
    aliases: [r.number, r.number ? r.number + " · " + r.title : null].filter(
      (v): v is string => !!v,
    ),
    label: safe(
      [
        r.title,
        r.number,
        kind === "project"
          ? projectStatusLabel(r.status)
          : benefitStatusLabel(r.status),
        r.unitName,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    disambiguator: safe(r.createdAt),
  }));
}
export async function loadBenefitCatalogue(
  c: Context,
  units: string[],
  unitRows?: Row<"organisation_units">[],
) {
  unitRows ??= await rows(c, "organisation_units", { id: units });
  const records = (
    await rows(c, "improvement_benefits", {
      site_unit_id: units,
      organisational_unit_id: units,
    })
  ).map((x) => ({
    id: x.id,
    title: x.title,
    number: x.benefit_number,
    unitId: x.organisational_unit_id,
    status: x.status ?? "unknown",
    createdAt: x.created_at ?? "",
    unitName:
      unitRows!.find((u) => u.id === x.organisational_unit_id)?.name ??
      c.site.sites.find((u) => u.id === x.organisational_unit_id)?.name ??
      "Unit not visible",
    benefit: x,
  }));
  const catalogued = catalogue(records, "benefit");
  return catalogued.map((r, i) => ({ ...r, benefit: records[i]!.benefit }));
}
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
  includeHistory: boolean,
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
  const distinctTeam = [
    ...new Map(
      activeTeam.map((x) => [
        JSON.stringify([x.membership_id, x.team_role]),
        x,
      ]),
    ).values(),
  ];
  let methodology = "Not set";
  if (d.methodology_version_id) {
    const version = (
      await rows(c, "ci_project_methodology_versions", {
        id: d.methodology_version_id,
      })
    )[0];
    if (version) {
      const method = (
        await rows(c, "ci_project_methodologies", {
          id: version.methodology_id,
        })
      )[0];
      methodology = method
        ? safe(method.name) + " v" + safe(version.version_number)
        : "Not visible";
    } else methodology = "Not visible";
  }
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
    `Unit: ${safe(r.unitName) || "Not visible"}; site: ${safe(c.site.sites.find((x) => x.id === c.site.activeSiteId)?.name)}.`,
    `Methodology: ${methodology}; charter submitted: ${safe(d.charter_submitted_at) || "Not submitted"}.`,
    "Phases:",
    current.length
      ? "Current: " + current.map((x) => safe(x.title_snapshot)).join(", ")
      : phaseRows.length
        ? "No in-progress phase."
        : "Phases appear after the project is started.",
    limited(
      phaseRows,
      (p) =>
        `• ${safe(p.title_snapshot)} — ${safe(phaseStatusLabel(p.status))}`,
    ),
    "Active team:",
    limited(
      distinctTeam,
      (t) =>
        `• ${safe(names.find((x) => x.id === t.membership_id)?.display_name) || "Colleague"} — ${safe(teamRoleLabel(t.team_role))}${activeTeam.filter((x) => x.membership_id === t.membership_id && x.team_role === t.team_role).length > 1 ? (activeTeam.filter((x) => x.membership_id === t.membership_id && x.team_role === t.team_role).length === 2 ? " (listed twice)" : " (listed " + activeTeam.filter((x) => x.membership_id === t.membership_id && x.team_role === t.team_role).length + " times)") : ""}`,
    ),
    includeHistory
      ? "Ended assignments:\n" +
        limited(
          d.team_members.filter((x) => x.valid_to !== null),
          (t) =>
            `• ${safe(names.find((x) => x.id === t.membership_id)?.display_name) || "Colleague"} — ${safe(teamRoleLabel(t.team_role))}; ended ${safe(t.valid_to)}`,
        )
      : "",
    d.completion_snapshot
      ? "Completion snapshot:\n" +
        ["outcome_summary", "lessons_learned", "sustainment_summary"]
          .map((k) => safe(d.completion_snapshot?.[k]))
          .filter(Boolean)
          .join("\n")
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
  const owners = d.owner_membership_id
    ? await rows(c, "organisation_memberships", { id: d.owner_membership_id })
    : [];
  const sourceLinks = Array.isArray(d.source_links) ? d.source_links : [];
  const projectSources = await rows(c, "ci_projects", {
    id: sourceLinks
      .filter((l) => l.resource_type === "ci_project")
      .map((l) => l.source_resource_id),
    site_unit_id: units,
    unit_id: units,
  });
  const suggestionSources = await rows(c, "improvement_suggestions", {
    id: sourceLinks
      .filter((l) => l.resource_type === "improvement_suggestion")
      .map((l) => l.source_resource_id),
    site_unit_id: units,
    origin_unit_id: units,
  });
  const sourceNames = [
    ...projectSources.map(
      (p) => `CI Project: ${safe(p.project_number)} ${safe(p.title)}`,
    ),
    ...suggestionSources.map(
      (p) => `Suggestion: ${safe(p.suggestion_number)} ${safe(p.title)}`,
    ),
  ];
  return [
    recordLabel(r),
    `Owner: ${safe(owners[0]?.display_name) || "Not visible"}; unit: ${safe(d.unit_name || r.unitName) || "Not visible"}.`,
    d.is_standalone_initiative
      ? "Standalone Benefit."
      : "Source: " + limited(sourceNames, (l) => l),
    `Status: ${safe(benefitStatusLabel(d.status))}. ${safe(benefitClassLabel(d.benefit_class))} — ${safe(benefitTypeLabel(d.benefit_class, d.financial_type, d.non_financial_type))}.`,
    `Planned realisation: ${safe(d.planned_realisation_start) || "Not set"} to ${safe(d.planned_realisation_end) || "Not set"}.`,
    current
      ? `Current forecast: v${safe(current.version_number)} (${safe(forecastLifecycleLabel(current.lifecycle))}); ${financial ? money(current.forecast_total_amount, d.reporting_currency_snapshot) : value(current.target_measure_value, current.target_measure_unit)}.`
      : versions.length
        ? "No current forecast."
        : "No forecast has been added yet.",
    "Forecast versions:",
    limited(
      versions,
      (v) =>
        `• v${safe(v.version_number)} — ${safe(forecastLifecycleLabel(v.lifecycle))}; ${safe(v.forecast_start_date)} to ${safe(v.forecast_end_date)}; ${financial ? money(v.forecast_total_amount, d.reporting_currency_snapshot) : value(v.target_measure_value, v.target_measure_unit)}.`,
    ),
    "Forecast periods:",
    limited(
      versions.flatMap((v) =>
        (v.periods ?? []).map((p) => ({ ...p, version: v.version_number })),
      ),
      (p) =>
        `• v${p.version}: ${safe(p.period_start)} to ${safe(p.period_end)} — ${format(p.forecast_amount)}`,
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
  history: readonly string[] = [],
): Promise<{
  message: string;
  href: string;
  questionCard?: WorkspaceQuestionCard;
}> {
  const request = readRequest(text, history);
  if (!request)
    return {
      message: "Ask explicitly to read a CI Project or Benefit status.",
      href: "/platform/projects",
    };
  const href = root(request.kind);
  if (request.withdrawn)
    return { message: "OK, I won't make that change.", href };
  try {
    const { units, entitlements } = await readProjectBenefitScope(
      c,
      request.kind,
    );
    const unitRows = await rows(c, "organisation_units", { id: units });
    const unitName = (id: string) =>
      unitRows.find((x) => x.id === id)?.name ??
      c.site.sites.find((x) => x.id === id)?.name ??
      "Unit not visible";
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
            status: x.status ?? "unknown",
            createdAt: x.created_at ?? "",
            unitName: unitName(x.unit_id),
          }))
        : await loadBenefitCatalogue(c, units, unitRows);
    if (request.validation) {
      const entries = await rows(c, "benefit_realisation_entries", {
        benefit_id: records.map((r) => r.id),
        status: AWAITING_VALIDATION_REALISATION_STATUS,
      });
      const awaiting = records.filter(
        (r) =>
          r.status === AWAITING_VALIDATION_BENEFIT_STATUS ||
          entries.some((e) => e.benefit_id === r.id),
      );
      return {
        message:
          "Benefits waiting for validation at this site:\n" +
          limited(
            awaiting,
            (r) =>
              `• ${recordLabel(r)} — ${safe(benefitStatusLabel(r.status))}${entries.some((e) => e.benefit_id === r.id) ? "; submitted realisation entries" : ""}`,
          ),
        href: benefitsAwaitingValidationHref(),
      };
    }
    check(
      !uuid(normalizeStrictName(request.title)),
      "Use the project or benefit number or title, not a record ID.",
    );
    const entries = catalogue(records, request.kind);
    const record = resolveStrictName(request.title, null, entries);
    if (!record) {
      const exact = entries.filter((e) =>
        [e.name, ...e.aliases, e.label].some(
          (v) => normalizeStrictName(v) === normalizeStrictName(request.title),
        ),
      );
      const options = strictNameOptions(entries)
        .filter((o) => !exact.length || exact.some((e) => e.id === o.id))
        .slice(0, 6);
      const message = exact.length
        ? "Several records match. Choose an exact option."
        : "No matching record at this site. The name wasn't found exactly.";
      const project = request.kind === "project";
      return {
        message,
        href,
        ...(options.length
          ? {
              questionCard: {
                questions: [
                  {
                    id: project
                      ? "project_status_target"
                      : "benefit_status_target",
                    field_key: project
                      ? ("project_status_target" as const)
                      : ("benefit_status_target" as const),
                    prompt: project
                      ? "Which CI Project status should I show?"
                      : "Which Benefit status should I show?",
                    options: options.map((o) => ({
                      label: o.label,
                      value: o.label,
                    })),
                    allow_custom: true,
                  },
                ],
              },
            }
          : {}),
      };
    }
    check(uuid(record.id));
    const message =
      request.kind === "project"
        ? await project(
            c,
            record,
            units,
            organisationHasModuleEntitlement(entitlements, "benefits"),
            organisationHasModuleEntitlement(entitlements, "actions"),
            request.history === true,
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
