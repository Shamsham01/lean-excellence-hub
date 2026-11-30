"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import {
  addWhyStep,
  deleteAnalysis,
  markWhyAsRootCauseCandidate,
  removeWhyStep,
  startWhyChain,
  updateWhyStep,
} from "@/app/(platform)/platform/problem-solving/actions";
import {
  PS_TOUCH_ACTION_CLASS,
  PS_TOUCH_ACTION_GAP_CLASS,
} from "@/components/problem-solving/guided/touch-target";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  fiveWhyAnalyses,
  orderedWhyChainNodes,
  WHY_STEP_LABEL_MAX_LENGTH,
} from "@/lib/problem-solving/five-why-chain";
import {
  hypothesisCategoryLabel,
  normalizeFishboneCategory,
} from "@/lib/problem-solving/hypothesis";
import { fishboneNodeIdFromMetadata } from "@/lib/problem-solving/why-chain-from-cause";
import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
} from "@/lib/problem-solving/types";

type FiveWhyGuidedChainProps = {
  caseId: string;
  analyses: ProblemSolvingAnalysis[];
  analysisNodes: ProblemSolvingAnalysisNode[];
  canEdit: boolean;
  focusToken?: number;
  prefillWhy?: string;
  onJumpToFishboneCause?: (nodeId: string) => void;
};

export function FiveWhyGuidedChain({
  caseId,
  analyses,
  analysisNodes,
  canEdit,
  focusToken = 0,
  prefillWhy = "",
  onJumpToFishboneCause,
}: FiveWhyGuidedChainProps) {
  const router = useRouter();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerCardRef = useRef<HTMLDivElement>(null);
  const addMutationKeyRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [startingChain, setStartingChain] = useState(false);
  const [newChainTitle, setNewChainTitle] = useState("");
  const [newChainFirstWhy, setNewChainFirstWhy] = useState("");
  const [addLabelByAnalysis, setAddLabelByAnalysis] = useState<
    Record<string, string>
  >({});
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [removeConfirmNodeId, setRemoveConfirmNodeId] = useState<string | null>(
    null,
  );
  const [removeConfirmAnalysisId, setRemoveConfirmAnalysisId] = useState<
    string | null
  >(null);
  const [appliedFocusToken, setAppliedFocusToken] = useState(0);
  if (focusToken > appliedFocusToken) {
    setAppliedFocusToken(focusToken);
    setStartingChain(true);
    if (prefillWhy.trim()) {
      setNewChainFirstWhy(prefillWhy.trim());
    }
  }

  const chains = fiveWhyAnalyses(analyses);

  function linkedFishboneCause(analysisId: string) {
    const firstNode = orderedWhyChainNodes(analysisId, analysisNodes)[0];
    const fishboneNodeId = fishboneNodeIdFromMetadata(
      firstNode?.display_metadata,
    );
    if (!fishboneNodeId) return null;
    const cause = analysisNodes.find((node) => node.id === fishboneNodeId);
    if (!cause) return null;
    return {
      id: cause.id,
      categoryLabel: hypothesisCategoryLabel(
        normalizeFishboneCategory(cause.category),
      ),
    };
  }

  useEffect(() => {
    if (focusToken <= 0) return;
    composerCardRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    const timer = window.setTimeout(() => composerRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [focusToken]);

  function clearAlerts() {
    setError(null);
    setMessage(null);
  }

  async function handleStartChain() {
    if (!canEdit || loading) return;
    const firstWhy = newChainFirstWhy.trim();
    if (!firstWhy) {
      setError("A Why step is required.");
      setMessage(null);
      return;
    }
    if (firstWhy.length > WHY_STEP_LABEL_MAX_LENGTH) {
      setError(
        `Keep the Why step within ${WHY_STEP_LABEL_MAX_LENGTH} characters.`,
      );
      return;
    }
    clearAlerts();
    setLoading(true);
    const fingerprint = `${caseId}:${newChainTitle.trim()}:${firstWhy}`;
    if (addMutationKeyRef.current?.fingerprint !== fingerprint) {
      addMutationKeyRef.current = {
        fingerprint,
        key: crypto.randomUUID(),
      };
    }
    const result = await startWhyChain({
      caseId,
      title: newChainTitle.trim() || "5 Why chain",
      firstWhy,
      mutationKey: addMutationKeyRef.current.key,
    });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    addMutationKeyRef.current = null;
    setNewChainTitle("");
    setNewChainFirstWhy("");
    setStartingChain(false);
    setMessage("5 Why chain started.");
    router.refresh();
  }

  async function handleAddStep(analysisId: string, parentNodeId?: string) {
    if (!canEdit || loading) return;
    const label = (addLabelByAnalysis[analysisId] ?? "").trim();
    if (!label) {
      setError("A Why step is required.");
      setMessage(null);
      return;
    }
    clearAlerts();
    setLoading(true);
    const fingerprint = `${analysisId}:${parentNodeId ?? ""}:${label}`;
    if (addMutationKeyRef.current?.fingerprint !== fingerprint) {
      addMutationKeyRef.current = {
        fingerprint,
        key: crypto.randomUUID(),
      };
    }
    const result = await addWhyStep({
      caseId,
      analysisId,
      label,
      ...(parentNodeId ? { parentNodeId } : {}),
      mutationKey: addMutationKeyRef.current.key,
    });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    addMutationKeyRef.current = null;
    setAddLabelByAnalysis((current) => ({ ...current, [analysisId]: "" }));
    setMessage("Why step added.");
    router.refresh();
  }

  async function handleSaveEdit(nodeId: string) {
    if (!canEdit || loading) return;
    const label = editingLabel.trim();
    if (!label) {
      setError("A Why step is required.");
      setMessage(null);
      return;
    }
    clearAlerts();
    setLoading(true);
    const result = await updateWhyStep({ caseId, nodeId, label });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setEditingNodeId(null);
    setEditingLabel("");
    setMessage("Why step updated.");
    router.refresh();
  }

  async function handleRemove(nodeId: string) {
    if (!canEdit || loading) return;
    clearAlerts();
    setLoading(true);
    const result = await removeWhyStep({ caseId, nodeId });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setRemoveConfirmNodeId(null);
    setMessage("Why step removed.");
    router.refresh();
  }

  async function handleRemoveChain(analysisId: string) {
    if (!canEdit || loading) return;
    clearAlerts();
    setLoading(true);
    const result = await deleteAnalysis({
      caseId,
      analysisId,
      analysisType: "five_whys",
    });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setRemoveConfirmAnalysisId(null);
    setMessage("5 Why chain removed.");
    router.refresh();
  }

  async function handleMarkRootCause(nodeId: string) {
    if (!canEdit || loading) return;
    clearAlerts();
    setLoading(true);
    const result = await markWhyAsRootCauseCandidate({ caseId, nodeId });
    setLoading(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setMessage(
      "Marked as a root-cause candidate and added as a hypothesis so you can verify it below.",
    );
    router.refresh();
  }

  const startComposer = canEdit ? (
    <div ref={composerCardRef}>
      {startingChain ? (
        <form
          className="flex flex-col gap-3"
          data-testid="pps-five-why-start-form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleStartChain();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pps-five-why-title">Chain title</Label>
            <Input
              id="pps-five-why-title"
              value={newChainTitle}
              maxLength={120}
              placeholder="5 Why chain"
              disabled={loading}
              onChange={(event) => setNewChainTitle(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pps-five-why-first">First Why</Label>
            <Textarea
              id="pps-five-why-first"
              ref={composerRef}
              value={newChainFirstWhy}
              maxLength={WHY_STEP_LABEL_MAX_LENGTH}
              placeholder="Why did this happen?"
              disabled={loading}
              onChange={(event) => setNewChainFirstWhy(event.target.value)}
              required
              data-testid="pps-five-why-first-input"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={loading}
              data-testid="pps-five-why-start-submit"
            >
              Start chain
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={PS_TOUCH_ACTION_CLASS}
              disabled={loading}
              onClick={() => {
                setStartingChain(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={loading}
          onClick={() => {
            setStartingChain(true);
            setError(null);
          }}
          data-testid="pps-five-why-start-another"
        >
          {chains.length === 0
            ? "Start a 5 Why chain"
            : "Start another why chain"}
        </Button>
      )}
    </div>
  ) : null;

  if (chains.length === 0) {
    return (
      <Card data-testid="pps-five-why-empty">
        <CardHeader>
          <CardTitle className="text-base">5 Why chain</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
          <p>
            {canEdit
              ? "Write a Why chain yourself, or ask Lean AI to propose one."
              : "No 5 Why analysis yet."}
          </p>
          {startComposer}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {message ? (
            <p className="text-xs text-muted-foreground" role="status">
              {message}
            </p>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="pps-five-why-chains">
      <div className="grid grid-cols-1 items-start gap-4 @5xl/canvas:grid-cols-2">
        {chains.map((analysis) => {
          const chain = orderedWhyChainNodes(analysis.id, analysisNodes);
          const leaf = chain.at(-1);
          const addValue = addLabelByAnalysis[analysis.id] ?? "";
          const fishboneCause = linkedFishboneCause(analysis.id);
          return (
            <Card
              key={analysis.id}
              id={`pps-five-why-chain-${analysis.id}`}
              tabIndex={-1}
              data-testid="pps-five-why-chain"
              data-analysis-id={analysis.id}
              className="scroll-mt-4 outline-none"
            >
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="text-base">
                      {analysis.title}
                    </CardTitle>
                    {fishboneCause ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="mt-1 h-auto px-0 text-xs text-primary-text"
                        onClick={() =>
                          onJumpToFishboneCause?.(fishboneCause.id)
                        }
                        data-testid="pps-five-why-fishbone-link"
                      >
                        Fishbone · {fishboneCause.categoryLabel}
                      </Button>
                    ) : null}
                  </div>
                  {canEdit ? (
                    removeConfirmAnalysisId === analysis.id ? (
                      <div
                        className={`flex flex-wrap items-center ${PS_TOUCH_ACTION_GAP_CLASS}`}
                      >
                        <span className="text-sm text-muted-foreground">
                          Remove this 5 Why chain?
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className={PS_TOUCH_ACTION_CLASS}
                          disabled={loading}
                          onClick={() => void handleRemoveChain(analysis.id)}
                          data-testid="pps-five-why-remove-chain-confirm"
                        >
                          Confirm remove
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className={PS_TOUCH_ACTION_CLASS}
                          disabled={loading}
                          onClick={() => setRemoveConfirmAnalysisId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className={PS_TOUCH_ACTION_CLASS}
                        disabled={loading}
                        onClick={() => {
                          setRemoveConfirmAnalysisId(analysis.id);
                          setRemoveConfirmNodeId(null);
                          clearAlerts();
                        }}
                        data-testid="pps-five-why-remove-chain"
                      >
                        Remove chain
                      </Button>
                    )
                  ) : null}
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {chain.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    This chain has no Why steps yet.
                  </p>
                ) : null}
                {chain.map((node, index) => {
                  const isLeaf = node.id === leaf?.id;
                  const isEditing = editingNodeId === node.id;
                  return (
                    <div
                      key={node.id}
                      className="relative border-l-2 border-primary/30 pl-4"
                      data-testid="pps-five-why-step"
                    >
                      <p className="text-xs font-medium text-muted-foreground uppercase">
                        Why {index + 1}
                      </p>
                      {isEditing ? (
                        <div className="mt-1 flex flex-col gap-2">
                          <Label
                            className="sr-only"
                            htmlFor={`edit-why-${node.id}`}
                          >
                            Edit Why {index + 1}
                          </Label>
                          <Textarea
                            id={`edit-why-${node.id}`}
                            value={editingLabel}
                            maxLength={WHY_STEP_LABEL_MAX_LENGTH}
                            disabled={loading}
                            onChange={(event) =>
                              setEditingLabel(event.target.value)
                            }
                            data-testid="pps-five-why-edit-input"
                          />
                          <div
                            className={`flex flex-wrap ${PS_TOUCH_ACTION_GAP_CLASS}`}
                          >
                            <Button
                              type="button"
                              size="sm"
                              className={PS_TOUCH_ACTION_CLASS}
                              disabled={loading}
                              onClick={() => void handleSaveEdit(node.id)}
                            >
                              Save
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className={PS_TOUCH_ACTION_CLASS}
                              disabled={loading}
                              onClick={() => {
                                setEditingNodeId(null);
                                setEditingLabel("");
                              }}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-sm font-medium">{node.label}</p>
                          {canEdit ? (
                            <div
                              className={`mt-3 flex flex-wrap items-center ${PS_TOUCH_ACTION_GAP_CLASS}`}
                            >
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className={PS_TOUCH_ACTION_CLASS}
                                disabled={loading}
                                onClick={() => {
                                  setEditingNodeId(node.id);
                                  setEditingLabel(node.label);
                                  setRemoveConfirmNodeId(null);
                                  clearAlerts();
                                }}
                                aria-label={`Edit Why ${index + 1}`}
                                data-testid="pps-five-why-edit"
                              >
                                Edit
                              </Button>
                              {isLeaf ? (
                                removeConfirmNodeId === node.id ? (
                                  <div
                                    className={`flex flex-wrap items-center ${PS_TOUCH_ACTION_GAP_CLASS}`}
                                  >
                                    <span className="text-sm text-muted-foreground">
                                      Remove this Why step?
                                    </span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="destructive"
                                      className={PS_TOUCH_ACTION_CLASS}
                                      disabled={loading}
                                      onClick={() => void handleRemove(node.id)}
                                    >
                                      Confirm remove
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className={PS_TOUCH_ACTION_CLASS}
                                      disabled={loading}
                                      onClick={() =>
                                        setRemoveConfirmNodeId(null)
                                      }
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="destructive"
                                    className={PS_TOUCH_ACTION_CLASS}
                                    disabled={loading}
                                    onClick={() => {
                                      setRemoveConfirmNodeId(node.id);
                                      setEditingNodeId(null);
                                    }}
                                    aria-label={`Remove Why ${index + 1}`}
                                    data-testid="pps-five-why-remove"
                                  >
                                    Remove
                                  </Button>
                                )
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  Remove later Why steps first to delete this
                                  one.
                                </span>
                              )}
                              {isLeaf ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  className={PS_TOUCH_ACTION_CLASS}
                                  disabled={loading}
                                  onClick={() =>
                                    void handleMarkRootCause(node.id)
                                  }
                                  data-testid="pps-five-why-mark-root"
                                >
                                  Mark as root-cause candidate
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  );
                })}
                {canEdit ? (
                  <form
                    className="flex flex-col gap-2 border-t border-dashed pt-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleAddStep(analysis.id, leaf?.id);
                    }}
                  >
                    <Label
                      htmlFor={`pps-five-why-add-${analysis.id}`}
                      className="text-xs font-medium"
                    >
                      Add Why
                    </Label>
                    <Textarea
                      id={`pps-five-why-add-${analysis.id}`}
                      value={addValue}
                      placeholder="Why did that happen?"
                      maxLength={WHY_STEP_LABEL_MAX_LENGTH}
                      disabled={loading}
                      onChange={(event) =>
                        setAddLabelByAnalysis((current) => ({
                          ...current,
                          [analysis.id]: event.target.value,
                        }))
                      }
                      required
                      data-testid="pps-five-why-add-input"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      className="w-full sm:w-auto"
                      disabled={loading}
                      data-testid="pps-five-why-add-submit"
                    >
                      Add Why
                    </Button>
                  </form>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
      {canEdit ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            {startComposer}
          </CardContent>
        </Card>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-xs text-muted-foreground" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
