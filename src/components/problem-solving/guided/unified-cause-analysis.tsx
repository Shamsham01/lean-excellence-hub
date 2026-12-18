"use client";

import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, Link2, MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";

import {
  addFishboneCause,
  createManualCauseHypothesis,
  deleteAnalysis,
  promoteFishboneCauseToHypothesis,
  removeFishboneCause,
  startWhyChainFromFishboneCause,
  updateFishboneCause,
} from "@/app/(platform)/platform/problem-solving/actions";
import { FiveWhyGuidedChain } from "@/components/problem-solving/guided/five-why-guided-chain";
import { HypothesisVerificationCard } from "@/components/problem-solving/guided/hypothesis-verification-card";
import {
  PS_MENU_ITEM_CLASS,
  PS_TOUCH_ACTION_CLASS,
  PS_TOUCH_ACTION_GAP_CLASS,
} from "@/components/problem-solving/guided/touch-target";
import {
  buildFishboneCauseOptions,
  categoryForLinkedCause,
  fishboneCauseOptionsForCategory,
  reconcileLinkedCause,
} from "@/lib/problem-solving/hypothesis-cause-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  FISHBONE_CAUSE_LABEL_MAX_LENGTH,
  PROMOTED_FISHBONE_CAUSE_LOCKED_MESSAGE,
} from "@/lib/problem-solving/fishbone-cause-mutation-rules";
import {
  isFishboneCategoryOpen,
  readFishboneOpenOverrides,
  writeFishboneOpenOverrides,
} from "@/lib/problem-solving/fishbone-open-state";
import {
  HYPOTHESIS_CATEGORIES,
  hypothesisCategoryLabel,
  normalizeFishboneCategory,
} from "@/lib/problem-solving/hypothesis";
import { scrollAndHighlight } from "@/lib/problem-solving/pps-scroll-highlight";
import { existingWhyChainIdForFishboneCause } from "@/lib/problem-solving/why-chain-from-cause";
import type {
  ProblemSolvingAnalysis,
  ProblemSolvingAnalysisNode,
  ProblemSolvingCaseDetail,
  ProblemSolvingHypothesisTest,
} from "@/lib/problem-solving/types";
import { countLinkedCountermeasures } from "@/lib/problem-solving/hypothesis";
import { cn } from "@/lib/utils";

type AnalysisNodeView = ProblemSolvingAnalysisNode & {
  category?: string | null;
};

type UnifiedCauseAnalysisProps = {
  caseId: string;
  detail: ProblemSolvingCaseDetail;
  currentMembershipId?: string | null;
  analyses: ProblemSolvingAnalysis[];
  analysisNodes: ProblemSolvingAnalysisNode[];
  hypothesisTests: ProblemSolvingHypothesisTest[];
  canContribute: boolean;
  canManage: boolean;
  canVerifyCause: boolean;
  canEditCaseDefinition: boolean;
  membershipNameById: Record<string, string>;
  onAddCountermeasure?: ((hypothesisId: string) => void) | undefined;
  countermeasureBlockedReason?: string | undefined;
  writeYourselfFocusToken?: number;
  writeYourselfPrefill?: string;
};

function useStageCanvasWidth(): number | null {
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const canvas = document.querySelector<HTMLElement>(
      '[data-testid="pps-stage-canvas"]',
    );
    if (!canvas) {
      return;
    }
    const measure = () => {
      setWidth(canvas.getBoundingClientRect().width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return width;
}

export function UnifiedCauseAnalysis({
  caseId,
  detail,
  currentMembershipId = null,
  analyses,
  analysisNodes,
  hypothesisTests,
  canContribute,
  canManage,
  canVerifyCause,
  canEditCaseDefinition,
  membershipNameById,
  onAddCountermeasure,
  countermeasureBlockedReason,
  writeYourselfFocusToken = 0,
  writeYourselfPrefill = "",
}: UnifiedCauseAnalysisProps) {
  const router = useRouter();
  const canvasWidth = useStageCanvasWidth();
  const [loading, setLoading] = useState(false);
  const [fishboneMessage, setFishboneMessage] = useState<string | null>(null);
  const [fishboneError, setFishboneError] = useState<string | null>(null);
  const [hypothesisMessage, setHypothesisMessage] = useState<string | null>(
    null,
  );
  const [hypothesisError, setHypothesisError] = useState<string | null>(null);
  const [removeConfirmFishbone, setRemoveConfirmFishbone] = useState(false);

  const [newCauseByCategory, setNewCauseByCategory] = useState<
    Record<string, string>
  >({});
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [removeConfirmNodeId, setRemoveConfirmNodeId] = useState<string | null>(
    null,
  );
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>(
    {},
  );
  const pendingWhyHighlightIdRef = useRef<string | null>(null);
  const pendingCauseHighlightIdRef = useRef<string | null>(null);

  const [manualStatement, setManualStatement] = useState("");
  const [manualCategory, setManualCategory] = useState<string>("");
  const [manualFishboneNodeId, setManualFishboneNodeId] = useState("");
  const fishboneAddMutationKeyRef = useRef<{
    fingerprint: string;
    key: string;
  } | null>(null);

  const fishboneAnalysis = useMemo(() => {
    const fishbones = analyses.filter(
      (item) => item.analysis_type === "fishbone",
    );
    if (fishbones.length === 0) return null;
    return fishbones.reduce((oldest, candidate) =>
      candidate.created_at < oldest.created_at ? candidate : oldest,
    );
  }, [analyses]);

  const fishboneNodes = useMemo(() => {
    if (!fishboneAnalysis) return [] as AnalysisNodeView[];
    return (analysisNodes as AnalysisNodeView[]).filter(
      (node) => node.analysis_id === fishboneAnalysis.id,
    );
  }, [analysisNodes, fishboneAnalysis]);

  const nodesByCategory = useMemo(() => {
    const map = new Map<string, AnalysisNodeView[]>();
    for (const category of HYPOTHESIS_CATEGORIES) {
      map.set(category, []);
    }
    for (const node of fishboneNodes) {
      const key = normalizeFishboneCategory(node.category);
      const list = map.get(key) ?? [];
      list.push(node);
      map.set(key, list);
    }
    return map;
  }, [fishboneNodes]);

  const causeCountByCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const category of HYPOTHESIS_CATEGORIES) {
      map.set(category, (nodesByCategory.get(category) ?? []).length);
    }
    return map;
  }, [nodesByCategory]);

  useEffect(() => {
    const stored = readFishboneOpenOverrides(caseId);
    startTransition(() => setOpenOverrides(stored));
  }, [caseId]);

  const hypotheses = detail.hypotheses ?? [];
  const caseOpen = ["draft", "active"].includes(detail.status);
  const canEditFishbone = canEditCaseDefinition && caseOpen;
  const canAddManualHypothesis = canEditCaseDefinition && caseOpen;

  const fishboneCauseOptions = useMemo(
    () => buildFishboneCauseOptions(fishboneNodes),
    [fishboneNodes],
  );
  const fishboneLinkOptions = useMemo(
    () => fishboneCauseOptionsForCategory(fishboneCauseOptions, manualCategory),
    [fishboneCauseOptions, manualCategory],
  );
  const selectedLinkedCause = fishboneCauseOptions.find(
    (option) => option.id === manualFishboneNodeId,
  );

  const anyCategoryOpen = HYPOTHESIS_CATEGORIES.some((category) =>
    isFishboneCategoryOpen({
      category,
      canvasWidth,
      causeCountByCategory,
      overrides: openOverrides,
    }),
  );

  function persistOpenOverrides(next: Record<string, boolean>) {
    setOpenOverrides(next);
    writeFishboneOpenOverrides(caseId, next);
  }

  function toggleCategory(category: string) {
    const currentlyOpen = isFishboneCategoryOpen({
      category,
      canvasWidth,
      causeCountByCategory,
      overrides: openOverrides,
    });
    persistOpenOverrides({ ...openOverrides, [category]: !currentlyOpen });
  }

  function handleExpandOrCollapseAll() {
    const nextOpen = !anyCategoryOpen;
    persistOpenOverrides(
      Object.fromEntries(
        HYPOTHESIS_CATEGORIES.map((category) => [category, nextOpen]),
      ),
    );
  }

  function keepCategoryOpen(category: string) {
    persistOpenOverrides({ ...openOverrides, [category]: true });
  }

  function categoryIsOpen(category: string) {
    return isFishboneCategoryOpen({
      category,
      canvasWidth,
      causeCountByCategory,
      overrides: openOverrides,
    });
  }

  function scrollToWhyChain(analysisId: string) {
    const element = document.getElementById(`pps-five-why-chain-${analysisId}`);
    if (element) {
      scrollAndHighlight(element);
      return;
    }
    pendingWhyHighlightIdRef.current = analysisId;
  }

  function jumpToFishboneCause(nodeId: string) {
    const node = fishboneNodes.find((item) => item.id === nodeId);
    if (node) {
      const category = normalizeFishboneCategory(node.category);
      if (!categoryIsOpen(category)) {
        setOpenOverrides((current) => ({ ...current, [category]: true }));
        pendingCauseHighlightIdRef.current = nodeId;
        return;
      }
    }
    const element = document.getElementById(`pps-fishbone-cause-${nodeId}`);
    if (element) {
      scrollAndHighlight(element);
      return;
    }
    pendingCauseHighlightIdRef.current = nodeId;
  }

  useEffect(() => {
    const analysisId = pendingWhyHighlightIdRef.current;
    if (!analysisId) return;
    const element = document.getElementById(`pps-five-why-chain-${analysisId}`);
    if (!element) return;
    scrollAndHighlight(element);
    pendingWhyHighlightIdRef.current = null;
  }, [analyses]);

  useEffect(() => {
    const nodeId = pendingCauseHighlightIdRef.current;
    if (!nodeId) return;
    const element = document.getElementById(`pps-fishbone-cause-${nodeId}`);
    if (!element) return;
    scrollAndHighlight(element);
    pendingCauseHighlightIdRef.current = null;
  }, [openOverrides, nodesByCategory]);

  async function submitNewCause(category: string) {
    if (!canEditFishbone) return;
    const label = (newCauseByCategory[category] ?? "").trim();
    if (!label) {
      setFishboneError("Cause description is required.");
      setFishboneMessage(null);
      return;
    }
    if (loading) return;
    setLoading(true);
    setFishboneError(null);
    setFishboneMessage(null);
    const fingerprint = JSON.stringify([caseId, category, label]);
    if (fishboneAddMutationKeyRef.current?.fingerprint !== fingerprint) {
      fishboneAddMutationKeyRef.current = {
        fingerprint,
        key: crypto.randomUUID(),
      };
    }
    const result = await addFishboneCause({
      caseId,
      category,
      label,
      mutationKey: fishboneAddMutationKeyRef.current.key,
    });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    fishboneAddMutationKeyRef.current = null;
    setNewCauseByCategory((current) => ({ ...current, [category]: "" }));
    keepCategoryOpen(category);
    setFishboneMessage("Cause added to fishbone.");
    router.refresh();
  }

  async function saveNodeEdit(nodeId: string) {
    const label = editingLabel.trim();
    if (!label) {
      setFishboneError("Cause description is required.");
      return;
    }
    setLoading(true);
    setFishboneError(null);
    setFishboneMessage(null);
    const result = await updateFishboneCause({ caseId, nodeId, label });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    setEditingNodeId(null);
    setEditingLabel("");
    setFishboneMessage("Cause updated.");
    router.refresh();
  }

  async function handleRemoveCause(nodeId: string) {
    setLoading(true);
    setFishboneError(null);
    setFishboneMessage(null);
    const result = await removeFishboneCause({ caseId, nodeId });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    setRemoveConfirmNodeId(null);
    setFishboneMessage("Cause removed.");
    router.refresh();
  }

  async function handlePromote(nodeId: string) {
    if (!canEditFishbone) return;
    setLoading(true);
    setFishboneError(null);
    setFishboneMessage(null);
    setHypothesisError(null);
    const result = await promoteFishboneCauseToHypothesis({ caseId, nodeId });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    setFishboneMessage("Cause promoted to a hypothesis.");
    setHypothesisMessage("Hypothesis created from fishbone cause.");
    router.refresh();
  }

  async function handleManualHypothesis(event: React.FormEvent) {
    event.preventDefault();
    if (!canAddManualHypothesis) return;
    setLoading(true);
    setHypothesisError(null);
    setHypothesisMessage(null);
    const result = await createManualCauseHypothesis({
      caseId,
      statement: manualStatement,
      ...(manualCategory ? { category: manualCategory } : {}),
      ...(manualFishboneNodeId ? { fishboneNodeId: manualFishboneNodeId } : {}),
    });
    setLoading(false);
    if (result.error) {
      setHypothesisError(result.error);
      return;
    }
    setManualStatement("");
    setManualCategory("");
    setManualFishboneNodeId("");
    setHypothesisMessage("Hypothesis added.");
    router.refresh();
  }

  async function handleAskWhy(nodeId: string) {
    if (!canEditFishbone) return;
    setFishboneError(null);
    setFishboneMessage(null);
    const existingId = existingWhyChainIdForFishboneCause(
      nodeId,
      analyses,
      analysisNodes,
    );
    if (existingId) {
      setFishboneMessage("This cause already has a 5 Why chain.");
      scrollToWhyChain(existingId);
      return;
    }
    setLoading(true);
    const result = await startWhyChainFromFishboneCause({ caseId, nodeId });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    if (result.id) {
      pendingWhyHighlightIdRef.current = result.id;
    }
    if (result.alreadyExisted && result.id) {
      setFishboneMessage("This cause already has a 5 Why chain.");
      scrollToWhyChain(result.id);
      return;
    }
    setFishboneMessage("Started a 5 Why chain from this cause.");
    router.refresh();
  }

  async function handleRemoveFishbone() {
    if (!canEditFishbone || !fishboneAnalysis || loading) return;
    setFishboneError(null);
    setFishboneMessage(null);
    setLoading(true);
    const result = await deleteAnalysis({
      caseId,
      analysisId: fishboneAnalysis.id,
      analysisType: "fishbone",
    });
    setLoading(false);
    if (result.error) {
      setFishboneError(result.error);
      return;
    }
    setRemoveConfirmFishbone(false);
    setFishboneMessage("Fishbone analysis removed.");
    router.refresh();
  }

  return (
    <div
      className="flex max-w-full min-w-0 flex-col gap-6 overflow-x-hidden"
      data-testid="pps-unified-cause-analysis"
    >
      <Card className="max-w-full min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <CardTitle className="text-base">Fishbone (6M)</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={PS_TOUCH_ACTION_CLASS}
                onClick={handleExpandOrCollapseAll}
                data-testid="pps-fishbone-expand-all"
              >
                {anyCategoryOpen ? "Collapse all" : "Expand all"}
              </Button>
              {canEditFishbone && fishboneAnalysis ? (
                removeConfirmFishbone ? (
                  <div
                    className={`flex flex-wrap items-center ${PS_TOUCH_ACTION_GAP_CLASS}`}
                  >
                    <span className="text-sm text-muted-foreground">
                      Remove this fishbone and all of its causes?
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      className={PS_TOUCH_ACTION_CLASS}
                      disabled={loading}
                      onClick={() => void handleRemoveFishbone()}
                      data-testid="pps-fishbone-remove-confirm"
                    >
                      Confirm remove
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={PS_TOUCH_ACTION_CLASS}
                      disabled={loading}
                      onClick={() => setRemoveConfirmFishbone(false)}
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
                    onClick={() => setRemoveConfirmFishbone(true)}
                    data-testid="pps-fishbone-remove"
                  >
                    Remove fishbone
                  </Button>
                )
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid max-w-full min-w-0 grid-cols-1 items-start gap-3 @2xl/canvas:grid-cols-2 @5xl/canvas:grid-cols-3">
          {HYPOTHESIS_CATEGORIES.map((category) => {
            const nodes = nodesByCategory.get(category) ?? [];
            const newCauseValue = newCauseByCategory[category] ?? "";
            const open = categoryIsOpen(category);
            const headerId = `pps-fishbone-header-${category}`;
            const panelId = `pps-fishbone-panel-${category}`;
            return (
              <div
                key={category}
                className="max-w-full min-w-0 rounded-lg border bg-muted/20"
                data-testid={`pps-fishbone-${category}`}
              >
                <button
                  type="button"
                  id={headerId}
                  className="flex min-h-11 w-full items-center gap-2 px-3 text-left"
                  aria-expanded={open}
                  aria-controls={panelId}
                  data-testid={`pps-fishbone-toggle-${category}`}
                  onClick={() => toggleCategory(category)}
                >
                  <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {hypothesisCategoryLabel(category)}
                  </span>
                  <Badge variant="secondary">{nodes.length}</Badge>
                  <ChevronDown
                    className={cn(
                      "ml-auto size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                      open && "rotate-180",
                    )}
                    aria-hidden
                  />
                </button>
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={headerId}
                  hidden={!open}
                  className={cn("px-3 pb-3", !open && "hidden")}
                >
                  <ul className="flex flex-col gap-2">
                    {nodes.length === 0 ? (
                      <li className="text-xs text-muted-foreground">
                        {canEditFishbone
                          ? "Add a cause below, or let Lean AI propose one."
                          : "No causes yet."}
                      </li>
                    ) : (
                      nodes.map((node) => {
                        const promoted = Boolean(node.linked_hypothesis_id);
                        const isEditing = editingNodeId === node.id;
                        const whyChainId = existingWhyChainIdForFishboneCause(
                          node.id,
                          analyses,
                          analysisNodes,
                        );
                        return (
                          <li
                            key={node.id}
                            id={`pps-fishbone-cause-${node.id}`}
                            tabIndex={-1}
                            className="group flex max-w-full min-w-0 scroll-mt-4 items-start gap-2 rounded-md border bg-background p-2 text-sm outline-none"
                            data-testid="pps-fishbone-cause-row"
                          >
                            {isEditing ? (
                              <div className="flex min-w-0 flex-1 flex-col gap-2">
                                <Label
                                  className="sr-only"
                                  htmlFor={`edit-${node.id}`}
                                >
                                  Edit cause
                                </Label>
                                <Input
                                  id={`edit-${node.id}`}
                                  value={editingLabel}
                                  maxLength={FISHBONE_CAUSE_LABEL_MAX_LENGTH}
                                  onChange={(event) =>
                                    setEditingLabel(event.target.value)
                                  }
                                />
                                <div
                                  className={`flex flex-wrap ${PS_TOUCH_ACTION_GAP_CLASS}`}
                                >
                                  <Button
                                    type="button"
                                    size="sm"
                                    className={PS_TOUCH_ACTION_CLASS}
                                    disabled={loading}
                                    onClick={() => saveNodeEdit(node.id)}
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
                                <div className="min-w-0 flex-1">
                                  <p className="break-words">{node.label}</p>
                                  {removeConfirmNodeId === node.id ? (
                                    <div className="mt-2 flex flex-col gap-2">
                                      <p className="text-sm text-muted-foreground">
                                        Remove this cause?
                                      </p>
                                      <div
                                        className={`flex flex-wrap ${PS_TOUCH_ACTION_GAP_CLASS}`}
                                      >
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="destructive"
                                          className={PS_TOUCH_ACTION_CLASS}
                                          disabled={loading}
                                          onClick={() =>
                                            void handleRemoveCause(node.id)
                                          }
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
                                    </div>
                                  ) : null}
                                </div>
                                <div
                                  className={`flex shrink-0 flex-wrap items-center justify-end ${PS_TOUCH_ACTION_GAP_CLASS}`}
                                >
                                  {whyChainId ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      className={`${PS_TOUCH_ACTION_CLASS} text-primary-text`}
                                      onClick={() =>
                                        scrollToWhyChain(whyChainId)
                                      }
                                      aria-label={`Go to 5 Why chain for ${node.label}`}
                                      data-testid="pps-fishbone-why-link"
                                    >
                                      <Link2 className="size-3.5" aria-hidden />
                                      5 Why
                                    </Button>
                                  ) : null}
                                  {promoted ? (
                                    <TooltipProvider>
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <Badge
                                            variant="secondary"
                                            data-testid="pps-fishbone-promoted"
                                          >
                                            Promoted
                                          </Badge>
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          {
                                            PROMOTED_FISHBONE_CAUSE_LOCKED_MESSAGE
                                          }
                                        </TooltipContent>
                                      </Tooltip>
                                    </TooltipProvider>
                                  ) : null}
                                  {canEditFishbone ? (
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="icon"
                                          className="size-11 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 pointer-fine:size-9 [@media(hover:hover)]:opacity-0"
                                          aria-label={`Actions for ${node.label}`}
                                          disabled={loading}
                                        >
                                          <MoreHorizontal
                                            className="size-5"
                                            aria-hidden
                                          />
                                        </Button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="end">
                                        <DropdownMenuItem
                                          className={PS_MENU_ITEM_CLASS}
                                          disabled={loading}
                                          onSelect={() =>
                                            void handleAskWhy(node.id)
                                          }
                                          data-testid="pps-fishbone-ask-why"
                                        >
                                          Ask why on this cause
                                        </DropdownMenuItem>
                                        {promoted ? null : (
                                          <>
                                            <DropdownMenuItem
                                              className={PS_MENU_ITEM_CLASS}
                                              disabled={loading}
                                              onSelect={() =>
                                                void handlePromote(node.id)
                                              }
                                            >
                                              Promote to hypothesis
                                            </DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuItem
                                              className={PS_MENU_ITEM_CLASS}
                                              disabled={loading}
                                              onSelect={() => {
                                                setEditingNodeId(node.id);
                                                setEditingLabel(node.label);
                                                setFishboneError(null);
                                                setRemoveConfirmNodeId(null);
                                              }}
                                            >
                                              Edit
                                            </DropdownMenuItem>
                                            <DropdownMenuItem
                                              variant="destructive"
                                              className={`${PS_MENU_ITEM_CLASS} text-destructive`}
                                              disabled={loading}
                                              onSelect={() => {
                                                setRemoveConfirmNodeId(node.id);
                                                setEditingNodeId(null);
                                              }}
                                            >
                                              Remove
                                            </DropdownMenuItem>
                                          </>
                                        )}
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  ) : null}
                                </div>
                              </>
                            )}
                          </li>
                        );
                      })
                    )}
                  </ul>
                  {canEditFishbone ? (
                    <form
                      className={`mt-3 flex flex-wrap items-center border-t border-dashed pt-3 sm:flex-nowrap ${PS_TOUCH_ACTION_GAP_CLASS}`}
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitNewCause(category);
                      }}
                    >
                      <Label
                        htmlFor={`pps-fishbone-add-${category}`}
                        className="sr-only"
                      >
                        Add cause
                      </Label>
                      <Input
                        id={`pps-fishbone-add-${category}`}
                        className="h-11 min-w-0 flex-1 basis-48 pointer-fine:h-9"
                        value={newCauseValue}
                        placeholder="Describe a possible cause"
                        maxLength={FISHBONE_CAUSE_LABEL_MAX_LENGTH}
                        disabled={loading}
                        onChange={(event) =>
                          setNewCauseByCategory((current) => ({
                            ...current,
                            [category]: event.target.value,
                          }))
                        }
                        required
                        data-testid={`pps-fishbone-add-input-${category}`}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        className={PS_TOUCH_ACTION_CLASS}
                        disabled={loading}
                        data-testid={`pps-fishbone-add-submit-${category}`}
                      >
                        Add cause
                      </Button>
                    </form>
                  ) : null}
                </div>
              </div>
            );
          })}
        </CardContent>
        {fishboneError ? (
          <p className="px-6 pb-4 text-sm text-destructive" role="alert">
            {fishboneError}
          </p>
        ) : null}
        {fishboneMessage ? (
          <p className="px-6 pb-4 text-xs text-muted-foreground" role="status">
            {fishboneMessage}
          </p>
        ) : null}
      </Card>

      <FiveWhyGuidedChain
        caseId={caseId}
        analyses={analyses}
        analysisNodes={analysisNodes}
        canEdit={canEditFishbone}
        focusToken={writeYourselfFocusToken}
        prefillWhy={writeYourselfPrefill}
        onJumpToFishboneCause={jumpToFishboneCause}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Hypotheses & verification</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {hypotheses.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hypotheses yet. Add one manually below, promote a fishbone
              cause, or accept Lean AI propose_hypothesis drafts.
            </p>
          ) : (
            hypotheses.map((hypothesis) => {
              const tests = hypothesisTests.filter(
                (test) => test.hypothesis_id === hypothesis.id,
              );
              return (
                <HypothesisVerificationCard
                  key={hypothesis.id}
                  caseId={caseId}
                  severity={detail.severity}
                  currentMembershipId={currentMembershipId}
                  hypothesis={hypothesis}
                  tests={tests}
                  canContribute={canContribute}
                  canManage={canManage}
                  canVerifyCause={canVerifyCause}
                  canEditCaseDefinition={canEditCaseDefinition}
                  membershipNameById={membershipNameById}
                  linkedCountermeasureCount={countLinkedCountermeasures(
                    detail.countermeasures ?? [],
                    hypothesis.id,
                  )}
                  onAddCountermeasure={onAddCountermeasure}
                  countermeasureBlockedReason={countermeasureBlockedReason}
                />
              );
            })
          )}

          {canAddManualHypothesis ? (
            <form
              onSubmit={handleManualHypothesis}
              className="flex flex-col gap-3 rounded-lg border border-dashed p-3"
              data-testid="pps-manual-hypothesis-form"
            >
              <p className="text-sm font-medium">Add hypothesis</p>
              <p className="text-xs text-muted-foreground">
                Write it so a test could prove it wrong.
              </p>
              <div className="flex flex-col gap-2">
                <Label htmlFor="pps-manual-hypothesis-statement">
                  Hypothesis statement
                </Label>
                <Textarea
                  id="pps-manual-hypothesis-statement"
                  value={manualStatement}
                  onChange={(event) => setManualStatement(event.target.value)}
                  placeholder="State what you think is driving the problem"
                  rows={3}
                  disabled={loading}
                  required
                  aria-required="true"
                />
              </div>
              <div className="flex flex-col gap-3 md:flex-row md:items-end">
                <div className="flex min-w-0 flex-col gap-2 md:w-44 md:shrink-0">
                  <Label htmlFor="pps-manual-hypothesis-category">
                    Category (optional)
                  </Label>
                  <select
                    id="pps-manual-hypothesis-category"
                    className="border-input h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm pointer-fine:h-10"
                    value={manualCategory}
                    disabled={loading}
                    onChange={(event) => {
                      const nextCategory = event.target.value;
                      setManualCategory(nextCategory);
                      setManualFishboneNodeId((current) =>
                        reconcileLinkedCause(
                          fishboneCauseOptions,
                          nextCategory,
                          current,
                        ),
                      );
                    }}
                    aria-label="Hypothesis fishbone category"
                    data-testid="pps-manual-hypothesis-category"
                  >
                    <option value="">No category</option>
                    {HYPOTHESIS_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {hypothesisCategoryLabel(category)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2 md:min-w-72">
                  <Label htmlFor="pps-manual-hypothesis-fishbone">
                    Fishbone cause (optional)
                  </Label>
                  <select
                    id="pps-manual-hypothesis-fishbone"
                    className="border-input h-11 w-full min-w-0 truncate rounded-md border bg-background px-3 text-sm pointer-fine:h-10"
                    value={manualFishboneNodeId}
                    disabled={loading || fishboneCauseOptions.length === 0}
                    title={selectedLinkedCause?.fullLabel ?? "No linked cause"}
                    onChange={(event) => {
                      const causeId = event.target.value;
                      setManualFishboneNodeId(causeId);
                      const causeCategory = categoryForLinkedCause(
                        fishboneCauseOptions,
                        causeId,
                      );
                      if (causeCategory) setManualCategory(causeCategory);
                    }}
                    aria-label="Link hypothesis to fishbone cause"
                    data-testid="pps-manual-hypothesis-fishbone"
                  >
                    <option value="">No linked cause</option>
                    {fishboneLinkOptions.map((option) => (
                      <option
                        key={option.id}
                        value={option.id}
                        title={option.fullLabel}
                      >
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {hypothesisError ? (
                <p className="text-sm text-destructive" role="alert">
                  {hypothesisError}
                </p>
              ) : null}
              <Button
                type="submit"
                size="sm"
                className="w-full sm:w-auto"
                disabled={loading}
                data-testid="pps-manual-hypothesis-submit"
              >
                Add hypothesis
              </Button>
            </form>
          ) : null}
        </CardContent>
        {hypothesisMessage ? (
          <p className="px-6 pb-4 text-xs text-muted-foreground" role="status">
            {hypothesisMessage}
          </p>
        ) : null}
      </Card>
    </div>
  );
}
