import "server-only";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { invitationExpiresAt } from "@/modules/identity/invitation-constants";
import {
  createInvitationToken,
  invitationTokenDigest,
} from "@/modules/identity/invitations";
import { scheduleAndDispatchOrganisationInvitationEmail } from "@/modules/identity/schedule-invitation-email";
import {
  buildMaturityQuickStartDefinition,
  LEH_OPERATIONAL_EXCELLENCE_STANDARD_KEY,
  requireCanonicalMaturityTemplate,
} from "@/modules/maturity/templates";
import { toCustomerErrorMessage as toPeopleCustomerErrorMessage } from "@/modules/people/customer-errors";
import { toSkillsAuthoringError } from "@/modules/skills/errors";
import { toTrainingCatalogErrorMessage } from "@/modules/training/catalog-errors";
import type { Database, Json } from "@/platform/supabase/database.types";

import type { ApplyWorkspaceProposalResult } from "./apply-proposal";
import type { SetupPlan6B } from "./setup-proposal-6b";

const uuid = z.string().uuid();
const peopleHref = "/platform/settings/people";

function refresh(href: string) {
  for (const path of new Set([
    "/platform",
    "/platform/setup",
    "/platform/leanai",
    "/platform/maturity",
    "/platform/maturity/models",
    "/platform/skills",
    "/platform/skills/setup",
    "/platform/skills/matrix",
    "/platform/training",
    "/platform/training/setup",
    "/platform/training/courses",
    peopleHref,
    href,
  ]))
    revalidatePath(path);
}

export async function applyWorkspaceSetup6B({
  supabase,
  organisationId,
  plan,
  definition,
  retryRecordId,
  rememberDraft,
  signRetry,
}: {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  plan: SetupPlan6B;
  definition: Json | undefined;
  retryRecordId: string | undefined;
  rememberDraft: (id: string) => void;
  signRetry: (id: string) => string | null;
}): Promise<ApplyWorkspaceProposalResult> {
  if (plan.type === "people_invitation.send") {
    if (retryRecordId)
      return {
        ok: false,
        message: "This retry does not match a saved setup draft.",
      };
    const invitationToken = createInvitationToken();
    const { data: invitationId, error } = await supabase.rpc(
      "issue_organisation_member_invitation_grants",
      {
        invitation_recipient_type: "email",
        invitation_canonical_recipient: plan.email,
        invitation_token_digest: invitationTokenDigest(invitationToken),
        invitation_expires_at: invitationExpiresAt(),
        offered_grants: plan.grants.map((grant) => ({
          role_version_id: grant.roleVersionId,
          scope_type: grant.scopeType,
          scope_unit_id: grant.scopeUnitId,
        })),
        ...(plan.displayName
          ? { intended_display_name: plan.displayName }
          : {}),
        intended_organisational_unit_id: plan.grants[0]!.scopeUnitId,
      },
    );
    if (error || !invitationId)
      return {
        ok: false,
        message:
          error?.code === "23505"
            ? "A pending invitation already exists for this email address. Reissue the existing invitation from People settings."
            : toPeopleCustomerErrorMessage(
                error,
                "Unable to create the invitation. Check the details and try again.",
              ),
      };
    let sent = false;
    try {
      const delivery = await scheduleAndDispatchOrganisationInvitationEmail({
        invitationId,
        invitationToken,
      });
      sent = delivery.ok && delivery.emailDispatched;
    } catch {
      // Never return dispatch internals (including URL, token or inbox proof).
    }
    refresh(peopleHref);
    return {
      ok: true,
      recordType: "people_invitation",
      id: invitationId,
      label: plan.email,
      href: peopleHref,
      ...(!sent
        ? {
            warning:
              "The invitation was created but the email could not be sent. Reissue it from People settings.",
          }
        : {}),
    };
  }

  let recordId = retryRecordId;
  if (!recordId) {
    if (plan.type !== "maturity_quick_start.publish" && !definition)
      return {
        ok: false,
        message:
          "The starter definition is unavailable. Request a new proposal.",
      };
    const drafted =
      plan.type === "maturity_quick_start.publish"
        ? await supabase.rpc("create_maturity_model_draft_from_definition", {
            target_declared_template_key:
              LEH_OPERATIONAL_EXCELLENCE_STANDARD_KEY,
            target_definition: buildMaturityQuickStartDefinition(
              requireCanonicalMaturityTemplate(
                LEH_OPERATIONAL_EXCELLENCE_STANDARD_KEY,
              ),
            ) as unknown as Json,
          })
        : await supabase.rpc(
            plan.type === "skills_quick_start.draft"
              ? "create_skill_setup_draft"
              : "create_training_setup_draft",
            {
              target_definition: definition!,
              target_idempotency_key: plan.idempotencyKey,
            },
          );
    if (
      drafted.error ||
      !drafted.data ||
      !uuid.safeParse(drafted.data).success
    ) {
      const fallback = "The setup draft could not be saved.";
      return {
        ok: false,
        message:
          plan.type === "skills_quick_start.draft"
            ? toSkillsAuthoringError(drafted.error, fallback)
            : plan.type === "training_quick_start.publish"
              ? toTrainingCatalogErrorMessage(drafted.error, fallback)
              : fallback,
      };
    }
    recordId = drafted.data;
    rememberDraft(recordId);
  }

  // The existing Skills publish RPC requires at least one mapped role
  // requirement. Chat deliberately does not create mappings.
  if (plan.type === "skills_quick_start.draft") {
    const href = `/platform/skills/setup/drafts/${recordId}`;
    refresh(href);
    return {
      ok: true,
      recordType: "skills_bundle",
      id: recordId,
      label: "Skills starter",
      href,
      warning:
        "Saved as a draft. Publishing requires at least one role requirement. Review this draft; map roles in a new Skills setup draft before publishing.",
    };
  }

  const failedDraft = () => {
    const token = signRetry(recordId!);
    return {
      ok: false as const,
      message:
        "The draft was created but could not be published. Retry to publish the same draft.",
      ...(token ? { setupRetryToken: token } : {}),
    };
  };

  let href: string;
  let label: string;
  let recordType: "maturity_framework" | "training_bundle";
  try {
    if (plan.type === "maturity_quick_start.publish") {
      const version = await supabase
        .from("maturity_model_versions")
        .select("id")
        .eq("organisation_id", organisationId)
        .eq("model_id", recordId)
        .eq("version_number", 1)
        .eq("status", "draft")
        .single();
      if (version.error || !version.data) return failedDraft();
      const published = await supabase.rpc("publish_maturity_model_version", {
        target_model_version_id: version.data.id,
      });
      if (published.error || published.data !== true) return failedDraft();
      href = `/platform/maturity/models/${recordId}`;
      label = "LEH Operational Excellence Standard";
      recordType = "maturity_framework";
    } else {
      const published = await supabase.rpc("publish_training_setup_bundle", {
        target_bundle_id: recordId,
      });
      if (published.error || published.data !== true) return failedDraft();
      href = `/platform/training/setup/drafts/${recordId}`;
      label = "Training starter";
      recordType = "training_bundle";
    }
  } catch {
    return failedDraft();
  }
  refresh(href);
  return { ok: true, recordType, id: recordId, label, href };
}
