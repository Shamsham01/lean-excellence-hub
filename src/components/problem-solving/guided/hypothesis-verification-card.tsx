"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Ellipsis, LockKeyhole } from "lucide-react";

import {
  cancelHypothesisTest,
  completeHypothesisTest,
  createHypothesisTest,
  discardHypothesis,
  rejectCauseHypothesis,
  updateHypothesisStatus,
  verifyCauseHypothesis,
  voidHypothesisTest,
} from "@/app/(platform)/platform/problem-solving/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  hypothesisCategoryLabel,
  hypothesisTestConclusionLabel,
} from "@/lib/problem-solving/hypothesis";
import {
  evaluateVerifyEligibility,
  HYPOTHESIS_VERIFICATION_METHODS,
  hypothesisTestMethodLabel,
  isPendingHypothesisTest,
  requiresDifferentCauseReviewer,
  verifyEligibilityChecklist,
} from "@/lib/problem-solving/hypothesis-verification-rules";
import {
  deriveHypothesisEvidenceState,
  type HypothesisEvidenceState,
} from "@/lib/problem-solving/hypothesis-evidence-state";
import { cn } from "@/lib/utils";
import { labelForMembershipId } from "@/lib/identity/membership-display-label";
import type {
  ProblemSolvingHypothesis,
  ProblemSolvingHypothesisTest,
} from "@/lib/problem-solving/types";

type HypothesisVerificationCardProps = {
  caseId: string;
  severity: string | null;
  currentMembershipId: string | null;
  hypothesis: ProblemSolvingHypothesis;
  tests: ProblemSolvingHypothesisTest[];
  canContribute: boolean;
  canManage: boolean;
  canVerifyCause: boolean;
  canEditCaseDefinition: boolean;
  membershipNameById: Record<string, string>;
  linkedCountermeasureCount?: number;
  onAddCountermeasure?: ((hypothesisId: string) => void) | undefined;
  countermeasureBlockedReason?: string | undefined;
};

type Disposition =
  { kind: "cancel" | "void"; testId: string } | { kind: "discard" };

const DISPOSITION_LABEL = {
  cancel: "Cancel test",
  void: "Void result",
  discard: "Discard",
};

type WorkflowForm = "plan" | "record" | "verify" | "reject";

const emptyPlan = { question: "", expected: "", method: "" };
const emptyResult = { actual: "", conclusion: "supports" };

const EVIDENCE_LABEL: Partial<Record<HypothesisEvidenceState["kind"], string>> =
  {
    supported: "Supported",
    conflicts: "Evidence conflicts",
    refuted: "Refuted",
    inconclusive: "Inconclusive",
  };

function HypothesisStepper({ state }: { state: HypothesisEvidenceState }) {
  const evidence = EVIDENCE_LABEL[state.kind];
  const terminalLabels = {
    verified: "Verified cause",
    rejected: "Rejected",
    discarded: "Discarded",
    merged: "Merged",
  };
  const terminal =
    state.kind in terminalLabels
      ? terminalLabels[state.kind as keyof typeof terminalLabels]
      : null;
  const current = terminal
    ? 3
    : evidence
      ? 2
      : state.kind === "test-planned"
        ? 1
        : 0;
  const steps = [
    "Idea",
    "Test planned",
    evidence ? `Evidence in — ${evidence}` : "Evidence in",
    terminal ?? "Verified",
  ];
  return (
    <ol
      aria-label="Hypothesis progress"
      className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4"
    >
      {steps.map((step, index) => (
        <li
          key={index}
          aria-current={index === current ? "step" : undefined}
          className={cn(
            "border-t-2 border-border pt-1.5 text-muted-foreground",
            index < current && "border-primary/50",
            index === current && "border-primary font-semibold text-foreground",
            index === current &&
              state.kind === "conflicts" &&
              "rounded-sm border-[#F59E0B] bg-amber-50 px-1 text-amber-950 dark:bg-amber-950 dark:text-amber-100",
          )}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}

export function HypothesisVerificationCard({
  caseId,
  severity,
  currentMembershipId,
  hypothesis,
  tests,
  canEditCaseDefinition,
  canVerifyCause,
  membershipNameById,
  linkedCountermeasureCount = 0,
  onAddCountermeasure,
  countermeasureBlockedReason,
}: HypothesisVerificationCardProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [disposition, setDisposition] = useState<Disposition | null>(null);
  const [dispositionReason, setDispositionReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [verifyRationale, setVerifyRationale] = useState("");
  const [rejectRationale, setRejectRationale] = useState("");
  const [form, setForm] = useState<WorkflowForm | null>(null);
  const [createForm, setCreateForm] = useState(emptyPlan);
  const [completeForm, setCompleteForm] = useState(emptyResult);
  const [savedSupportTestId, setSavedSupportTestId] = useState<string | null>(
    null,
  );
  const createTestMutationKeyRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);

  const evidence = useMemo(
    () => deriveHypothesisEvidenceState(hypothesis.status, tests),
    [hypothesis.status, tests],
  );
  const pendingTest =
    evidence.kind === "test-planned" ? evidence.pendingTest : null;
  const completionTestId = savedSupportTestId ?? pendingTest?.id;
  const snapshot = JSON.stringify([
    hypothesis.status,
    tests.map((test) => [
      test.id,
      test.completed_date,
      test.cancelled_at,
      test.voided_at,
    ]),
  ]);
  const focusAfterSnapshot = useRef<string | null>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const checklistRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const collapsedRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (form || disposition) {
      formRef.current
        ?.querySelector<HTMLElement>("input, textarea, select")
        ?.focus();
    }
  }, [form, disposition]);

  useLayoutEffect(() => {
    if (
      loading ||
      form ||
      disposition ||
      !focusAfterSnapshot.current ||
      focusAfterSnapshot.current === snapshot
    )
      return;
    focusAfterSnapshot.current = null;
    (
      primaryRef.current ??
      checklistRef.current ??
      collapsedRef.current
    )?.focus();
  }, [snapshot, loading, form, disposition]);
  const canRunTestWorkflow =
    canEditCaseDefinition &&
    ["proposed", "testing", "supported"].includes(hypothesis.status);
  const verifyEligibility = useMemo(
    () =>
      evaluateVerifyEligibility({
        tests,
        evidenceLinkCount: hypothesis.evidence_links?.length ?? 0,
        status: hypothesis.status,
      }),
    [hypothesis.evidence_links, hypothesis.status, tests],
  );

  const differentReviewerRequired = requiresDifferentCauseReviewer({
    tests,
    severity,
    currentMembershipId,
  });
  const missingVerification = verifyEligibilityChecklist(
    verifyEligibility,
    canVerifyCause,
    differentReviewerRequired,
  );
  const canVerify =
    verifyEligibility.allowed &&
    !pendingTest &&
    missingVerification.length === 0;
  const canDiscard = canRunTestWorkflow && tests.length === 0;
  const refutingTest =
    evidence.kind === "conflicts" || evidence.kind === "refuted"
      ? evidence.refutingTest
      : null;
  const rejectInMenu =
    canRunTestWorkflow && !refutingTest && evidence.kind !== "idea";

  function refreshAfterSave() {
    focusAfterSnapshot.current = snapshot;
    setForm(null);
    router.refresh();
  }

  function openForm(next: WorkflowForm) {
    setActionError(null);
    if (next === "reject" && refutingTest) {
      setRejectRationale(
        (current) =>
          current || refutingTest.actual_result || refutingTest.test_question,
      );
    }
    setForm(next);
  }

  async function handleCreateTest() {
    if (
      loading ||
      !createForm.question.trim() ||
      !createForm.method.trim() ||
      !createForm.expected.trim()
    ) {
      return;
    }
    setActionError(null);
    setLoading(true);
    const trimmedExpected = createForm.expected.trim();
    const fingerprint = JSON.stringify([
      caseId,
      hypothesis.id,
      createForm.question.trim(),
      createForm.method.trim(),
      trimmedExpected,
    ]);
    if (createTestMutationKeyRef.current?.fingerprint !== fingerprint) {
      createTestMutationKeyRef.current = {
        fingerprint,
        key: crypto.randomUUID(),
      };
    }
    const result = await createHypothesisTest({
      hypothesisId: hypothesis.id,
      caseId,
      testQuestion: createForm.question.trim(),
      expectedResult: trimmedExpected,
      method: createForm.method.trim(),
      mutationKey: createTestMutationKeyRef.current.key,
    });
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    createTestMutationKeyRef.current = null;
    setCreateForm(emptyPlan);
    refreshAfterSave();
  }

  async function handleCompleteTest(testId: string) {
    if (loading || !completeForm.actual.trim()) return;
    setActionError(null);
    setLoading(true);
    if (savedSupportTestId !== testId) {
      const result = await completeHypothesisTest({
        testId,
        caseId,
        actualResult: completeForm.actual.trim(),
        conclusion: completeForm.conclusion,
      });
      if (result.error) {
        setLoading(false);
        setActionError(result.error);
        return;
      }
    }
    if (
      completeForm.conclusion === "supports" &&
      hypothesis.status !== "supported"
    ) {
      setSavedSupportTestId(testId);
      const statusResult = await updateHypothesisStatus(
        hypothesis.id,
        caseId,
        "supported",
        "Test supports hypothesis",
      );
      if (statusResult.error) {
        setLoading(false);
        setActionError(statusResult.error);
        return;
      }
    }
    setSavedSupportTestId(null);
    setCompleteForm(emptyResult);
    setLoading(false);
    refreshAfterSave();
  }

  function openDisposition(next: Disposition) {
    setActionError(null);
    setDispositionReason("");
    setDisposition(next);
  }

  async function handleDisposition() {
    const reason = dispositionReason.trim();
    if (loading || !disposition || !reason) return;
    setActionError(null);
    setLoading(true);
    const input = { caseId, reason };
    const result =
      disposition.kind === "discard"
        ? await discardHypothesis({ ...input, hypothesisId: hypothesis.id })
        : await (
            disposition.kind === "cancel"
              ? cancelHypothesisTest
              : voidHypothesisTest
          )({ ...input, testId: disposition.testId });
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setDisposition(null);
    setDispositionReason("");
    refreshAfterSave();
  }

  async function handleVerify() {
    if (loading || !canVerify || !verifyRationale.trim()) return;
    setActionError(null);
    setLoading(true);
    const result = await verifyCauseHypothesis(
      hypothesis.id,
      caseId,
      verifyRationale.trim(),
    );
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setVerifyRationale("");
    refreshAfterSave();
  }

  async function handleReject() {
    if (loading || !rejectRationale.trim()) return;
    setActionError(null);
    setLoading(true);
    const result = await rejectCauseHypothesis(
      hypothesis.id,
      caseId,
      rejectRationale.trim(),
    );
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setRejectRationale("");
    refreshAfterSave();
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (disposition) {
      void handleDisposition();
      return;
    }
    switch (form) {
      case "plan":
        void handleCreateTest();
        break;
      case "record":
        if (completionTestId) void handleCompleteTest(completionTestId);
        break;
      case "verify":
        void handleVerify();
        break;
      case "reject":
        void handleReject();
        break;
    }
  }

  const planLabel =
    evidence.kind === "idea" ? "Plan a test" : "Plan another test";
  const primary = canVerify
    ? { label: "Verify cause", form: "verify" as const, testId: "verify-cause" }
    : !canRunTestWorkflow
      ? null
      : evidence.kind === "test-planned"
        ? {
            label: "Record result",
            form: "record" as const,
            testId: "record-hypothesis-result",
          }
        : evidence.kind === "refuted"
          ? {
              label: "Reject",
              form: "reject" as const,
              testId: "reject-hypothesis",
            }
          : evidence.kind !== "supported"
            ? {
                label: planLabel,
                form: "plan" as const,
                testId: "plan-hypothesis-test",
              }
            : null;
  const showChecklist =
    !pendingTest &&
    missingVerification.length > 0 &&
    (evidence.kind === "supported" || verifyEligibility.allowed);
  const showPlanLink =
    canRunTestWorkflow &&
    (evidence.kind === "supported" || evidence.kind === "refuted");
  const showForm = disposition || form;
  const collapsedLabels = {
    rejected: "Rejected",
    discarded: "Discarded",
    merged: "Merged",
  };
  const collapsedLabel =
    evidence.kind in collapsedLabels
      ? collapsedLabels[evidence.kind as keyof typeof collapsedLabels]
      : null;

  const body = (
    <>
      {actionError ? (
        <p className="mb-2 text-sm text-destructive" role="alert">
          {actionError}
        </p>
      ) : null}
      {!collapsedLabel ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 font-medium">{hypothesis.statement}</p>
          {hypothesis.category ? (
            <Badge variant="outline">
              {hypothesisCategoryLabel(hypothesis.category)}
            </Badge>
          ) : null}
          {canDiscard || rejectInMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11"
                  aria-label="Hypothesis actions"
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {rejectInMenu ? (
                  <DropdownMenuItem onSelect={() => openForm("reject")}>
                    Reject
                  </DropdownMenuItem>
                ) : null}
                {canDiscard ? (
                  <DropdownMenuItem
                    onSelect={() => openDisposition({ kind: "discard" })}
                  >
                    Discard
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      ) : null}
      <HypothesisStepper state={evidence} />

      {hypothesis.status === "verified" && hypothesis.verification_rationale ? (
        <div
          className="mt-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-sm"
          data-testid={`hypothesis-verified-rationale-${hypothesis.id}`}
        >
          <p className="text-xs font-medium text-muted-foreground">
            Verification rationale
          </p>
          <p className="mt-1 whitespace-pre-wrap">
            {hypothesis.verification_rationale}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {labelForMembershipId(
              membershipNameById,
              hypothesis.verified_by_membership_id,
            )}
            {hypothesis.verified_at
              ? ` · ${new Date(hypothesis.verified_at).toLocaleString("en-GB")}`
              : null}
          </p>
        </div>
      ) : null}

      {hypothesis.status === "rejected" && hypothesis.rejection_rationale ? (
        <div
          className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
          data-testid={`hypothesis-rejection-rationale-${hypothesis.id}`}
        >
          <p className="text-xs font-medium text-muted-foreground">
            What disproved it?
          </p>
          <p className="mt-1 whitespace-pre-wrap">
            {hypothesis.rejection_rationale}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            {labelForMembershipId(
              membershipNameById,
              hypothesis.rejected_by_membership_id,
            )}
            {hypothesis.rejected_at
              ? ` · ${new Date(hypothesis.rejected_at).toLocaleString("en-GB")}`
              : null}
          </p>
        </div>
      ) : null}

      {tests.length > 0 ? (
        <ul
          className="mt-2 space-y-1 text-sm text-muted-foreground"
          data-testid={`hypothesis-tests-${hypothesis.id}`}
        >
          {tests.map((test) => {
            const dispositionAt = test.cancelled_at ?? test.voided_at;
            const canCancel =
              canRunTestWorkflow && isPendingHypothesisTest(test);
            const canVoid =
              canRunTestWorkflow &&
              Boolean(test.completed_date) &&
              !dispositionAt;
            return (
              <li
                key={test.id}
                id={`hypothesis-test-${test.id}`}
                data-testid={`hypothesis-test-${test.id}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className={dispositionAt ? "line-through" : undefined}>
                    {test.test_question}
                    {" · "}
                    {hypothesisTestMethodLabel(test.method)}
                    {test.completed_date
                      ? ` — ${hypothesisTestConclusionLabel(test.conclusion)}`
                      : dispositionAt
                        ? null
                        : " — Pending"}
                    {test.actual_result ? ` · ${test.actual_result}` : null}
                  </span>
                  {dispositionAt ? (
                    <Badge variant="secondary">
                      {test.cancelled_at ? "Cancelled" : "Voided"}
                    </Badge>
                  ) : null}
                  {canCancel || canVoid ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-11"
                          aria-label={`Actions for test ${test.test_question}`}
                        >
                          <Ellipsis aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() =>
                            openDisposition({
                              kind: canCancel ? "cancel" : "void",
                              testId: test.id,
                            })
                          }
                        >
                          {canCancel ? "Cancel test" : "Void result"}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
                {dispositionAt ? (
                  <p className="mt-1 text-xs whitespace-pre-wrap">
                    {labelForMembershipId(
                      membershipNameById,
                      test.cancelled_by_membership_id ??
                        test.voided_by_membership_id,
                    )}
                    {" · "}
                    <time dateTime={dispositionAt}>
                      {new Date(dispositionAt).toLocaleString("en-GB")}
                    </time>
                    {" — "}
                    {test.cancelled_reason ?? test.voided_reason}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {showForm ? (
        <form
          ref={formRef}
          className="mt-3 flex flex-col gap-2 rounded-md border p-3"
          onSubmit={handleSubmit}
        >
          {disposition ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              {DISPOSITION_LABEL[disposition.kind]} reason
              <Textarea
                value={dispositionReason}
                onChange={(event) => setDispositionReason(event.target.value)}
                maxLength={2000}
                required
                rows={2}
              />
            </label>
          ) : form === "plan" ? (
            <>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Test question
                <Input
                  required
                  value={createForm.question}
                  onChange={(event) =>
                    setCreateForm({
                      ...createForm,
                      question: event.target.value,
                    })
                  }
                  data-testid={`hypothesis-test-question-${hypothesis.id}`}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Expected result
                <Input
                  required
                  value={createForm.expected}
                  onChange={(event) =>
                    setCreateForm({
                      ...createForm,
                      expected: event.target.value,
                    })
                  }
                  data-testid={`hypothesis-test-expected-${hypothesis.id}`}
                  placeholder="What should happen if the cause is real?"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Verification method
                <select
                  required
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2 text-sm"
                  value={createForm.method}
                  onChange={(event) =>
                    setCreateForm({ ...createForm, method: event.target.value })
                  }
                  data-testid={`hypothesis-test-method-${hypothesis.id}`}
                >
                  <option value="">Select method…</option>
                  {HYPOTHESIS_VERIFICATION_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : form === "record" ? (
            <>
              {pendingTest ? (
                <p className="text-sm font-medium">
                  {pendingTest.test_question}
                </p>
              ) : null}
              <label className="flex flex-col gap-1 text-sm font-medium">
                Actual result
                <Input
                  required
                  value={completeForm.actual}
                  onChange={(event) =>
                    setCompleteForm({
                      ...completeForm,
                      actual: event.target.value,
                    })
                  }
                  data-testid={`hypothesis-test-actual-${hypothesis.id}`}
                  readOnly={Boolean(savedSupportTestId)}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Test conclusion
                <select
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2 text-sm"
                  value={completeForm.conclusion}
                  onChange={(event) =>
                    setCompleteForm({
                      ...completeForm,
                      conclusion: event.target.value,
                    })
                  }
                  data-testid={`hypothesis-test-conclusion-${hypothesis.id}`}
                  disabled={Boolean(savedSupportTestId)}
                >
                  <option value="supports">Supports</option>
                  <option value="refutes">Refutes</option>
                  <option value="inconclusive">Inconclusive</option>
                </select>
              </label>
            </>
          ) : form === "verify" ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              Verification rationale
              <Textarea
                rows={2}
                required
                value={verifyRationale}
                onChange={(event) => setVerifyRationale(event.target.value)}
                data-testid="verify-cause-rationale"
              />
            </label>
          ) : (
            <label className="flex flex-col gap-1 text-sm font-medium">
              What disproved it?
              <Textarea
                rows={2}
                required
                value={rejectRationale}
                onChange={(event) => setRejectRationale(event.target.value)}
                data-testid={`reject-hypothesis-rationale-${hypothesis.id}`}
              />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {disposition ? (
              <Button
                type="submit"
                size="sm"
                disabled={loading || !dispositionReason.trim()}
              >
                {DISPOSITION_LABEL[disposition.kind]}
              </Button>
            ) : form === "plan" ? (
              <Button
                type="submit"
                size="sm"
                disabled={
                  loading ||
                  !createForm.question.trim() ||
                  !createForm.expected.trim() ||
                  !createForm.method.trim()
                }
                data-testid={`create-hypothesis-test-${hypothesis.id}`}
              >
                Save test
              </Button>
            ) : form === "record" ? (
              <Button
                type="submit"
                size="sm"
                disabled={
                  loading || !completionTestId || !completeForm.actual.trim()
                }
                data-testid={`complete-hypothesis-test-${hypothesis.id}`}
              >
                {savedSupportTestId ? "Retry status update" : "Save result"}
              </Button>
            ) : form === "verify" ? (
              <Button
                type="submit"
                size="sm"
                disabled={loading || !canVerify || !verifyRationale.trim()}
                data-testid="confirm-verify-cause"
              >
                Confirm verified cause
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                disabled={loading || !rejectRationale.trim()}
                data-testid={`confirm-reject-hypothesis-${hypothesis.id}`}
              >
                Confirm reject
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => {
                if (disposition) setDisposition(null);
                else setForm(null);
              }}
            >
              Back
            </Button>
          </div>
        </form>
      ) : (
        <>
          {showChecklist ? (
            <div
              ref={checklistRef}
              tabIndex={-1}
              className="mt-3 rounded-md border border-border p-3 text-sm"
              data-testid={`verify-cause-blocked-${hypothesis.id}`}
            >
              <p className="flex items-center gap-2 font-medium">
                <LockKeyhole className="size-4" aria-hidden="true" />{" "}
                Verification requirements
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                {missingVerification.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {primary ||
          showPlanLink ||
          (evidence.kind === "conflicts" && canRunTestWorkflow) ||
          evidence.kind === "verified" ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {primary ? (
                <Button
                  ref={primaryRef}
                  type="button"
                  size="sm"
                  data-testid={`${primary.testId}-${hypothesis.id}`}
                  onClick={() => openForm(primary.form)}
                >
                  {primary.label}
                </Button>
              ) : null}
              {showPlanLink ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-primary underline-offset-4 hover:underline"
                  data-testid={`plan-hypothesis-test-${hypothesis.id}`}
                  onClick={() => openForm("plan")}
                >
                  Plan another test
                </Button>
              ) : null}
              {evidence.kind === "conflicts" && canRunTestWorkflow ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-primary underline-offset-4 hover:underline"
                  onClick={() => openForm("reject")}
                >
                  Reject
                </Button>
              ) : null}
              {evidence.kind === "verified" ? (
                <>
                  <Button
                    ref={primaryRef}
                    type="button"
                    size="sm"
                    disabled={
                      Boolean(countermeasureBlockedReason) ||
                      !onAddCountermeasure
                    }
                    onClick={() => onAddCountermeasure?.(hypothesis.id)}
                  >
                    Add countermeasure
                  </Button>
                  <p className="text-sm text-muted-foreground">
                    {linkedCountermeasureCount}{" "}
                    {linkedCountermeasureCount === 1
                      ? "countermeasure"
                      : "countermeasures"}{" "}
                    linked
                  </p>
                  {countermeasureBlockedReason ? (
                    <p className="basis-full text-sm text-muted-foreground">
                      {countermeasureBlockedReason}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </>
  );

  const testId = `hypothesis-item-${hypothesis.id}`;
  if (collapsedLabel) {
    return (
      <details
        className="rounded-lg border p-3 text-muted-foreground"
        id={`hypothesis-${hypothesis.id}`}
        data-testid={testId}
      >
        <summary ref={collapsedRef} className="cursor-pointer">
          <span className="font-medium">{hypothesis.statement}</span>
          <Badge className="ml-2" variant="secondary">
            {collapsedLabel}
          </Badge>
        </summary>
        {body}
      </details>
    );
  }
  return (
    <div
      id={`hypothesis-${hypothesis.id}`}
      className="rounded-lg border p-3"
      data-testid={testId}
    >
      {body}
    </div>
  );
}
