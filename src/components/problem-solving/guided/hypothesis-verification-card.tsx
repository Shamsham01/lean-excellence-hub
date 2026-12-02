"use client";

import { useMemo, useRef, useState } from "react";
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
  hypothesisStatusBadgeVariant,
  hypothesisStatusLabel,
  hypothesisTestConclusionLabel,
} from "@/lib/problem-solving/hypothesis";
import {
  DIFFERENT_CAUSE_REVIEWER_MESSAGE,
  evaluateVerifyEligibility,
  HYPOTHESIS_VERIFICATION_METHODS,
  hypothesisTestMethodLabel,
  isPendingHypothesisTest,
  requiresDifferentCauseReviewer,
} from "@/lib/problem-solving/hypothesis-verification-rules";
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
};

type Disposition =
  { kind: "cancel" | "void"; testId: string } | { kind: "discard" };

const DISPOSITION_LABEL = {
  cancel: "Cancel test",
  void: "Void result",
  discard: "Discard",
};

type TestFormState = {
  question: string;
  expected: string;
  method: string;
  actual: string;
  conclusion: string;
};

const defaultTestForm = (): TestFormState => ({
  question: "",
  expected: "",
  method: "",
  actual: "",
  conclusion: "supports",
});

export function HypothesisVerificationCard({
  caseId,
  severity,
  currentMembershipId,
  hypothesis,
  tests,
  canEditCaseDefinition,
  canVerifyCause,
  membershipNameById,
}: HypothesisVerificationCardProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [disposition, setDisposition] = useState<Disposition | null>(null);
  const [dispositionReason, setDispositionReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [verifyRationale, setVerifyRationale] = useState("");
  const [rejectRationale, setRejectRationale] = useState("");
  const [showVerifyForm, setShowVerifyForm] = useState(false);
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [createForm, setCreateForm] = useState<TestFormState>(defaultTestForm);
  const [completeForm, setCompleteForm] = useState<
    Pick<TestFormState, "actual" | "conclusion">
  >({ actual: "", conclusion: "supports" });
  const [savedSupportTestId, setSavedSupportTestId] = useState<string | null>(
    null,
  );
  const createTestMutationKeyRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);

  const pendingTest = tests.find(isPendingHypothesisTest);
  const completionTestId = savedSupportTestId ?? pendingTest?.id;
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
  const showVerifyControls =
    ["testing", "supported"].includes(hypothesis.status) &&
    (canVerifyCause || verifyEligibility.allowed || differentReviewerRequired);
  const canReject =
    canEditCaseDefinition &&
    ["proposed", "testing", "supported"].includes(hypothesis.status);

  function patchCreateForm(patch: Partial<TestFormState>) {
    setCreateForm((current) => ({ ...current, ...patch }));
  }

  async function handleStartTesting() {
    setActionError(null);
    setLoading(true);
    const result = await updateHypothesisStatus(
      hypothesis.id,
      caseId,
      "testing",
      "Investigation started",
    );
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    router.refresh();
  }

  async function handleCreateTest() {
    if (!createForm.question.trim() || !createForm.method.trim()) {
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
      ...(trimmedExpected ? { expectedResult: trimmedExpected } : {}),
      method: createForm.method.trim(),
      mutationKey: createTestMutationKeyRef.current.key,
    });
    setLoading(false);
    if (result.error) {
      setActionError(result.error);
      return;
    }
    createTestMutationKeyRef.current = null;
    setCreateForm(defaultTestForm());
    router.refresh();
  }

  async function handleCompleteTest(testId: string) {
    if (!completeForm.actual.trim()) return;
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
    setCompleteForm({ actual: "", conclusion: "supports" });
    setLoading(false);
    router.refresh();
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
    router.refresh();
  }

  async function handleVerify() {
    if (!verifyEligibility.allowed || !verifyRationale.trim()) return;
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
    setShowVerifyForm(false);
    setVerifyRationale("");
    router.refresh();
  }

  async function handleReject() {
    if (!rejectRationale.trim()) return;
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
    setShowRejectForm(false);
    setRejectRationale("");
    router.refresh();
  }

  return (
    <div
      className="rounded-lg border p-3"
      data-testid={`hypothesis-item-${hypothesis.id}`}
    >
      {actionError ? (
        <p className="mb-2 text-sm text-destructive" role="alert">
          {actionError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 font-medium">{hypothesis.statement}</p>
        <Badge variant={hypothesisStatusBadgeVariant(hypothesis.status)}>
          {hypothesisStatusLabel(hypothesis.status)}
        </Badge>
        {hypothesis.category ? (
          <Badge variant="outline">
            {hypothesisCategoryLabel(hypothesis.category)}
          </Badge>
        ) : null}
        {canRunTestWorkflow && tests.length === 0 ? (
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
              <DropdownMenuItem
                onSelect={() => openDisposition({ kind: "discard" })}
              >
                Discard
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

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
              <li key={test.id} data-testid={`hypothesis-test-${test.id}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={dispositionAt ? "line-through" : undefined}>
                    {test.test_question}
                    {" · "}
                    {hypothesisTestMethodLabel(test.method)}
                    {!dispositionAt
                      ? ` — ${test.completed_date ? hypothesisTestConclusionLabel(test.conclusion) : "Pending"}`
                      : null}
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

      {disposition ? (
        <form
          className="mt-3 flex flex-col gap-2 rounded-md border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void handleDisposition();
          }}
        >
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
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={loading || !dispositionReason.trim()}
            >
              {DISPOSITION_LABEL[disposition.kind]}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => setDisposition(null)}
            >
              Back
            </Button>
          </div>
        </form>
      ) : null}

      {canEditCaseDefinition && hypothesis.status === "proposed" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          disabled={loading}
          onClick={handleStartTesting}
          data-testid={`start-testing-${hypothesis.id}`}
        >
          Start testing
        </Button>
      ) : null}

      {canRunTestWorkflow || savedSupportTestId ? (
        <div className="mt-3 flex flex-col gap-2 rounded-md border border-dashed border-border p-3">
          <p className="text-xs font-medium text-muted-foreground">
            Hypothesis test
          </p>
          {!completionTestId ? (
            <>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                Test question
                <Input
                  value={createForm.question}
                  onChange={(event) =>
                    patchCreateForm({ question: event.target.value })
                  }
                  data-testid={`hypothesis-test-question-${hypothesis.id}`}
                  aria-label="Test question"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                Expected result{" "}
                <span className="font-normal text-muted-foreground/80">
                  (recommended for falsifiable tests)
                </span>
                <Input
                  value={createForm.expected}
                  onChange={(event) =>
                    patchCreateForm({ expected: event.target.value })
                  }
                  data-testid={`hypothesis-test-expected-${hypothesis.id}`}
                  aria-label="Expected result"
                  placeholder="What should happen if the cause is real?"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                Verification method
                <select
                  className="border-input min-h-11 rounded-md border bg-background px-3 py-2 text-sm font-normal text-foreground"
                  value={createForm.method}
                  onChange={(event) =>
                    patchCreateForm({ method: event.target.value })
                  }
                  data-testid={`hypothesis-test-method-${hypothesis.id}`}
                  required
                  aria-label="Verification method"
                >
                  <option value="">Select method…</option>
                  {HYPOTHESIS_VERIFICATION_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                size="sm"
                disabled={
                  loading ||
                  !createForm.question.trim() ||
                  !createForm.method.trim()
                }
                onClick={handleCreateTest}
                data-testid={`create-hypothesis-test-${hypothesis.id}`}
              >
                Create test
              </Button>
            </>
          ) : (
            <>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                Actual result
                <Input
                  value={completeForm.actual}
                  onChange={(event) =>
                    setCompleteForm((current) => ({
                      ...current,
                      actual: event.target.value,
                    }))
                  }
                  data-testid={`hypothesis-test-actual-${hypothesis.id}`}
                  aria-label="Actual result"
                  readOnly={Boolean(savedSupportTestId)}
                />
              </label>
              <select
                className="border-input min-h-11 rounded-md border bg-background px-3 py-2"
                value={completeForm.conclusion}
                onChange={(event) =>
                  setCompleteForm((current) => ({
                    ...current,
                    conclusion: event.target.value,
                  }))
                }
                data-testid={`hypothesis-test-conclusion-${hypothesis.id}`}
                aria-label="Test conclusion"
                disabled={Boolean(savedSupportTestId)}
              >
                <option value="supports">Supports</option>
                <option value="refutes">Refutes</option>
                <option value="inconclusive">Inconclusive</option>
              </select>
              <Button
                type="button"
                size="sm"
                disabled={loading}
                onClick={() => handleCompleteTest(completionTestId)}
                data-testid={`complete-hypothesis-test-${hypothesis.id}`}
              >
                {savedSupportTestId ? "Retry status update" : "Complete test"}
              </Button>
            </>
          )}
        </div>
      ) : null}

      {showVerifyControls ? (
        <div className="mt-2 flex flex-col gap-2">
          {!canVerifyCause || differentReviewerRequired ? (
            <div
              className="rounded-md border border-border p-3 text-sm"
              data-testid={`verify-cause-blocked-${hypothesis.id}`}
            >
              <p className="flex items-center gap-2 font-medium">
                <LockKeyhole className="size-4" aria-hidden="true" />
                Verification requirements
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                {!canVerifyCause ? (
                  <li>Ask someone with permission to verify this cause.</li>
                ) : null}
                {differentReviewerRequired ? (
                  <li>{DIFFERENT_CAUSE_REVIEWER_MESSAGE}</li>
                ) : null}
              </ul>
            </div>
          ) : !verifyEligibility.allowed ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid={`verify-cause-blocked-${hypothesis.id}`}
            >
              {verifyEligibility.reason}
            </p>
          ) : showVerifyForm ? (
            <>
              <label className="flex flex-col gap-1 text-sm font-medium">
                Verification rationale
                <Textarea
                  rows={2}
                  value={verifyRationale}
                  onChange={(event) => setVerifyRationale(event.target.value)}
                  placeholder="Why this cause is verified for the team"
                  data-testid="verify-cause-rationale"
                  aria-label="Verification rationale"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={loading || !verifyRationale.trim()}
                  onClick={handleVerify}
                  data-testid="confirm-verify-cause"
                >
                  Confirm verified cause
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowVerifyForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={loading}
              onClick={() => setShowVerifyForm(true)}
              data-testid={`verify-cause-${hypothesis.id}`}
            >
              Verify cause
            </Button>
          )}
        </div>
      ) : null}

      {canReject ? (
        <div className="mt-2 flex flex-col gap-2">
          {showRejectForm ? (
            <>
              <label className="flex flex-col gap-1 text-sm font-medium">
                What disproved it?
                <Textarea
                  rows={2}
                  value={rejectRationale}
                  onChange={(event) => setRejectRationale(event.target.value)}
                  placeholder="Describe what ruled out this cause"
                  data-testid={`reject-hypothesis-rationale-${hypothesis.id}`}
                  aria-label="What disproved it?"
                  required
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading || !rejectRationale.trim()}
                  onClick={handleReject}
                  data-testid={`confirm-reject-hypothesis-${hypothesis.id}`}
                >
                  Confirm reject
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowRejectForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setShowRejectForm(true)}
              data-testid={`reject-hypothesis-${hypothesis.id}`}
            >
              Reject
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
