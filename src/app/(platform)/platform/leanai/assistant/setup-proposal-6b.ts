import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadCurrentOrganisationEntitlements } from "@/modules/billing/load-current-entitlements";
import { organisationHasModuleEntitlement } from "@/modules/billing/module-entitlements";
import {
  loadWorkspaceInviteAccess,
  workspaceAccessKey,
  type WorkspaceInvitationGrant,
} from "@/modules/leanai-context/workspace/setup-invite-access";
import type { ActiveSiteContext } from "@/modules/organisation/site-context";
import { currentMemberHasPermission } from "@/modules/platform-shell/permissions";
import { buildStarterPackDefinition as buildSkills } from "@/modules/skills/setup/definition";
import { requireSkillsStarterPack } from "@/modules/skills/templates/catalogue";
import { buildStarterPackDefinition as buildTraining } from "@/modules/training/setup/definition";
import { requireTrainingStarterPack } from "@/modules/training/templates/catalogue";
import type { WorkspaceSetupProposal } from "@/platform/ai/workspace-interactive";
import type { Database, Json } from "@/platform/supabase/database.types";

export type SetupPlan6B =
  | {
      type: "people_invitation.send";
      email: string;
      displayName: string | null;
      grants: WorkspaceInvitationGrant[];
      accessLabel: string;
    }
  | { type: "maturity_quick_start.publish" }
  | {
      type: "skills_quick_start.draft";
      packKey: string;
      idempotencyKey: string;
    }
  | {
      type: "training_quick_start.publish";
      packKey: string;
      idempotencyKey: string;
    };

const fail = (message: string, href?: string) => ({
  ok: false as const,
  message,
  ...(href ? { href } : {}),
});
const changed = () =>
  fail("This setup plan changed. Request a new proposal before approving.");
const show = (
  plan: SetupPlan6B,
  title: string,
  target: string,
  values: [string, string][],
  definition?: Json,
) => ({
  ok: true as const,
  plan,
  preview: {
    title,
    target,
    changes: values.map(([label, value]) => ({ label, value })),
  },
  ...(definition === undefined ? {} : { definition }),
});
const starterName = "LEH Operational Excellence Standard";

async function readCodes(
  supabase: SupabaseClient<Database>,
  table: "skills" | "training_courses" | "training_curricula",
  organisationId: string,
) {
  const codes: string[] = [];
  for (let start = 0; ; start += 500) {
    const result = await supabase
      .from(table)
      .select("code")
      .eq("organisation_id", organisationId)
      .order("id")
      .range(start, start + 499);
    if (result.error) throw result.error;
    const rows = result.data ?? [];
    codes.push(...rows.map(({ code }) => code));
    if (rows.length < 500) return codes;
  }
}

export async function prepareWorkspaceSetupProposal6B({
  supabase,
  organisationId,
  organisationName,
  site,
  proposal,
  approvedPlan,
  retryRecordId,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  organisationName?: string;
  site: ActiveSiteContext;
  proposal: WorkspaceSetupProposal;
  approvedPlan?: SetupPlan6B;
  retryRecordId?: string;
}) {
  const siteId = site.mode === "site" ? site.activeSiteId : null;
  const selected = site.sites.find(({ id }) => id === siteId);
  if (!siteId || !selected)
    return fail("Choose a specific site before setting this up in chat.");
  if (approvedPlan && approvedPlan.type !== proposal.type) return changed();
  if (proposal.type === "people_invitation.send") {
    if (retryRecordId) return changed();
    const peopleHref = "/platform/settings/people";
    const email = proposal.setup.email;
    const access = proposal.setup.access;
    const displayName = proposal.setup.display_name ?? null;
    if (!email || !access) return changed();
    const options = await loadWorkspaceInviteAccess(site);
    if (!options.length)
      return fail(
        "You do not have delegatable access for invitations at this site.",
      );
    const offer = options.find(
      ({ value }) => workspaceAccessKey(value) === workspaceAccessKey(access),
    );
    if (!offer)
      return fail(
        "Choose one of the available, unambiguous access roles for this site.",
        peopleHref,
      );
    const plan: SetupPlan6B = {
      type: proposal.type,
      email,
      displayName,
      grants: offer.grants,
      accessLabel: offer.label,
    };
    if (approvedPlan && JSON.stringify(approvedPlan) !== JSON.stringify(plan))
      return changed();
    const pending = await supabase
      .from("organisation_invitations")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("canonical_recipient", email)
      .eq("status", "pending")
      .limit(1);
    if (pending.error) throw pending.error;
    if (pending.data?.length)
      return fail(
        "A pending invitation already exists for this email address. Manage it in People settings.",
        peopleHref,
      );
    return show(
      plan,
      `Review invitation for ${email}`,
      "People & invitations",
      [
        ["Email", email],
        ...(displayName ? [["Name", displayName] as [string, string]] : []),
        ["Access", offer.roleLabels.join(", ")],
        ["Scope", selected.name],
        ["Expires", "7 days after sending"],
        [
          "Email delivery",
          "An invitation email is sent to this address when you click Approve & Create.",
        ],
      ],
    );
  }

  const moduleCode =
    proposal.type === "maturity_quick_start.publish"
      ? "maturity"
      : proposal.type === "skills_quick_start.draft"
        ? "skills"
        : proposal.type === "training_quick_start.publish"
          ? "training"
          : null;
  if (!moduleCode) return changed();
  if (
    !organisationHasModuleEntitlement(
      await loadCurrentOrganisationEntitlements(),
      moduleCode,
    )
  )
    return fail("This module is not available for your organisation.");
  const permissions =
    moduleCode === "maturity"
      ? ["maturity.models.manage"]
      : moduleCode === "skills"
        ? ["skills.catalog.manage", "skills.requirements.manage"]
        : ["training.catalog.manage", "training.curriculum.manage"];
  if (
    !(await Promise.all(permissions.map(currentMemberHasPermission))).every(
      Boolean,
    )
  )
    return fail("You do not have permission to set this up in chat.");
  const scope = organisationName ?? "Organisation";
  if (proposal.type === "maturity_quick_start.publish") {
    const href = "/platform/maturity/models";
    const published = await supabase
      .from("maturity_model_versions")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("status", "published")
      .limit(1);
    if (published.error) throw published.error;
    if (published.data?.length)
      return fail("A published Maturity framework already exists.", href);
    const draftQuery = supabase
      .from("maturity_models")
      .select("id,maturity_model_versions!inner(id)")
      .eq("organisation_id", organisationId)
      .eq("display_name", starterName)
      .eq("maturity_model_versions.status", "draft");
    const duplicate = await (
      retryRecordId ? draftQuery.neq("id", retryRecordId) : draftQuery
    ).limit(1);
    if (duplicate.error) throw duplicate.error;
    if (duplicate.data?.length)
      return fail(
        "A Maturity starter draft already exists. Finish it in Maturity settings.",
        href,
      );
    if (retryRecordId) {
      const draft = await supabase
        .from("maturity_models")
        .select("id,maturity_model_versions!inner(id)")
        .eq("organisation_id", organisationId)
        .eq("id", retryRecordId)
        .eq("display_name", starterName)
        .eq("maturity_model_versions.status", "draft")
        .maybeSingle();
      if (draft.error || !draft.data) return changed();
    }
    return show(
      { type: proposal.type },
      "Review Maturity starter",
      "Maturity frameworks",
      [
        ["Starter", starterName],
        ["Scope", scope],
        ["Contents", "5 levels, 5 pillars, 30 criteria"],
        ["Result", "Created and published"],
      ],
    );
  }
  if (
    proposal.type !== "skills_quick_start.draft" &&
    proposal.type !== "training_quick_start.publish"
  )
    return changed();
  const skills = proposal.type === "skills_quick_start.draft";
  const href = skills ? "/platform/skills/setup" : "/platform/training/setup";
  const packKey =
    proposal.setup.pack ??
    (skills
      ? "leh-general-manufacturing-skills"
      : "leh-manufacturing-training-starter");
  const prior =
    approvedPlan && "packKey" in approvedPlan ? approvedPlan : undefined;
  if (prior && prior.packKey !== packKey) return changed();
  if (retryRecordId && !prior) return changed();
  const plan = {
    type: proposal.type,
    packKey,
    idempotencyKey: prior?.idempotencyKey ?? randomUUID(),
  } satisfies SetupPlan6B;
  const table = skills ? "skill_setup_bundles" : "training_setup_bundles";
  const duplicates = supabase
    .from(table)
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("template_key", packKey)
    .in("status", ["draft", "published"]);
  const [existing, catalogue] = await Promise.all([
    (retryRecordId ? duplicates.neq("id", retryRecordId) : duplicates).limit(1),
    supabase
      .from(skills ? "skills" : "training_course_versions")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("status", skills ? "active" : "published")
      .limit(1),
  ]);
  if (existing.error || catalogue.error)
    throw existing.error ?? catalogue.error;
  if (existing.data?.length)
    return fail(
      "This starter already has a draft or published bundle. Open setup to review it.",
      href,
    );
  if (catalogue.data?.length)
    return fail("This organisation catalogue is already set up.", href);
  if (retryRecordId) {
    const draft = await supabase
      .from(table)
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("id", retryRecordId)
      .eq("template_key", packKey)
      .eq("idempotency_key", plan.idempotencyKey)
      .eq("status", "draft")
      .maybeSingle();
    if (draft.error || !draft.data) return changed();
  }
  const finish = (name: string, count: number, definition?: Json) =>
    show(
      plan,
      `Review ${skills ? "Skills" : "Training"} starter`,
      name,
      [
        ["Starter", name],
        [skills ? "Skills" : "Courses", String(count)],
        ["Scope", "Organisation catalogue"],
        [
          "Role requirements",
          skills
            ? "At least one required before publishing; map in setup"
            : "None yet; map roles later in setup",
        ],
        [
          "Result",
          skills ? "Saved as a draft; not published" : "Created and published",
        ],
      ],
      definition,
    );
  if (skills) {
    const pack = requireSkillsStarterPack(packKey);
    if (retryRecordId) return finish(pack.name, pack.skills.length);
    const defined = buildSkills({
      pack,
      applicability: "organisation",
      unitIds: [],
      roleMappings: [],
      scaleResolution: "create",
      existingCodes: await readCodes(supabase, "skills", organisationId),
    });
    return defined.ok
      ? finish(
          pack.name,
          pack.skills.length,
          defined.definition as unknown as Json,
        )
      : fail(defined.message, href);
  }
  const pack = requireTrainingStarterPack(packKey);
  if (retryRecordId) return finish(pack.name, pack.courses.length);
  const [existingCourseCodes, existingCurriculumCodes] = await Promise.all([
    readCodes(supabase, "training_courses", organisationId),
    readCodes(supabase, "training_curricula", organisationId),
  ]);
  const defined = buildTraining({
    pack,
    roleMappings: [],
    existingCourseCodes,
    existingCurriculumCodes,
  });
  return defined.ok
    ? finish(
        pack.name,
        pack.courses.length,
        defined.definition as unknown as Json,
      )
    : fail(defined.message, href);
}
