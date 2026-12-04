"use client";

import {
  ArrowDownAZ,
  Columns3,
  LayoutGrid,
  List,
  ListTodo,
  Plus,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { ActionCreateDialog } from "@/components/actions/action-create-form";
import { ActionFiltersPopover } from "@/components/actions/action-filters-popover";
import { ActionDetailSheet } from "@/components/actions/action-detail-sheet";
import { ActionPlannerBoard } from "@/components/actions/action-planner-board";
import { ActionPlannerListView } from "@/components/actions/action-planner-list-view";
import { ActionPlannerTiles } from "@/components/actions/action-planner-tiles";
import { EmptyState } from "@/components/platform/empty-state";
import { PortfolioShowAllSitesButton } from "@/components/platform/portfolio-show-all-sites-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ActionListFilters } from "@/lib/actions/action-filters";
import type {
  ActionPlannerCardDetails,
  ActionPlannerListItem,
} from "@/lib/actions/planner-types";
import { loadPlannerCardDetails } from "@/app/(platform)/platform/actions/actions";
import {
  type ActionPlannerView,
  readStoredActionPlannerView,
  subscribeActionPlannerView,
  writeStoredActionPlannerView,
} from "@/lib/actions/planner-view";
import { usePlannerTransitions } from "@/lib/actions/use-planner-transitions";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";
const VIEW_OPTIONS: Array<{
  id: ActionPlannerView;
  label: string;
  icon: typeof List;
}> = [
  { id: "list", label: "List", icon: List },
  { id: "board", label: "Board", icon: Columns3 },
  { id: "tiles", label: "Tiles", icon: LayoutGrid },
];

type ListSort = "due" | "created" | "title";

type FilterOption = { id: string; label: string };

type ActionPlannerShellProps = {
  actions: ActionPlannerListItem[];
  initialOpenActionId?: string | null;
  canCreate?: boolean;
  siteName?: string | null;
  canSwitchToAllSites?: boolean;
  listFilters?: {
    filters: ActionListFilters;
    people: FilterOption[];
    units: FilterOption[];
    assessments: FilterOption[];
    pillars: FilterOption[];
    criteria: FilterOption[];
    audits: FilterOption[];
  };
};

export function ActionPlannerShell({
  actions: serverActions,
  initialOpenActionId = null,
  canCreate = false,
  siteName = null,
  canSwitchToAllSites = false,
  listFilters,
}: ActionPlannerShellProps) {
  const router = useRouter();
  const {
    actions: localActions,
    pendingIds,
    pendingFromStatus,
    error,
    onTransition,
  } = usePlannerTransitions(serverActions);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view = useSyncExternalStore(
    subscribeActionPlannerView,
    readStoredActionPlannerView,
    () => "list" as ActionPlannerView,
  );
  // Toolbar controls stay disabled until React has hydrated so an early tap on
  // server-rendered markup is never silently dropped (no click handler yet).
  const hydrated = useHydrated();
  const needsCardDetails = view !== "list";
  const [cardDetails, setCardDetails] = useState<{
    rows: ActionPlannerListItem[];
    details: ActionPlannerCardDetails[];
  } | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);

  useEffect(() => {
    if (!needsCardDetails || cardDetails?.rows === serverActions) return;
    let active = true;
    void loadPlannerCardDetails(serverActions.map((action) => action.id))
      .then((details) => {
        if (active) {
          setCardDetails({ rows: serverActions, details });
          setCardError(null);
        }
      })
      .catch(() => {
        if (active) setCardError("Unable to load action card details.");
      });
    return () => {
      active = false;
    };
  }, [cardDetails, needsCardDetails, serverActions]);

  const cardDetailsById = new Map(
    (cardDetails?.rows === serverActions ? cardDetails.details : []).map(
      (detail) => [detail.id, detail],
    ),
  );
  const actions = localActions
    .filter(
      (action) =>
        !listFilters?.filters.status ||
        action.status === listFilters.filters.status ||
        pendingIds.has(action.id),
    )
    .map((action) => ({
      ...action,
      ...(needsCardDetails ? cardDetailsById.get(action.id) : undefined),
    }));

  const [sheetOpen, setSheetOpen] = useState(Boolean(initialOpenActionId));
  const [selectedActionId, setSelectedActionId] = useState<string | null>(
    initialOpenActionId ?? null,
  );
  const [listSort, setListSort] = useState<ListSort>("due");
  const [createOpen, setCreateOpen] = useState(false);
  const addNewButtonRef = useRef<HTMLButtonElement>(null);
  const createWasOpenRef = useRef(false);

  useEffect(() => {
    if (createWasOpenRef.current && !createOpen) {
      addNewButtonRef.current?.focus();
    }
    createWasOpenRef.current = createOpen;
  }, [createOpen]);

  const openAction = useCallback(
    (actionId: string) => {
      setSelectedActionId(actionId);
      setSheetOpen(true);
      const params = new URLSearchParams(searchParams.toString());
      params.set("action", actionId);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const closeSheet = useCallback(
    (open: boolean) => {
      setSheetOpen(open);
      if (!open) {
        setSelectedActionId(null);
        const params = new URLSearchParams(searchParams.toString());
        params.delete("action");
        const query = params.toString();
        router.replace(query ? `${pathname}?${query}` : pathname, {
          scroll: false,
        });
      }
    },
    [pathname, router, searchParams],
  );

  function selectView(next: ActionPlannerView) {
    writeStoredActionPlannerView(next);
  }

  function openCreateDialog() {
    setCreateOpen(true);
  }

  function handleActionPersisted() {
    router.refresh();
  }

  function handleCreated(actionId: string) {
    openAction(actionId);
  }

  const boardActions = actions.filter((action) =>
    ["open", "in_progress", "completed", "verified"].includes(action.status),
  );

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4"
      data-testid="actions-planner-shell"
    >
      <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card p-3 shadow-[var(--shadow-theme-xs)] sm:p-4">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <p className="text-sm text-muted-foreground">
            {actions.length} action{actions.length === 1 ? "" : "s"} in scope
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {listFilters ? (
              <ActionFiltersPopover
                filters={listFilters.filters}
                people={listFilters.people}
                units={listFilters.units}
                assessments={listFilters.assessments}
                pillars={listFilters.pillars}
                criteria={listFilters.criteria}
                audits={listFilters.audits}
              />
            ) : null}
            {view === "list" ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    data-testid="actions-list-sort"
                  >
                    <ArrowDownAZ className="size-3.5" aria-hidden />
                    Sort
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setListSort("due")}>
                    Due date
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setListSort("created")}>
                    Created
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setListSort("title")}>
                    Title
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {canCreate ? (
              <Button
                ref={addNewButtonRef}
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={openCreateDialog}
                disabled={!hydrated}
                data-testid="actions-add-new"
              >
                <Plus className="size-3.5" aria-hidden />
                Add new
              </Button>
            ) : null}
            <div
              className="inline-flex rounded-lg border border-border bg-surface p-1"
              role="tablist"
              aria-label="Action view"
              data-testid="actions-view-switcher"
            >
              {VIEW_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = view === option.id;
                return (
                  <Button
                    key={option.id}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "ghost"}
                    className={cn(
                      "h-8 gap-1.5 px-2.5",
                      !active && "text-muted-foreground",
                    )}
                    role="tab"
                    aria-selected={active}
                    data-testid={`actions-view-${option.id}`}
                    disabled={!hydrated}
                    onClick={() => selectView(option.id)}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    <span className="hidden sm:inline">{option.label}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {error || (needsCardDetails && cardError) ? (
        <p
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-testid={
            view === "board" ? "actions-board-error" : "actions-list-error"
          }
        >
          {error || cardError}
        </p>
      ) : null}

      {actions.length === 0 ? (
        <div className="flex flex-col items-center gap-2">
          <EmptyState
            testId="actions-empty-state"
            title={
              siteName
                ? `No actions for ${siteName} yet`
                : "No actions in your scope"
            }
            description="Create an action or adjust filters to see work items here."
            {...(canCreate
              ? {
                  actionLabel: "Add new action",
                  onAction: openCreateDialog,
                }
              : {})}
            icon={<ListTodo className="size-5" aria-hidden />}
          />
          {canSwitchToAllSites ? (
            <PortfolioShowAllSitesButton testId="actions-show-all-sites" />
          ) : null}
        </div>
      ) : null}

      {actions.length > 0 ? (
        <>
          {view === "list" ? (
            <ActionPlannerListView
              actions={actions}
              onOpen={openAction}
              onTransition={onTransition}
              pendingIds={pendingIds}
              pendingFromStatus={pendingFromStatus}
              sortBy={listSort}
            />
          ) : null}
          {view === "board" ? (
            <ActionPlannerBoard
              actions={boardActions}
              onOpen={openAction}
              onTransition={onTransition}
              pendingIds={pendingIds}
            />
          ) : null}
          {view === "tiles" ? (
            <ActionPlannerTiles actions={actions} onOpen={openAction} />
          ) : null}
        </>
      ) : null}

      {canCreate ? (
        <ActionCreateDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onActionPersisted={handleActionPersisted}
          onCreated={handleCreated}
        />
      ) : null}

      <ActionDetailSheet
        actionId={selectedActionId}
        open={sheetOpen}
        onOpenChange={closeSheet}
      />
    </div>
  );
}
