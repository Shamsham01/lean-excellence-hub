import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { suggestionStatusAllowsAuthorEvidenceUpload } from "@/lib/suggestions/status";
import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
import { platformNavigation } from "@/modules/platform-shell/navigation";
import {
  currentMemberHasGrantPermission,
  currentMemberHasPermission,
  currentMemberHasScopedPermission,
  prefetchMemberGrantPermissions,
  prefetchMemberPermissions,
} from "@/modules/platform-shell/permissions";
import type { CoachEnvelope } from "@/platform/ai/types";
import type { Database } from "@/platform/supabase/database.types";

import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import type { SiteSetupStep } from "./site-setup-readiness-types";
import {
  latestWorkspaceRecordLinks,
  type WorkspaceLinkedRecord,
  type WorkspaceRecordLinkBinding,
} from "./workspace-record-link-token";

export type WorkspaceReplyRoute = { label: string; route: string };

const PORTFOLIO_PATHS = new Set([
  "/platform/suggestions",
  "/platform/actions",
  "/platform/5s",
  "/platform/gemba",
  "/platform/schedule",
  "/platform/projects",
  "/platform/problem-solving",
]);

const NAVIGATION = platformNavigation.filter(({ href }) =>
  PORTFOLIO_PATHS.has(href),
);
const NAV_PERMISSIONS = [
  ...new Set([
    ...NAVIGATION.flatMap(({ viewPermission, alternatePermissions }) => [
      ...(viewPermission ? [viewPermission] : []),
      ...(alternatePermissions ?? []),
    ]),
    "problem_solving.create",
    "projects.manage",
    "suggestions.review",
    "suggestions.manage",
    "skills.catalog.manage",
    "skills.requirements.manage",
    "training.catalog.manage",
    "training.curriculum.manage",
  ]),
];
const GRANT_PERMISSIONS = NAVIGATION.map(({ permission }) => permission);

export async function loadWorkspaceReplyRoutes(
  next?: Pick<SiteSetupStep, "route" | "routeLabel" | "canOpenRoute"> | null,
  site?: ActiveSiteContext,
): Promise<WorkspaceReplyRoute[]> {
  const routes: WorkspaceReplyRoute[] =
    next && next.canOpenRoute !== false
      ? [{ label: next.routeLabel, route: next.route }]
      : [];
  if (
    site &&
    (await (
      site.mode === "site"
        ? currentMemberHasScopedPermission("hierarchy.read", site.activeSiteId)
        : currentMemberHasGrantPermission("hierarchy.read")
    ).catch(() => false))
  )
    routes.push({
      route: "/platform/settings/structure",
      label: "Open organisation structure",
    });
  try {
    const [entitlements] = await Promise.all([
      loadCurrentOrganisationEntitlements(),
      prefetchMemberPermissions(NAV_PERMISSIONS),
      prefetchMemberGrantPermissions(GRANT_PERMISSIONS),
    ]);
    if (
      organisationHasModuleEntitlement(entitlements, "problem_solving") &&
      (await currentMemberHasPermission("problem_solving.create"))
    )
      routes.push({
        route: "/platform/problem-solving/new",
        label: "Open new Problem Solving case",
      });
    if (organisationHasModuleEntitlement(entitlements, "projects")) {
      if (await currentMemberHasPermission("projects.manage"))
        routes.push({
          route: "/platform/projects/new",
          label: "Open new CI Project",
        });
      if (await currentMemberHasScopedPermission("projects.manage", null))
        routes.push({
          route: "/platform/projects/methodologies",
          label: "Open CI methodologies",
        });
    }
    const catalogueSetup = [
      {
        module: "skills",
        route: "/platform/skills/setup",
        label: "Open Skills setup",
        permissions: ["skills.catalog.manage", "skills.requirements.manage"],
      },
      {
        module: "training",
        route: "/platform/training/setup",
        label: "Open Training setup",
        permissions: ["training.catalog.manage", "training.curriculum.manage"],
      },
    ] as const;
    await Promise.allSettled(
      catalogueSetup.map(async ({ module, route, label, permissions }) => {
        if (
          organisationHasModuleEntitlement(entitlements, module) &&
          (
            await Promise.all(
              permissions.map((permission) =>
                currentMemberHasPermission(permission),
              ),
            )
          ).every(Boolean)
        )
          routes.push({ route, label });
      }),
    );
    await Promise.allSettled(
      NAVIGATION.map(async (item) => {
        if (
          item.planModule &&
          !organisationHasModuleEntitlement(entitlements, item.planModule)
        )
          return;
        const [grant, ...alternates] = await Promise.all([
          currentMemberHasGrantPermission(item.permission),
          ...[
            ...(item.viewPermission ? [item.viewPermission] : []),
            ...(item.alternatePermissions ?? []),
          ].map((permission) => currentMemberHasPermission(permission)),
        ]);
        if (grant || alternates.some(Boolean))
          routes.push({ label: `Open ${item.label}`, route: item.href });
        if (item.href === "/platform/actions" && grant)
          routes.push({
            label: "Open overdue actions",
            route: "/platform/actions?due=overdue",
          });
        if (
          item.href === "/platform/suggestions" &&
          (
            await Promise.all([
              currentMemberHasPermission("suggestions.review"),
              currentMemberHasPermission("suggestions.manage"),
            ])
          ).some(Boolean)
        )
          routes.push({
            label: "Open Suggestions review queue",
            route: "/platform/suggestions/review",
          });
      }),
    );
  } catch {
    // Unavailable permissions cannot make an unverified destination usable.
  }
  const unique = new Map(routes.map((route) => [route.route, route]));
  return [...unique.values()].sort((left, right) =>
    left.route.localeCompare(right.route),
  );
}

const modules = {
  suggestion: { route: "/platform/suggestions", label: "Open suggestion" },
  action: { route: "/platform/actions", label: "Open action" },
} as const;

function followUpIntent(message: string): {
  photo: boolean;
  kind: WorkspaceLinkedRecord["kind"] | null;
} | null {
  const input = message.trim();
  if (input.length > 280) return null;

  if (
    /\b(?:another|a different|the other)\s+(?:suggestion|action)\b/i.test(
      input,
    ) ||
    /\b(?:suggestion|action)\s*(?:#|\b(?:named|called|titled|id)\b)/i.test(
      input,
    )
  )
    return null;

  const suggestion = /\bsuggestion\b/i.test(input);
  const action = /\baction\b/i.test(input);
  if (
    (suggestion && action) ||
    /\b(?:projects?|audits?|gemba|maturity|programme|5s|profile|schedule|site setup|case)\b/i.test(
      input,
    )
  )
    return null;
  const kind = suggestion ? "suggestion" : action ? "action" : null;
  const photo =
    /\b(?:upload|attach|add)\b/i.test(input) &&
    /\b(?:photo|picture|image|photos|pictures|images|attachment|evidence)\b/i.test(
      input,
    );
  const edit = /\b(?:edit|update|change|modify|amend|correct)\b/i.test(input);
  const refersBack =
    /\b(?:it|that|this|the one|my last|just created|just submitted|on it|to it)\b/i.test(
      input,
    );
  const recordReference =
    (kind || refersBack) &&
    /\b(?:open|view|see|about|link|show|find)\b/i.test(input);
  if (photo || (edit && (kind || refersBack)) || recordReference)
    return { kind, photo };
  return null;
}

async function readLinkedRecord(
  supabase: SupabaseClient<Database>,
  record: WorkspaceLinkedRecord,
) {
  try {
    const result =
      record.kind === "suggestion"
        ? await supabase.rpc("get_suggestion_detail", {
            target_suggestion_id: record.id,
          })
        : await supabase.rpc("get_action_detail", {
            target_action_id: record.id,
          });
    const { data, error } = result;
    return !error &&
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      data.id === record.id
      ? data
      : null;
  } catch {
    return null;
  }
}

function suggestionPhotoResponse(
  original: CoachEnvelope,
  detail: Awaited<ReturnType<typeof readLinkedRecord>>,
  binding: WorkspaceRecordLinkBinding,
  scopeName?: string | null,
): CoachEnvelope {
  const draft =
    detail?.author_membership_id === binding.membershipId &&
    typeof detail.status === "string" &&
    suggestionStatusAllowsAuthorEvidenceUpload(detail.status);
  const instruction = draft
    ? "This suggestion is still a draft. Open it and use Evidence to attach a photo."
    : "Authors can attach photos while a suggestion is a draft. After submitting it, you can’t add photos yourself as the author.";
  const scope =
    scopeName?.replace(/\s+/gu, " ").trim().slice(0, 80) ||
    (binding.siteMode === "site" ? "the selected site" : "All sites");
  return {
    ...original,
    message: `Scope: ${scope}. I can’t upload a photo from chat. ${instruction}`,
  };
}

export async function polishWorkspaceReplyLink({
  supabase,
  envelope,
  userMessage,
  routes,
  recordLinkTokens,
  binding,
  scopeName,
  hasAttachments = false,
}: {
  supabase: SupabaseClient<Database>;
  envelope: CoachEnvelope;
  userMessage: string;
  routes: WorkspaceReplyRoute[];
  recordLinkTokens: unknown;
  binding: WorkspaceRecordLinkBinding;
  scopeName?: string | null;
  hasAttachments?: boolean;
}): Promise<CoachEnvelope> {
  const next =
    routes.find(({ route }) => route === envelope.suggested_next_step?.route) ??
    null;
  let polished = { ...envelope, suggested_next_step: next };
  const intent = followUpIntent(userMessage);
  if (!intent || envelope.record_proposal || envelope.question_card)
    return polished;

  const records = latestWorkspaceRecordLinks(binding, recordLinkTokens);
  // An explicit module can match its own latest creation. An implicit follow-up
  // belongs only to the most recent creation, never an older record chosen by the model.
  const record = intent.kind
    ? records.find(({ kind }) => kind === intent.kind)
    : records[0];
  const kind =
    intent.kind ??
    record?.kind ??
    (next?.route === modules.suggestion.route
      ? "suggestion"
      : next?.route === modules.action.route
        ? "action"
        : null);
  if (!kind) return polished;
  const listPath = modules[kind].route;
  if (
    next &&
    next.route !== listPath &&
    !(intent.photo && kind === "suggestion")
  )
    return polished;
  const detail = record ? await readLinkedRecord(supabase, record) : null;
  if (intent.photo && kind === "suggestion" && !hasAttachments) {
    polished = suggestionPhotoResponse(polished, detail, binding, scopeName);
  }
  return {
    ...polished,
    suggested_next_step:
      next && next.route !== listPath
        ? next
        : detail && record
          ? { label: modules[kind].label, route: `${listPath}/${record.id}` }
          : (routes.find(({ route }) => route === listPath) ?? null),
  };
}
