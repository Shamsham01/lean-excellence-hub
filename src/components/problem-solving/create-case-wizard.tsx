"use client";

import { useState } from "react";

import { linkProblemSolvingCaseToCiProject } from "@/app/(platform)/platform/projects/linking-actions";
import {
  addProblemSolvingSourceLink,
  createProblemSolvingCaseDraft,
  updateProblemSolvingCaseDraft,
} from "@/app/(platform)/platform/problem-solving/actions";
import { ProjectSelect } from "@/components/projects/project-select";
import { RelatedWorkPanel } from "@/components/problem-solving/related-work-panel";
import { OrganisationalUnitSelect } from "@/components/organisation/organisational-unit-select";
import { PersonSelect } from "@/components/people/person-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  resolveSelectorValue,
  type PersonSelectOption,
  type UnitSelectOption,
} from "@/modules/organisation/site-context";
import {
  PRIORITIES,
  priorityLabel,
  SEVERITIES,
  severityLabel,
} from "@/lib/problem-solving/status";
import { problemSolvingMethodActivationSummary } from "@/lib/problem-solving/method-activation";
import type { ProblemSolvingMethod } from "@/lib/problem-solving/types";
import type { ProjectSelectorOption } from "@/lib/projects/types";
import { navigateTo } from "@/lib/navigation/navigate";
import { WizardStepProgressNav } from "@/components/ui/wizard-step-progress-nav";

const WIZARD_STEPS = [
  "Basics",
  "Problem",
  "Scope",
  "Classification",
  "Method",
  "Review",
] as const;

type CreateCaseWizardProps = {
  units: UnitSelectOption[];
  members: PersonSelectOption[];
  methods: ProblemSolvingMethod[];
  projects: ProjectSelectorOption[];
  requiresSiteSelection?: boolean;
};

export function CreateCaseWizard({
  units,
  members,
  methods,
  projects,
  requiresSiteSelection = false,
}: CreateCaseWizardProps) {
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [unitId, setUnitId] = useState(() => resolveSelectorValue(units));
  const [ownerId, setOwnerId] = useState(() => resolveSelectorValue(members));
  const [facilitatorId, setFacilitatorId] = useState("");
  const [problemStatement, setProblemStatement] = useState("");
  const [background, setBackground] = useState("");
  const [businessImpact, setBusinessImpact] = useState("");
  const [scopeIn, setScopeIn] = useState("");
  const [scopeOut, setScopeOut] = useState("");
  const [targetCondition, setTargetCondition] = useState("");
  const [detectedAt, setDetectedAt] = useState("");
  const [severity, setSeverity] = useState<string>(SEVERITIES[1]);
  const [priority, setPriority] = useState<string>(PRIORITIES[1]);
  const [methodVersionId, setMethodVersionId] = useState("");
  const [linkedProjectId, setLinkedProjectId] = useState("");
  const [sourceResourceId, setSourceResourceId] = useState("");

  function nextStep() {
    if (step === 0 && (!title.trim() || !unitId || !ownerId)) {
      setError("Title, unit, and owner are required");
      return;
    }
    setError(null);
    setStep((current) => Math.min(current + 1, WIZARD_STEPS.length - 1));
  }

  function prevStep() {
    setStep((current) => Math.max(current - 1, 0));
  }

  const selectedMethod = methods.find(
    (method) => method.current_version?.id === methodVersionId,
  );
  const selectedMethodExplainer = selectedMethod
    ? problemSolvingMethodActivationSummary(selectedMethod)
    : null;
  const selectedMethodLabel = selectedMethod?.current_version
    ? `${selectedMethod.name} (v${selectedMethod.current_version.version_number})`
    : "Select later on activation";

  function isStepComplete(stepIndex: number) {
    if (stepIndex === 0) {
      return Boolean(title.trim() && unitId && ownerId);
    }
    return stepIndex < step;
  }

  async function handleCreate() {
    if (!title.trim() || !unitId || !ownerId) {
      setError("Title, unit, and owner are required");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const draftResult = await createProblemSolvingCaseDraft({
        title: title.trim(),
        organisationalUnitId: unitId,
        ownerMembershipId: ownerId,
        ...(problemStatement.trim()
          ? { problemStatement: problemStatement.trim() }
          : {}),
        ...(background.trim() ? { background: background.trim() } : {}),
        ...(businessImpact.trim()
          ? { businessImpact: businessImpact.trim() }
          : {}),
        ...(scopeIn.trim() ? { scopeIn: scopeIn.trim() } : {}),
        ...(scopeOut.trim() ? { scopeOut: scopeOut.trim() } : {}),
        ...(targetCondition.trim()
          ? { targetCondition: targetCondition.trim() }
          : {}),
        ...(detectedAt
          ? { detectedAt: new Date(detectedAt).toISOString() }
          : {}),
        severity,
        priority,
        ...(facilitatorId ? { facilitatorMembershipId: facilitatorId } : {}),
        ...(methodVersionId ? { methodVersionId } : {}),
      });
      if (draftResult.error || !draftResult.id) {
        throw new Error(draftResult.error ?? "Draft creation failed");
      }
      const caseId = draftResult.id;

      const updateResult = await updateProblemSolvingCaseDraft({
        caseId,
        title: title.trim(),
        ...(problemStatement.trim()
          ? { problemStatement: problemStatement.trim() }
          : {}),
        ...(background.trim() ? { background: background.trim() } : {}),
        ...(businessImpact.trim()
          ? { businessImpact: businessImpact.trim() }
          : {}),
        ...(scopeIn.trim() ? { scopeIn: scopeIn.trim() } : {}),
        ...(scopeOut.trim() ? { scopeOut: scopeOut.trim() } : {}),
        ...(targetCondition.trim()
          ? { targetCondition: targetCondition.trim() }
          : {}),
        ...(detectedAt
          ? { detectedAt: new Date(detectedAt).toISOString() }
          : {}),
        severity,
        priority,
        ownerMembershipId: ownerId,
        ...(facilitatorId ? { facilitatorMembershipId: facilitatorId } : {}),
        ...(methodVersionId ? { methodVersionId } : {}),
      });
      if (updateResult.error) throw new Error(updateResult.error);

      if (linkedProjectId.trim()) {
        const linkResult = await linkProblemSolvingCaseToCiProject(
          caseId,
          linkedProjectId.trim(),
        );
        if (linkResult.error) throw new Error(linkResult.error);
      }

      if (sourceResourceId.trim()) {
        await addProblemSolvingSourceLink(
          caseId,
          sourceResourceId.trim(),
          "primary",
        );
      }

      navigateTo(`/platform/problem-solving/${caseId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Case creation failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-6"
      data-testid="create-problem-solving-wizard"
    >
      <WizardStepProgressNav
        ariaLabel="Create problem solving case steps"
        steps={WIZARD_STEPS}
        activeStep={step}
        isStepComplete={isStepComplete}
        onSelectStep={setStep}
        testId="create-case-step-nav"
      />

      <Card>
        <CardHeader>
          <CardTitle>{WIZARD_STEPS[step]}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {step === 0 ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                <span>Case title</span>
                <Input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  data-testid="create-case-title"
                />
              </label>
              <OrganisationalUnitSelect
                label="Organisation unit"
                options={units}
                value={unitId}
                onChange={setUnitId}
                required
                requiresSiteSelection={requiresSiteSelection}
                testId="case-unit-select"
              />
              <PersonSelect
                label="Owner"
                options={members}
                value={ownerId}
                onChange={setOwnerId}
                required
                requiresSiteSelection={requiresSiteSelection}
                testId="create-case-owner"
              />
              <PersonSelect
                label="Facilitator (optional)"
                options={members}
                value={facilitatorId}
                onChange={setFacilitatorId}
                allowEmpty
                emptyOptionLabel="None"
                requiresSiteSelection={requiresSiteSelection}
                testId="create-case-facilitator"
              />
            </>
          ) : null}

          {step === 1 ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                <span>Problem statement</span>
                <Textarea
                  rows={3}
                  value={problemStatement}
                  onChange={(e) => setProblemStatement(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>Background</span>
                <Textarea
                  rows={3}
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                />
              </label>
              <RelatedWorkPanel
                mode="draft"
                queryText={`${title} ${problemStatement}`.trim()}
              />
              <label className="flex flex-col gap-1 text-sm">
                <span>Business impact</span>
                <Textarea
                  rows={3}
                  value={businessImpact}
                  onChange={(e) => setBusinessImpact(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>Detected at</span>
                <Input
                  type="datetime-local"
                  value={detectedAt}
                  onChange={(e) => setDetectedAt(e.target.value)}
                />
              </label>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                <span>Scope in</span>
                <Textarea
                  rows={2}
                  value={scopeIn}
                  onChange={(e) => setScopeIn(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>Scope out</span>
                <Textarea
                  rows={2}
                  value={scopeOut}
                  onChange={(e) => setScopeOut(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>Target condition</span>
                <Textarea
                  rows={3}
                  value={targetCondition}
                  onChange={(e) => setTargetCondition(e.target.value)}
                />
              </label>
            </>
          ) : null}

          {step === 3 ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                <span>Severity</span>
                <select
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value)}
                >
                  {SEVERITIES.map((value) => (
                    <option key={value} value={value}>
                      {severityLabel(value)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>Priority</span>
                <select
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                >
                  {PRIORITIES.map((value) => (
                    <option key={value} value={value}>
                      {priorityLabel(value)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}

          {step === 4 ? (
            <>
              <label className="flex flex-col gap-1 text-sm">
                <span>Method version</span>
                <select
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                  value={methodVersionId}
                  onChange={(e) => setMethodVersionId(e.target.value)}
                  data-testid="create-case-method-version"
                >
                  <option value="">Select later on activation</option>
                  {methods.map((method) =>
                    method.current_version ? (
                      <option
                        key={method.current_version.id}
                        value={method.current_version.id}
                      >
                        {method.name} (v{method.current_version.version_number})
                      </option>
                    ) : null,
                  )}
                </select>
              </label>
              {selectedMethodExplainer ? (
                <p
                  className="text-xs text-muted-foreground"
                  data-testid="create-case-method-explainer"
                >
                  {selectedMethodExplainer}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Choose a method now, or select later when you activate the
                  case. Activation will not pick one for you.
                </p>
              )}
              <ProjectSelect
                options={projects}
                value={linkedProjectId}
                onChange={setLinkedProjectId}
                requiresSiteSelection={requiresSiteSelection}
              />
              <label className="flex flex-col gap-1 text-sm">
                <span>Other source resource ID (optional)</span>
                <Input
                  value={sourceResourceId}
                  onChange={(e) => setSourceResourceId(e.target.value)}
                  placeholder="Suggestion or other resource UUID"
                  data-testid="create-case-other-source-id"
                />
              </label>
            </>
          ) : null}

          {step === 5 ? (
            <dl className="grid gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Title</dt>
                <dd className="font-medium">{title || "—"}</dd>
              </div>
              <div data-testid="create-case-review-method">
                <dt className="text-muted-foreground">Method</dt>
                <dd className="font-medium">{selectedMethodLabel}</dd>
                {selectedMethodExplainer ? (
                  <p
                    className="mt-1 text-xs text-muted-foreground"
                    data-testid="create-case-review-method-explainer"
                  >
                    {selectedMethodExplainer}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    No method is pinned yet. You will need to choose one
                    explicitly before activation.
                  </p>
                )}
              </div>
              <div>
                <dt className="text-muted-foreground">Problem statement</dt>
                <dd>{problemStatement || "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Severity / priority</dt>
                <dd>
                  {severityLabel(severity)} / {priorityLabel(priority)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Target condition</dt>
                <dd>{targetCondition || "—"}</dd>
              </div>
            </dl>
          ) : null}

          {error ? <p className="text-sm text-destructive">{error}</p> : null}

          <div className="flex justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={prevStep}
              disabled={step === 0 || loading}
            >
              Back
            </Button>
            {step < WIZARD_STEPS.length - 1 ? (
              <Button
                type="button"
                onClick={nextStep}
                disabled={
                  loading ||
                  (step === 0 && (!title.trim() || !unitId || !ownerId))
                }
              >
                Next
              </Button>
            ) : (
              <Button
                type="button"
                onClick={handleCreate}
                disabled={loading || !title.trim() || !unitId || !ownerId}
                data-testid="create-case-submit"
              >
                {loading ? "Creating…" : "Create draft case"}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
