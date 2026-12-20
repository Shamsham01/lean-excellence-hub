import "server-only";

import {
  loadRecordDraftOptions,
  type DraftOptionsInput,
} from "@/modules/leanai-context/workspace/record-draft-options";
import type { WorkspaceDraftProposal } from "@/platform/ai/workspace-interactive";

const clean = (value: string) =>
  value.replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "").trim();
const row = (label: string, value: string | null | undefined) => ({
  label,
  value: value ? clean(value) || "Not specified" : "Not specified",
});

export async function prepareWorkspaceDraftProposal(
  input: DraftOptionsInput & { proposal: WorkspaceDraftProposal },
) {
  const { proposal, site, membershipId } = input;
  const isCase = proposal.type === "problem_solving_case.create";
  const draftModule = isCase ? "problem_solving" : "projects";
  const href = isCase
    ? "/platform/problem-solving/new"
    : "/platform/projects/new";
  const fail = (message: string, link?: string) => ({
    ok: false as const,
    message,
    ...(link ? { href: link } : {}),
  });
  try {
    if (site.mode !== "site" || !site.activeSiteId)
      return fail("Choose a specific site before creating a draft.");
    const options = await loadRecordDraftOptions(input, draftModule);
    if ("unavailable" in options)
      return fail(
        options.reason ??
          "Draft options could not be loaded. Please try again.",
      );
    const d = isCase ? proposal.problem_solving_case : proposal.project;
    const unitId =
      (isCase
        ? proposal.problem_solving_case.organisation_unit_id
        : proposal.project.unit_id) ?? site.activeSiteId;
    const ownerId = d.owner_membership_id ?? membershipId;
    const unit = options.units.find((u) => u.id === unitId);
    const owner = options.owners.find((p) => p.membershipId === ownerId);
    if (!unit || !owner)
      return fail(
        "Choose a permitted unit and owner from the current site.",
        href,
      );
    const rows = [
      row("Title", d.title),
      row("Site / unit", unit.name),
      row("Owner", owner.displayName),
      row("Problem statement", d.problem_statement),
      row("Priority", d.priority),
    ];
    if (isCase && "methods" in options) {
      const c = proposal.problem_solving_case;
      const method = options.methods.find(
        (m) => m.methodVersionId === c.method_version_id,
      );
      if (c.method_version_id && !method)
        return fail(
          "Choose a currently published Problem Solving method or leave it unspecified.",
          href,
        );
      rows.push(
        row("Severity", c.severity),
        row(
          "Method",
          method ? method.name + " v" + method.versionNumber : "Not selected",
        ),
        row("Result", "Draft only; not activated"),
      );
      const resolved: WorkspaceDraftProposal = {
        ...proposal,
        problem_solving_case: {
          ...c,
          organisation_unit_id: unit.id,
          owner_membership_id: owner.membershipId,
        },
      };
      return {
        ok: true as const,
        proposal: resolved,
        preview: {
          title: "Review new Problem Solving case draft",
          target: "Problem Solving",
          changes: rows,
        },
      };
    }
    if (proposal.type === "project.create" && "methodologies" in options) {
      const p = proposal.project;
      const method = options.methodologies.find(
        (m) => m.methodologyVersionId === p.methodology_version_id,
      );
      if (p.methodology_version_id && !method)
        return fail(
          "Choose a currently published CI methodology or leave it unspecified.",
          href,
        );
      rows.push(
        row("Objective", p.objective),
        row("Expected impact", p.expected_impact_summary),
        row("Methodology", method?.label ?? "Not selected"),
        row("Result", "Draft only; charter not submitted"),
        ...(!method
          ? [
              row(
                "Before charter submission",
                "Select a published methodology from CI methodologies.",
              ),
            ]
          : []),
      );
      const resolved: WorkspaceDraftProposal = {
        ...proposal,
        project: {
          ...p,
          unit_id: unit.id,
          owner_membership_id: owner.membershipId,
        },
      };
      return {
        ok: true as const,
        proposal: resolved,
        preview: {
          title: "Review new CI Project draft",
          target: "CI Projects",
          changes: rows,
        },
        ...(!options.methodologiesUnavailable && !options.methodologies.length
          ? {
              notice:
                "You can create this draft now. Charter submission requires a published CI methodology.",
              href: "/platform/projects/methodologies",
            }
          : {}),
      };
    }
    return fail("Draft options are unavailable.");
  } catch {
    return fail("Draft options could not be verified. Please try again.");
  }
}
