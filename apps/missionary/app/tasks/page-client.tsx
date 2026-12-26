"use client";

import { knownCounts } from "@asym/database/missionary-tasks";
import { useTasks } from "@asym/lib/hooks";
import { useMediaQuery } from "@asym/lib/hooks/use-mobile";
import { motion, AnimatePresence } from "@asym/lib/motion";
import { LoadMoreTasks } from "@asym/missionary/components/load-more-tasks";
import type { TaskPaging } from "@asym/missionary/components/load-more-tasks";
import {
  PausableDropdownMenu,
  PausedOverlays,
} from "@asym/missionary/components/paused-overlays";
import { useSessionReadFailure } from "@asym/missionary/components/session-read-failure";
import { TaskDialog } from "@asym/missionary/components/task-dialog";
import { TaskKanbanBoard } from "@asym/missionary/components/task-kanban-board";
import type { BoardPaging } from "@asym/missionary/components/task-kanban-board";
import { TaskRow } from "@asym/missionary/components/task-row";
import type { TaskCompletionControl } from "@asym/missionary/components/task-row";
import { TaskBulkActionsBar } from "@asym/missionary/components/tasks/task-bulk-actions-bar";
import { TaskBulkResult } from "@asym/missionary/components/tasks/task-bulk-result";
import {
  WorkerRecordNotSetUp,
  WorkerRecordStatus,
} from "@asym/missionary/components/worker-record-not-set-up";
import { BoneyardSkeleton } from "@asym/ui/components/boneyard-skeleton";
import { PageHeader } from "@asym/ui/components/page-header";
import { FilterBar } from "@asym/ui/components/primitives/filter-bar";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@asym/ui/components/shadcn/tabs";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import {
  Plus,
  CheckCircle2,
  Phone,
  Mail,
  CheckSquare,
  ListChecks,
  UserPlus,
  Users,
  Flag,
  RefreshCw,
  ListFilter,
  AlertCircle,
  LayoutGrid,
  List,
} from "lucide-react";
import { useState, useMemo, useCallback, useEffect } from "react";
import * as React from "react";

import { MissionaryTasksListBoneyardFixture } from "./boneyard-fixture";
import { TasksStatsGrid } from "./tasks-stats";
import type { TasksSummary } from "./tasks-stats";
import { useSeveralTasks } from "./use-several-tasks";

import type {
  Task,
  TaskCountsState,
  TaskQuery,
  TaskType,
  TaskStatus,
  TaskPriority,
} from "@asym/lib/hooks/use-tasks";

const smoothTransition = {
  duration: 0.25,
  ease: [0.25, 0.1, 0.25, 1] satisfies [number, number, number, number],
};

const TASK_TYPE_CONFIG: Record<
  TaskType,
  { label: string; icon: React.ElementType; color: string; bgColor: string }
> = {
  call: {
    label: "Call",
    icon: Phone,
    color: "text-info",
    bgColor: "bg-info/10",
  },
  email: {
    label: "Email",
    icon: Mail,
    color: "text-info",
    bgColor: "bg-info/10",
  },
  to_do: {
    label: "To-do",
    icon: CheckSquare,
    color: "text-muted-foreground",
    bgColor: "bg-muted",
  },
  follow_up: {
    label: "Follow Up",
    icon: UserPlus,
    color: "text-warning",
    bgColor: "bg-warning/10",
  },
  thank_you: {
    label: "Thank You",
    icon: CheckCircle2,
    color: "text-success",
    bgColor: "bg-success/10",
  },
  meeting: {
    label: "Meeting",
    icon: Users,
    color: "text-info",
    bgColor: "bg-info/10",
  },
};

const PRIORITY_CONFIG: Record<
  TaskPriority,
  { label: string; color: string; badgeColor: string }
> = {
  none: {
    label: "None",
    color: "text-muted-foreground",
    badgeColor: "bg-muted text-muted-foreground border-border",
  },
  low: {
    label: "Low",
    color: "text-info",
    badgeColor: "bg-info/10 text-info border-info/20",
  },
  medium: {
    label: "Medium",
    color: "text-warning",
    badgeColor: "bg-warning/10 text-warning border-warning/20",
  },
  high: {
    label: "High",
    color: "text-destructive",
    badgeColor: "bg-destructive/10 text-destructive border-destructive/20",
  },
};

function TaskListSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 5 }).map((_, i) => (
        <div
          key={i}
          className="flex items-start gap-4 p-5 border border-border rounded-2xl bg-card"
        >
          <Skeleton className="size-5 rounded-md mt-1" />
          <Skeleton className="size-10 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <div className="flex gap-2 mt-3">
              <Skeleton className="h-6 w-20 rounded-full" />
              <Skeleton className="h-6 w-24 rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

type ViewFilter =
  | "all"
  | "active"
  | "completed"
  | "overdue"
  | "today"
  | "deferred";

type ViewMode = "list" | "board";

const SEARCH_DELAY_MS = 300;
const SEARCH_LENGTH = 500;

const emptyTaskTitles: Record<ViewFilter, string> = {
  all: "No tasks yet",
  active: "All caught up",
  completed: "No completed tasks",
  overdue: "No overdue tasks",
  today: "No tasks due today",
  deferred: "No deferred tasks",
};

type TaskCompletionOrigin = TaskCompletionControl | "board";

type ActiveFilterChip = {
  label: string;
  onRemove: () => void;
};

type TasksPageActionsProps = {
  viewMode: ViewMode;
  loading: boolean;
  refresh: () => void | Promise<void>;
  addTaskRef: React.RefObject<HTMLButtonElement | null>;
  listViewRef: React.RefObject<HTMLButtonElement | null>;
  editingTask: Task | null;
  initialStatus: TaskStatus | undefined;
  taskDialogOpen: boolean;
  setViewMode: (value: ViewMode) => void;
  setTaskDialogOpen: (value: React.SetStateAction<boolean>) => void;
  setEditingTask: (value: React.SetStateAction<Task | null>) => void;
  setInitialStatus: (
    value: React.SetStateAction<TaskStatus | undefined>,
  ) => void;
  onNotSetUp: () => void;
  onTaskSaved: (task: Task | null) => void;
  editFinalFocus: () => HTMLElement | true;
  paused: boolean;
};

function TasksPageActions({
  viewMode,
  loading,
  refresh,
  addTaskRef,
  listViewRef,
  editingTask,
  initialStatus,
  taskDialogOpen,
  setViewMode,
  setTaskDialogOpen,
  setEditingTask,
  setInitialStatus,
  onNotSetUp,
  onTaskSaved,
  editFinalFocus,
  paused,
}: TasksPageActionsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="rounded-lg border border-border p-1">
        <ToggleGroup
          aria-label="Task view"
          className="pointer-coarse:*:min-w-11"
          spacing={1}
          value={[viewMode]}
          // Pressing the active view sends an empty list; one view stays on.
          onValueChange={(next) => {
            const view = next[0];

            if (view === "board" || view === "list") {
              setViewMode(view);
            }
          }}
        >
          <ToggleGroupItem value="board" aria-label="Board view">
            <LayoutGrid className="size-4" />
          </ToggleGroupItem>
          <ToggleGroupItem
            ref={listViewRef}
            value="list"
            aria-label="List view"
          >
            <List className="size-4" />
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <Button
        variant="outline"
        size="icon"
        aria-label="Refresh tasks"
        disabled={paused}
        onClick={() => {
          Promise.resolve(refresh()).catch(() => undefined);
        }}
      >
        <RefreshCw className={cn("size-4", loading && "animate-spin")} />
      </Button>
      <TaskDialog
        task={editingTask}
        initialStatus={initialStatus}
        open={taskDialogOpen && !paused}
        onOpenChange={(open) => {
          setTaskDialogOpen(open);

          if (!open) {
            setEditingTask(null);
            setInitialStatus(undefined);
          }
        }}
        onSuccess={onTaskSaved}
        onNotSetUp={onNotSetUp}
        finalFocus={editFinalFocus}
        onOutOfDate={() => onTaskSaved(null)}
        trigger={
          <Button ref={addTaskRef} disabled={paused}>
            <Plus aria-hidden data-icon="inline-start" />
            Add task
          </Button>
        }
      />
    </div>
  );
}

type TasksFilterBarProps = {
  searchRef: React.RefObject<HTMLInputElement | null>;
  viewMode: ViewMode;
  viewFilter: ViewFilter;
  searchTerm: string;
  typeFilter: TaskType | "all";
  priorityFilter: TaskPriority | "all";
  activeFilterChips: ActiveFilterChip[];
  setSearchTerm: (value: React.SetStateAction<string>) => void;
  setViewFilter: (value: React.SetStateAction<ViewFilter>) => void;
  setTypeFilter: (value: React.SetStateAction<TaskType | "all">) => void;
  setPriorityFilter: (
    value: React.SetStateAction<TaskPriority | "all">,
  ) => void;
  clearFilters: () => void;
};

function TasksFilterBar({
  searchRef,
  viewMode,
  viewFilter,
  searchTerm,
  typeFilter,
  priorityFilter,
  activeFilterChips,
  setSearchTerm,
  setViewFilter,
  setTypeFilter,
  setPriorityFilter,
  clearFilters,
}: TasksFilterBarProps) {
  return (
    <FilterBar
      search={{
        inputRef: searchRef,
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: "Search tasks…",
      }}
      filters={
        <div className="flex flex-wrap items-center gap-2">
          {/* The filter row sizes to its content and can't scroll, so short
              tab names keep all five within a 320px phone. */}
          {viewMode === "list" && (
            <Tabs
              value={viewFilter}
              onValueChange={(value: ViewFilter) => setViewFilter(value)}
            >
              <TabsList aria-label="Show tasks" touchSize="compact">
                <TabsTrigger value="active">Open</TabsTrigger>
                <TabsTrigger value="overdue">Overdue</TabsTrigger>
                <TabsTrigger value="today">Today</TabsTrigger>
                <TabsTrigger value="completed">Done</TabsTrigger>
                <TabsTrigger value="all">All</TabsTrigger>
              </TabsList>
            </Tabs>
          )}

          <PausableDropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="outline">
                  <ListFilter className="size-4 text-muted-foreground" />
                  Refine
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Task type</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={typeFilter}
                  onValueChange={(value: TaskType | "all") =>
                    setTypeFilter(value)
                  }
                >
                  <DropdownMenuRadioItem value="all">
                    All types
                  </DropdownMenuRadioItem>
                  {Object.entries(TASK_TYPE_CONFIG).map(([value, config]) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      <config.icon
                        className={cn("size-3.5 mr-2", config.color)}
                      />
                      {config.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Priority</DropdownMenuLabel>
                {/* "None" below is a real priority; "all" is no filter. */}
                <DropdownMenuRadioGroup
                  value={priorityFilter}
                  onValueChange={(value: TaskPriority | "all") =>
                    setPriorityFilter(value)
                  }
                >
                  <DropdownMenuRadioItem value="all">
                    All priorities
                  </DropdownMenuRadioItem>
                  {Object.entries(PRIORITY_CONFIG).map(([value, config]) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      <Flag className={cn("size-3.5 mr-2", config.color)} />
                      {config.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </PausableDropdownMenu>
        </div>
      }
      activeFilters={activeFilterChips}
      onReset={
        activeFilterChips.length > 0 || searchTerm ? clearFilters : undefined
      }
    />
  );
}

type TasksContentProps = {
  board: React.ComponentType<React.ComponentProps<typeof TaskKanbanBoard>>;
  hasRefinements: boolean;
  hasTasks: boolean;
  clearRefinements: () => void;
  error: string | null;
  loading: boolean;
  changing: boolean;
  displayedTasks: Task[];
  listPaging: TaskPaging | null;
  boardPaging: BoardPaging;
  deferredCount: number;
  loadMore: ReturnType<typeof useTasks>["loadMore"];
  viewMode: ViewMode;
  viewFilter: ViewFilter;
  refresh: () => void | Promise<void>;
  moveTask: React.ComponentProps<typeof TaskKanbanBoard>["onMoveTask"];
  handleEdit: (task: Task) => void;
  handleComplete: (task: Task, from: TaskCompletionOrigin) => Promise<boolean>;
  handleDeleteClick: (task: Task) => void;
  rememberTaskAction: (event: React.SyntheticEvent<HTMLDivElement>) => void;
  listRef: React.RefObject<HTMLDivElement | null>;
  boardRef: React.RefObject<HTMLDivElement | null>;
  several: ReturnType<typeof useSeveralTasks>;
  handleCreateInStatus: (status: TaskStatus) => void;
  addTaskRef: React.RefObject<HTMLButtonElement | null>;
  setTaskDialogOpen: (value: React.SetStateAction<boolean>) => void;
  showDeferredInList: () => void;
};

/** The board has no Deferred column, so say how many tasks it leaves out. */
function DeferredTasksNote({
  count,
  showDeferredInList,
}: {
  count: number;
  showDeferredInList: () => void;
}) {
  if (count === 0) {
    return null;
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      <p>
        {count === 1
          ? "1 deferred task isn’t shown on the board."
          : `${count} deferred tasks aren’t shown on the board.`}
      </p>
      <Button variant="link" onClick={showDeferredInList}>
        Show in list
      </Button>
    </div>
  );
}

function TasksContent({
  board: Board,
  hasTasks,
  hasRefinements,
  clearRefinements,
  error,
  loading,
  changing,
  displayedTasks,
  listPaging,
  boardPaging,
  deferredCount,
  loadMore,
  viewMode,
  viewFilter,
  refresh,
  moveTask,
  handleEdit,
  handleComplete,
  handleDeleteClick,
  rememberTaskAction,
  listRef,
  boardRef,
  several,
  handleCreateInStatus,
  addTaskRef,
  setTaskDialogOpen,
  showDeferredInList,
}: TasksContentProps) {
  const loadRetryButton = React.useRef<HTMLButtonElement>(null);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: loadRetryButton,
    error,
    loading,
    onRetry: refresh,
    landing: pageHeading,
  });

  const focusRow = useCallback(
    (_task: Task, index: number) => {
      listRef.current?.children[index]
        ?.querySelector<HTMLElement>('[data-slot="checkbox"]')
        ?.focus();
    },
    [listRef],
  );

  const showingSkeleton =
    (loading || changing) &&
    displayedTasks.length === 0 &&
    (viewMode !== "board" || deferredCount === 0);

  const showingBoard =
    !loadRetry.error &&
    !showingSkeleton &&
    !(displayedTasks.length === 0 && deferredCount === 0 && hasRefinements) &&
    viewMode === "board" &&
    (displayedTasks.length > 0 || deferredCount > 0);

  const boardLostFocus = React.useRef(false);

  const attachBoard = useCallback(
    (node: HTMLDivElement | null) => {
      boardRef.current = node;

      return () => {
        if (node) {
          if (boardRef.current === node) {
            boardRef.current = null;
          }

          if (node.contains(document.activeElement)) {
            boardLostFocus.current = true;
          }
        }
      };
    },
    [boardRef],
  );

  const recoverBoardFocus = useCallback(() => {
    if (!boardLostFocus.current) {
      return;
    }

    boardLostFocus.current = false;

    if (viewMode !== "board" || loadRetry.error) {
      return;
    }

    const active = document.activeElement;

    if (!active || active === document.body || !active.isConnected) {
      addTaskRef.current?.focus();
    }
  }, [addTaskRef, loadRetry.error, viewMode]);

  React.useLayoutEffect(() => {
    if (!showingBoard) {
      recoverBoardFocus();
    }
  }, [recoverBoardFocus, showingBoard]);

  let body: React.ReactNode;

  if (loadRetry.error) {
    body = (
      <div ref={failureView} className="flex flex-col items-center gap-4 py-8">
        <Alert key={loadRetry.failedRetries} variant="destructive" role="alert">
          <AlertCircle aria-hidden />
          <AlertTitle>We couldn’t load your tasks</AlertTitle>
          <AlertDescription>{loadRetry.error}</AlertDescription>
        </Alert>
        <Button
          ref={loadRetryButton}
          onClick={loadRetry.retry}
          variant="outline"
          disabled={loadRetry.retrying}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden data-icon="inline-start" />
          {loadRetry.retrying ? "Trying again…" : "Try again"}
        </Button>
      </div>
    );
  } else if (showingSkeleton) {
    body = (
      <BoneyardSkeleton
        name="missionary-tasks-list"
        loading
        fallback={<TaskListSkeleton />}
        fixture={<MissionaryTasksListBoneyardFixture />}
        snapshotConfig={{
          excludeSelectors: ["[data-no-skeleton]", "svg.lucide", "svg"],
          excludeTags: ["footer"],
        }}
      >
        {/* Overlay uses captured bones + fixture; keep children minimal to avoid duplicating the full task list. */}
        <div />
      </BoneyardSkeleton>
    );
  } else if (
    displayedTasks.length === 0 &&
    deferredCount === 0 &&
    hasRefinements
  ) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ListFilter aria-hidden />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={2}>
            No matching tasks
          </EmptyTitle>
          <EmptyDescription>
            Try a different search or clear your filters.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={clearRefinements}>
            Clear search and filters
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (
    viewMode === "board" &&
    (displayedTasks.length > 0 || deferredCount > 0)
  ) {
    body = (
      <motion.div
        key="board-view"
        ref={attachBoard}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -10 }}
        transition={smoothTransition}
      >
        {/* Above the columns, so it is seen without scrolling past cards. */}
        <DeferredTasksNote
          count={deferredCount}
          showDeferredInList={showDeferredInList}
        />
        <Board
          tasks={displayedTasks}
          paging={boardPaging}
          onLoadMore={(status) => {
            if (status !== "deferred") {
              loadMore(status).catch(() => undefined);
            }
          }}
          onMoveTask={moveTask}
          onEditTask={handleEdit}
          onCompleteTask={(task) => handleComplete(task, "board")}
          onDeleteTask={handleDeleteClick}
          onCreateTask={handleCreateInStatus}
          emptyFocusRef={addTaskRef}
        />
      </motion.div>
    );
  } else if (displayedTasks.length > 0) {
    body = (
      <motion.div
        key={`list-view-${viewFilter}`}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        aria-busy={changing}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={several.toggleRef}
            variant={several.selecting ? "secondary" : "outline"}
            size="sm"
            aria-pressed={several.selecting}
            onClick={() => several.setSelecting(!several.selecting)}
          >
            <ListChecks aria-hidden data-icon="inline-start" />
            Select tasks
          </Button>
          {several.selecting ? (
            <Button variant="ghost" size="sm" onClick={several.selectAll}>
              Select all shown
            </Button>
          ) : null}
        </div>
        <div className="contents *:mx-0">
          <TaskBulkActionsBar
            selectedCount={several.selectedCount}
            running={several.running}
            onClear={several.clear}
            onUpdateStatus={(status) => {
              several.change({ status }).catch(() => undefined);
            }}
            onDelete={several.askDelete}
          />
        </div>
        <div
          ref={listRef}
          onClickCapture={rememberTaskAction}
          onFocusCapture={rememberTaskAction}
          // One shrinkable column: long partner names truncate instead of
          // widening every card past a phone screen.
          className={cn(
            "grid grid-cols-1 gap-3",
            several.selecting && "**:scroll-mt-60",
          )}
        >
          {displayedTasks.map((task, index) => (
            <TaskRow
              key={task.id}
              task={task}
              selection={
                several.selecting
                  ? {
                      selected: several.isSelected(task),
                      onToggle: () => several.toggle(task),
                    }
                  : undefined
              }
              onComplete={(control) => {
                handleComplete(task, control).catch(() => undefined);
              }}
              onEdit={() => handleEdit(task)}
              onDelete={() => handleDeleteClick(task)}
              index={index}
            />
          ))}
        </div>
        {listPaging ? (
          <LoadMoreTasks
            paging={listPaging}
            onLoadMore={() => {
              loadMore().catch(() => undefined);
            }}
            focusTask={focusRow}
          />
        ) : null}
      </motion.div>
    );
  } else {
    const noTasksAtAll = viewMode === "board" || !hasTasks;

    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircle2 aria-hidden />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={2}>
            {noTasksAtAll ? emptyTaskTitles.all : emptyTaskTitles[viewFilter]}
          </EmptyTitle>
          <EmptyDescription>
            {noTasksAtAll || viewFilter === "all"
              ? "Add a task to plan your next partner follow-up."
              : "Choose All to see tasks in other views."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => setTaskDialogOpen(true)}>
            <Plus aria-hidden data-icon="inline-start" />
            Add a task
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <>
      {several.result ? (
        <TaskBulkResult
          result={several.result}
          running={several.running}
          canRetry={several.canRetry}
          retryRef={several.retryRef}
          onRetry={() => {
            several.retry().catch(() => undefined);
          }}
          onDismiss={several.dismiss}
        />
      ) : null}
      <AnimatePresence mode="wait" onExitComplete={recoverBoardFocus}>
        {body}
      </AnimatePresence>
    </>
  );
}

function deleteConsequence(task: Task | null) {
  const title = `“${task?.title ?? ""}”`;
  const partner = task?.donor?.name?.trim();

  return partner
    ? `${title} for ${partner} will be permanently deleted from Tasks and from the partner’s record. This can’t be undone.`
    : `${title} will be permanently deleted from Tasks. This can’t be undone.`;
}

function deleteSeveralQuestion({
  tasks,
  again,
}: ReturnType<typeof useSeveralTasks>["asked"]): string {
  if (!again) {
    return "Are you sure you want to delete the selected tasks? This action cannot be undone.";
  }

  return tasks.length === 1
    ? "Are you sure you want to delete this task? It was changed after you chose to delete it. This action cannot be undone."
    : "Are you sure you want to delete these tasks? Some were changed after you chose to delete them. This action cannot be undone.";
}

type DeleteTaskDialogProps = {
  deleteDialogOpen: boolean;
  title: string;
  question: string;
  deletingText: string;
  deleteError: string | null;
  deletePending: boolean;
  cancelRef: React.RefObject<HTMLButtonElement | null>;
  finalFocus: React.ComponentProps<typeof AlertDialogContent>["finalFocus"];
  onOpenChange: NonNullable<
    React.ComponentProps<typeof AlertDialog>["onOpenChange"]
  >;
  handleDeleteConfirm: () => void | Promise<void>;
};

function DeleteTaskDialog({
  deleteDialogOpen,
  title,
  question,
  deletingText,
  deleteError,
  deletePending,
  cancelRef,
  finalFocus,
  onOpenChange,
  handleDeleteConfirm,
}: DeleteTaskDialogProps) {
  return (
    <AlertDialog open={deleteDialogOpen} onOpenChange={onOpenChange}>
      <AlertDialogContent initialFocus={cancelRef} finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{question}</AlertDialogDescription>
        </AlertDialogHeader>
        {deletePending ? (
          <p
            role="status"
            aria-atomic="true"
            className="text-sm text-muted-foreground"
          >
            {deletingText}
          </p>
        ) : null}
        {deleteError ? (
          <p role="alert" className="text-sm text-destructive">
            {deleteError}
          </p>
        ) : null}
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel ref={cancelRef} disabled={deletePending}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            disabled={deletePending}
            focusableWhenDisabled={deletePending}
            onClick={(event) => {
              event.currentTarget.focus();
              Promise.resolve(handleDeleteConfirm()).catch(() => undefined);
            }}
            variant="destructive"
          >
            {deletePending ? "Deleting…" : title}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function useSettledSearch(searchTerm: string) {
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(searchTerm), SEARCH_DELAY_MS);

    return () => clearTimeout(timer);
  }, [searchTerm]);

  return searchTerm === "" ? "" : settled.slice(0, SEARCH_LENGTH);
}

export function useTasksPageView() {
  const [viewFilter, setViewFilter] = useState<ViewFilter>("active");
  /** Null until the missionary picks a view; until then it follows the screen. */
  const [chosenViewMode, setViewMode] = useState<ViewMode | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [typeFilter, setTypeFilter] = useState<TaskType | "all">("all");

  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | "all">(
    "all",
  );

  // Phones open on the list: the board's columns would scroll sideways.
  const isPhone = useMediaQuery("(max-width: 767px)");
  const viewMode: ViewMode = chosenViewMode ?? (isPhone ? "list" : "board");
  const search = useSettledSearch(searchTerm);
  const listView = viewFilter === "active" ? "open" : viewFilter;

  const query = useMemo<TaskQuery>(
    () => ({
      view: viewMode === "board" ? "board" : listView,
      type: typeFilter === "all" ? undefined : typeFilter,
      priority: priorityFilter === "all" ? undefined : priorityFilter,
      search: search || undefined,
    }),
    [listView, priorityFilter, search, typeFilter, viewMode],
  );

  return {
    query,
    viewMode,
    setViewMode,
    viewFilter,
    setViewFilter,
    searchTerm,
    setSearchTerm,
    typeFilter,
    setTypeFilter,
    priorityFilter,
    setPriorityFilter,
  };
}

function summaryOf(counts: TaskCountsState): TasksSummary {
  const known = knownCounts(counts);

  if (!known) {
    return counts === "loading" ? "loading" : "unavailable";
  }

  const { by_status, overdue, due_today } = known;

  return {
    notStarted: by_status.not_started,
    inProgress: by_status.in_progress + by_status.waiting,
    completed: by_status.completed,
    overdue,
    dueToday: due_today,
  };
}

function hasNoTasks(counts: TaskCountsState): boolean {
  const known = knownCounts(counts);

  return (
    known !== null &&
    Object.values(known.by_status).every((count) => count === 0)
  );
}

function nearestFirst(
  tasks: readonly Task[],
  task: Task,
  viewMode: ViewMode,
): string[] {
  const isNear = ({ status }: Task) =>
    viewMode === "list" || status === task.status;

  const column = tasks.filter(isNear);
  const index = column.findIndex(({ id }) => id === task.id);
  const elsewhere = tasks.filter((other) => !isNear(other));

  return [
    ...column.slice(index),
    ...column.slice(0, Math.max(index, 0)).reverse(),
    ...elsewhere,
  ].map(({ id }) => id);
}

function useTasksPageController(
  source: ReturnType<typeof useTasks>,
  page: ReturnType<typeof useTasksPageView>,
) {
  const {
    view,
    tasks: displayedTasks,
    counts,
    changing,
    loading,
    error,
    notSetUp,
    markNotSetUp,
    completeTask,
    reopenTask,
    deleteTask,
    changeSeveral,
    moveTask,
    loadMore,
    refresh,
  } = source;

  const {
    query,
    viewMode,
    setViewMode,
    viewFilter,
    setViewFilter,
    searchTerm,
    setSearchTerm,
    typeFilter,
    setTypeFilter,
    priorityFilter,
    setPriorityFilter,
  } = page;

  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const deletionInFlight = React.useRef(false);
  const deletionSucceeded = React.useRef(false);
  const addTaskRef = React.useRef<HTMLButtonElement | null>(null);
  const listViewRef = React.useRef<HTMLButtonElement | null>(null);
  const focusListViewAfterSwitch = React.useRef(false);
  const cancelDeleteRef = React.useRef<HTMLButtonElement | null>(null);
  const deleteReturnFocus = React.useRef<HTMLButtonElement | null>(null);
  const deleteReturnTaskId = React.useRef<string | null>(null);
  const editedTaskId = React.useRef<string | null>(null);

  const editedTask = React.useRef<{
    id: string;
    version: number | undefined;
    nearest: string[];
    saved: boolean;
  } | null>(null);

  const deleteNeighbourIds = React.useRef<string[]>([]);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const boardRef = React.useRef<HTMLDivElement | null>(null);

  const several = useSeveralTasks({
    tasks: displayedTasks,
    list: viewMode === "list" ? JSON.stringify(query) : null,
    changeSeveral,
    addTaskRef,
  });

  const completionFocus = React.useRef<{
    taskId: string;
    status: TaskStatus;
    index: number;
    row: Element | null;
    control: string;
  } | null>(null);

  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const [initialStatus, setInitialStatus] = useState<TaskStatus | undefined>(
    undefined,
  );

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);
  // The deferred note leaves with the board when the list opens, so focus
  // moves to the now-selected List view control instead of the page body.

  const showDeferredInList = useCallback(() => {
    focusListViewAfterSwitch.current = true;
    setViewFilter("deferred");
    setViewMode("list");
  }, [setViewFilter, setViewMode]);

  React.useEffect(() => {
    if (viewMode !== "list" || !focusListViewAfterSwitch.current) {
      return;
    }

    focusListViewAfterSwitch.current = false;
    listViewRef.current?.focus();
  }, [viewMode]);

  const handleComplete = async (task: Task, from: TaskCompletionOrigin) => {
    const index = displayedTasks.findIndex(({ id }) => id === task.id);

    if (viewMode === "list" && index !== -1) {
      completionFocus.current = {
        taskId: task.id,
        status: task.status,
        index,
        row: listRef.current?.children[index] ?? null,
        // The row menu returns focus to its trigger, so the next row's trigger.
        control:
          from === "menu"
            ? '[data-slot="dropdown-menu-trigger"]'
            : '[data-slot="checkbox"]',
      };
    }

    const saved =
      task.status === "completed"
        ? await reopenTask(task.id)
        : await completeTask(task.id);

    if (!saved && completionFocus.current?.taskId === task.id) {
      completionFocus.current = null;
    }

    return saved;
  };

  // A completed or reopened row usually leaves the filtered list and takes the
  // focused control with it; focus the same control in the row now in its place.
  React.useLayoutEffect(() => {
    const pending = completionFocus.current;

    if (!pending) {
      return;
    }

    if (viewMode !== "list") {
      completionFocus.current = null;

      return;
    }

    const stayed = displayedTasks.findIndex(({ id }) => id === pending.taskId);

    if (stayed !== -1 && displayedTasks[stayed]?.status === pending.status) {
      return;
    }

    completionFocus.current = null;
    const active = document.activeElement;

    const focusLost =
      !active ||
      active === document.body ||
      !active.isConnected ||
      // The exiting list stays mounted during its exit animation.
      (stayed === -1 && Boolean(pending.row?.contains(active)));

    if (!focusLost) {
      return;
    }

    const target =
      stayed === -1
        ? Math.min(pending.index, displayedTasks.length - 1)
        : stayed;

    const control =
      target === -1
        ? null
        : listRef.current?.children[target]?.querySelector<HTMLElement>(
            pending.control,
          );

    (control ?? addTaskRef.current)?.focus();
  }, [displayedTasks, viewMode]);

  const firstActionsOf = useCallback(
    (ids: readonly string[]) => {
      const lists = viewMode === "board" ? boardRef : listRef;

      const menus = [
        ...(lists.current?.querySelectorAll<HTMLElement>(
          "[data-task-actions]",
        ) ?? []),
      ];

      for (const id of ids) {
        const menu = menus.find((button) => button.dataset.taskActions === id);

        if (menu && displayedTasks.some((task) => task.id === id)) {
          return menu;
        }
      }

      return null;
    },
    [displayedTasks, viewMode],
  );

  React.useLayoutEffect(() => {
    const edited = editedTask.current;

    if (!edited?.saved) {
      return;
    }

    const shown = displayedTasks.find(({ id }) => id === edited.id);

    if (shown && shown.row_version === edited.version) {
      return;
    }

    edited.saved = false;
    const active = document.activeElement;

    const focusLost =
      !active ||
      active === document.body ||
      (!shown &&
        active instanceof HTMLElement &&
        active.dataset.taskActions === edited.id);

    if (focusLost) {
      (firstActionsOf(edited.nearest) ?? addTaskRef.current)?.focus();
    }
  }, [displayedTasks, firstActionsOf]);

  const handleTaskSaved = (task: Task | null) => {
    const edited = editedTask.current;

    if (edited && (task === null || task.id === edited.id)) {
      edited.saved = true;
    }

    Promise.resolve(refresh()).catch(() => undefined);
  };

  const handleEdit = (task: Task) => {
    editedTaskId.current = task.id;
    editedTask.current = {
      id: task.id,
      version: task.row_version,
      nearest: nearestFirst(displayedTasks, task, viewMode),
      saved: false,
    };
    setEditingTask(task);
    setTaskDialogOpen(true);
  };

  const handleCreateInStatus = (status: TaskStatus) => {
    editedTaskId.current = null;
    setInitialStatus(status);
    setEditingTask(null);
    setTaskDialogOpen(true);
  };

  const handleDeleteClick = (task: Task) => {
    if (deletionInFlight.current) {
      return;
    }

    deletionSucceeded.current = false;
    deleteReturnTaskId.current = task.id;
    deleteNeighbourIds.current = nearestFirst(displayedTasks, task, viewMode);
    setDeleteError(null);
    setTaskToDelete(task);
    setDeleteDialogOpen(true);
  };

  const rememberTaskAction = (event: React.SyntheticEvent<HTMLDivElement>) => {
    if (deleteDialogOpen || !(event.target instanceof Element)) {
      return;
    }

    const button = event.target.closest<HTMLButtonElement>("button");

    if (button && event.currentTarget.contains(button)) {
      deleteReturnFocus.current = button;
    }
  };

  const handleDeleteConfirm = async () => {
    if (
      !notSetUp &&
      !source.unavailable &&
      taskToDelete &&
      !deletionInFlight.current
    ) {
      deletionInFlight.current = true;
      setDeletePending(true);
      setDeleteError(null);

      try {
        const deleted = await deleteTask(taskToDelete);

        if (deleted === true) {
          deletionSucceeded.current = true;
          setDeleteDialogOpen(false);
          setTaskToDelete(null);
        } else if (deleted === false) {
          setDeleteError("Could not delete this task. Please try again.");
        } else if (
          deleted.reason !== "changed" &&
          deleted.reason !== "not_set_up"
        ) {
          setDeleteError(deleted.message);
        } else {
          setDeleteDialogOpen(false);
          setTaskToDelete(null);
        }
      } catch {
        setDeleteError("Could not delete this task. Please try again.");
      }

      deletionInFlight.current = false;
      setDeletePending(false);
    }
  };

  const handleDeleteOpenChange: DeleteTaskDialogProps["onOpenChange"] = (
    open,
    details,
  ) => {
    if (!open && deletionInFlight.current) {
      details.cancel();

      return;
    }

    setDeleteDialogOpen(open);

    if (!open) {
      setTaskToDelete(null);
      setDeleteError(null);
    }
  };

  const clearFilters = () => {
    setSearchTerm("");
    setTypeFilter("all");
    setPriorityFilter("all");
    setViewFilter("active");
  };

  const activeFilterChips = useMemo(() => {
    const chips = [];

    // Deferred has no tab (the board's note opens it), so it shows as a chip.
    if (viewMode === "list" && viewFilter === "deferred") {
      chips.push({
        label: "Deferred only",
        onRemove: () => setViewFilter("active"),
      });
    }

    if (typeFilter !== "all") {
      chips.push({
        label: `Type: ${TASK_TYPE_CONFIG[typeFilter].label}`,
        onRemove: () => setTypeFilter("all"),
      });
    }

    if (priorityFilter !== "all") {
      chips.push({
        label: `Priority: ${PRIORITY_CONFIG[priorityFilter].label}`,
        onRemove: () => setPriorityFilter("all"),
      });
    }

    return chips;
  }, [
    viewMode,
    viewFilter,
    typeFilter,
    priorityFilter,
    setViewFilter,
    setTypeFilter,
    setPriorityFilter,
  ]);

  const editFinalFocus = () => {
    const id = editedTaskId.current;
    editedTaskId.current = null;

    if (id === null) {
      return true;
    }

    return (
      firstActionsOf(editedTask.current?.nearest ?? [id]) ??
      addTaskRef.current ??
      true
    );
  };

  const resolveDeleteFinalFocus = () => {
    if (viewMode === "board") {
      const nearest = deletionSucceeded.current
        ? deleteNeighbourIds.current.filter(
            (id) => id !== deleteReturnTaskId.current,
          )
        : deleteNeighbourIds.current;

      return firstActionsOf(nearest) ?? addTaskRef.current;
    }

    const taskIsVisible = displayedTasks.some(
      (task) => task.id === deleteReturnTaskId.current,
    );

    return !deletionSucceeded.current &&
      !error &&
      taskIsVisible &&
      deleteReturnFocus.current?.isConnected
      ? deleteReturnFocus.current
      : addTaskRef.current;
  };

  return {
    viewMode,
    hasTasks: displayedTasks.length > 0 || !hasNoTasks(counts),
    loading,
    changing,
    listPaging: view?.lanes.list ?? null,
    boardPaging: view?.lanes ?? {},
    deferredCount: view?.deferred ?? 0,
    loadMore,
    refresh,
    addTaskRef,
    listViewRef,
    editingTask,
    initialStatus,
    taskDialogOpen,
    setViewMode,
    setTaskDialogOpen,
    setEditingTask,
    setInitialStatus,
    summary: summaryOf(counts),
    viewFilter,
    setViewFilter,
    showDeferredInList,
    searchTerm,
    typeFilter,
    priorityFilter,
    activeFilterChips,
    setSearchTerm,
    setTypeFilter,
    setPriorityFilter,
    clearFilters,
    error,
    displayedTasks,
    moveTask,
    handleEdit,
    handleComplete,
    handleDeleteClick,
    rememberTaskAction,
    listRef,
    boardRef,
    several,
    editFinalFocus,
    handleTaskSaved,
    handleCreateInStatus,
    deleteDialogOpen,
    taskToDelete,
    deleteError,
    deletePending,
    cancelDeleteRef,
    resolveDeleteFinalFocus,
    handleDeleteOpenChange,
    handleDeleteConfirm,
    notSetUp,
    markNotSetUp,
  };
}

export function TasksPageView({
  source,
  page,
  board = TaskKanbanBoard,
}: {
  source: ReturnType<typeof useTasks>;
  page: ReturnType<typeof useTasksPageView>;
  board?: React.ComponentType<React.ComponentProps<typeof TaskKanbanBoard>>;
}) {
  const searchRef = React.useRef<HTMLInputElement>(null);
  const cancelSeveralRef = React.useRef<HTMLButtonElement>(null);

  const {
    notSetUp,
    viewMode,
    hasTasks,
    loading,
    changing,
    listPaging,
    boardPaging,
    deferredCount,
    loadMore,
    refresh,
    addTaskRef,
    listViewRef,
    editingTask,
    initialStatus,
    taskDialogOpen,
    setViewMode,
    setTaskDialogOpen,
    setEditingTask,
    setInitialStatus,
    summary,
    viewFilter,
    setViewFilter,
    showDeferredInList,
    searchTerm,
    typeFilter,
    priorityFilter,
    activeFilterChips,
    setSearchTerm,
    setTypeFilter,
    setPriorityFilter,
    clearFilters,
    error,
    displayedTasks,
    moveTask,
    handleEdit,
    handleComplete,
    handleDeleteClick,
    rememberTaskAction,
    listRef,
    boardRef,
    several,
    editFinalFocus,
    handleTaskSaved,
    handleCreateInStatus,
    deleteDialogOpen,
    taskToDelete,
    deleteError,
    deletePending,
    cancelDeleteRef,
    resolveDeleteFinalFocus,
    handleDeleteOpenChange,
    handleDeleteConfirm,
    markNotSetUp,
  } = useTasksPageController(source, page);

  const sessionFailure = useSessionReadFailure(
    source.sessionReadFailed,
    "your tasks",
  );

  const unavailable = !notSetUp && source.unavailable;
  const hidesPage = notSetUp || unavailable;

  const [rendered, setRendered] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [inUse, setInUse] = useState(false);

  if (!rendered && !hidesPage) {
    setRendered(true);
  }

  if (!loaded && !notSetUp && !loading) {
    setLoaded(true);
  }

  const replacesPage = notSetUp && (loaded || inUse);

  return (
    <>
      <WorkerRecordStatus notSetUp={notSetUp} quiet={replacesPage} />
      {notSetUp ? (
        <div className="flex flex-col gap-6 pb-20">
          <PageHeader
            title="Tasks"
            description="Calls, emails and thank-yous that keep you close to your partners."
          />
          <WorkerRecordNotSetUp focusOnMount={replacesPage} />
        </div>
      ) : null}
      {unavailable ? (
        <div className="flex flex-col gap-6 pb-20">
          <PageHeader title="Tasks" />
          {sessionFailure ?? (
            <p role="status">Your tasks are unavailable in this account.</p>
          )}
        </div>
      ) : null}
      {rendered ? (
        <div
          hidden={hidesPage}
          onFocusCapture={() => {
            if (!inUse) {
              setInUse(true);
            }
          }}
        >
          <PausedOverlays value={hidesPage}>
            <div className="flex flex-col gap-6 pb-20">
              <PageHeader
                title="Tasks"
                description="Calls, emails and thank-yous that keep you close to your partners."
              >
                <TasksPageActions
                  viewMode={viewMode}
                  loading={loading}
                  refresh={refresh}
                  addTaskRef={addTaskRef}
                  listViewRef={listViewRef}
                  editingTask={editingTask}
                  initialStatus={initialStatus}
                  taskDialogOpen={taskDialogOpen}
                  setViewMode={setViewMode}
                  setTaskDialogOpen={setTaskDialogOpen}
                  setEditingTask={setEditingTask}
                  setInitialStatus={setInitialStatus}
                  onNotSetUp={markNotSetUp}
                  onTaskSaved={handleTaskSaved}
                  editFinalFocus={editFinalFocus}
                  paused={hidesPage || source.sessionPending}
                />
              </PageHeader>
              <div className="flex flex-col gap-6">
                <TasksStatsGrid summary={summary} />

                <TasksFilterBar
                  searchRef={searchRef}
                  viewMode={viewMode}
                  viewFilter={viewFilter}
                  searchTerm={searchTerm}
                  typeFilter={typeFilter}
                  priorityFilter={priorityFilter}
                  activeFilterChips={activeFilterChips}
                  setSearchTerm={setSearchTerm}
                  setViewFilter={setViewFilter}
                  setTypeFilter={setTypeFilter}
                  setPriorityFilter={setPriorityFilter}
                  clearFilters={clearFilters}
                />

                {source.refreshError && !loading && !error ? (
                  <div
                    role="status"
                    className="flex flex-wrap items-center gap-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground"
                  >
                    <AlertCircle
                      aria-hidden="true"
                      className="size-4 shrink-0 text-destructive"
                    />
                    <p className="flex-1">
                      These are your last loaded tasks. They may be out of date.
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        refresh().catch(() => undefined);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : null}

                <TasksContent
                  board={board}
                  hasTasks={hasTasks}
                  hasRefinements={
                    Boolean(searchTerm) ||
                    typeFilter !== "all" ||
                    priorityFilter !== "all"
                  }
                  clearRefinements={() => {
                    setSearchTerm("");
                    setTypeFilter("all");
                    setPriorityFilter("all");
                    searchRef.current?.focus();
                  }}
                  error={error}
                  loading={loading}
                  changing={changing}
                  displayedTasks={displayedTasks}
                  listPaging={listPaging}
                  boardPaging={boardPaging}
                  deferredCount={deferredCount}
                  loadMore={loadMore}
                  viewMode={viewMode}
                  viewFilter={viewFilter}
                  refresh={refresh}
                  moveTask={moveTask}
                  handleEdit={handleEdit}
                  handleComplete={handleComplete}
                  handleDeleteClick={handleDeleteClick}
                  rememberTaskAction={rememberTaskAction}
                  listRef={listRef}
                  boardRef={boardRef}
                  several={several}
                  handleCreateInStatus={handleCreateInStatus}
                  addTaskRef={addTaskRef}
                  setTaskDialogOpen={setTaskDialogOpen}
                  showDeferredInList={showDeferredInList}
                />

                <DeleteTaskDialog
                  deleteDialogOpen={deleteDialogOpen && !hidesPage}
                  title="Delete task"
                  question={deleteConsequence(taskToDelete)}
                  deletingText={`Deleting ${taskToDelete?.title}…`}
                  deleteError={deleteError}
                  deletePending={deletePending}
                  cancelRef={cancelDeleteRef}
                  finalFocus={resolveDeleteFinalFocus}
                  onOpenChange={handleDeleteOpenChange}
                  handleDeleteConfirm={handleDeleteConfirm}
                />
                <DeleteTaskDialog
                  deleteDialogOpen={several.asking && !hidesPage}
                  title={
                    several.asked.tasks.length === 1
                      ? "Delete 1 task"
                      : `Delete ${several.asked.tasks.length} tasks`
                  }
                  question={deleteSeveralQuestion(several.asked)}
                  deletingText="Deleting the selected tasks…"
                  deleteError={null}
                  deletePending={several.running}
                  cancelRef={cancelSeveralRef}
                  finalFocus={() =>
                    several.selectedCount > 0 ? true : several.landing()
                  }
                  onOpenChange={(open, details) => {
                    if (open) {
                      return;
                    }

                    if (several.running) {
                      details.cancel();
                    } else {
                      several.cancelDelete();
                    }
                  }}
                  handleDeleteConfirm={() => several.confirmDelete()}
                />
              </div>
            </div>
          </PausedOverlays>
        </div>
      ) : null}
    </>
  );
}

export default function TasksPage() {
  const page = useTasksPageView();
  const source = useTasks({ query: page.query });

  return <TasksPageView source={source} page={page} />;
}
