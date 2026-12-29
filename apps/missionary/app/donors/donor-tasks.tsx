"use client";

import { knownCounts, openTaskCount } from "@asym/database/missionary-tasks";
import { useDonorTasks } from "@asym/lib/hooks";
import { motion } from "@asym/lib/motion";
import { LoadMoreTasks } from "@asym/missionary/components/load-more-tasks";
import { PausableDropdownMenu } from "@asym/missionary/components/paused-overlays";
import { TaskDialog } from "@asym/missionary/components/task-dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useLoadRetry } from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { format, formatDistanceToNow } from "date-fns";
import {
  CheckCircle2,
  Clock,
  ListTodo,
  MoreHorizontal,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import * as React from "react";

import { TASK_TYPE_CONFIG } from "./donors-model";
import { fadeInUp } from "./donors-page-motion";

import type { Task } from "@asym/lib/hooks/use-tasks";

function makeDisplayDate(value?: string | number | Date): Date {
  return value === undefined
    ? new globalThis.Date()
    : new globalThis.Date(value);
}

const NO_TASKS: Task[] = [];

function sectionTotal(
  shown: number,
  hasMore: boolean,
  counted: number | null,
): number | null {
  return hasMore ? counted : shown;
}

function SectionHeading({
  title,
  total,
}: {
  title: string;
  total: number | null;
}) {
  return (
    <p className="px-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
      {total === null ? title : `${title} (${total})`}
    </p>
  );
}

function ActiveDonorTasks({
  activeTasks,
  total,
  onComplete,
  setEditingTask,
  setTaskDialogOpen,
  requestDelete,
  onRegisterCheckbox,
  onRegisterDeleteAction,
}: {
  activeTasks: Task[];
  total: number | null;
  onComplete: (task: Task) => void;
  setEditingTask: React.Dispatch<React.SetStateAction<Task | null>>;
  setTaskDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  requestDelete: (task: Task, trigger?: HTMLElement) => void;
  onRegisterCheckbox: (taskId: string, element: HTMLElement | null) => void;
  onRegisterDeleteAction: (taskId: string, element: HTMLElement | null) => void;
}) {
  return (
    <div className="space-y-2">
      <SectionHeading title="Active" total={total} />
      {activeTasks.map((task, index) => {
        const typeConfig =
          TASK_TYPE_CONFIG[task.task_type] ?? TASK_TYPE_CONFIG.to_do;

        const Icon = typeConfig.icon;
        const hasDueDate = Boolean(task.due_date);

        const isOverdue =
          hasDueDate &&
          task.due_date !== null &&
          task.due_date !== undefined &&
          makeDisplayDate(task.due_date) < makeDisplayDate();

        const isDueToday =
          hasDueDate &&
          task.due_date !== null &&
          task.due_date !== undefined &&
          makeDisplayDate(task.due_date).toDateString() ===
            makeDisplayDate().toDateString();

        let dueBadgeClass = "border-border bg-muted text-muted-foreground";

        let dueBadgeLabel = task.due_date
          ? format(makeDisplayDate(task.due_date), "MMM d")
          : "";

        if (isOverdue) {
          dueBadgeClass =
            "border-destructive/20 bg-destructive/10 text-destructive";
          dueBadgeLabel = "Overdue";
        } else if (isDueToday) {
          dueBadgeClass = "border-warning/20 bg-warning/10 text-warning";
          dueBadgeLabel = "Due Today";
        }

        return (
          <motion.div
            key={task.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: index * 0.03 }}
            className="group flex items-start gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-border"
          >
            <div className="mt-0.5 press-feedback">
              <Checkbox
                ref={(element) => onRegisterCheckbox(task.id, element)}
                aria-label={`Mark ${task.title} complete`}
                checked={false}
                onCheckedChange={() => onComplete(task)}
              />
            </div>
            <div
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-lg",
                typeConfig.bgColor,
                typeConfig.color,
              )}
            >
              <Icon className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {task.title}
                </p>
                {task.priority === "high" ? (
                  <Badge variant="destructive">High</Badge>
                ) : null}
              </div>
              {task.description ? (
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  {task.description}
                </p>
              ) : null}
              {task.due_date ? (
                <div
                  className={cn(
                    "mt-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold uppercase tracking-wider",
                    dueBadgeClass,
                  )}
                >
                  <Clock className="size-3" />
                  {dueBadgeLabel}
                </div>
              ) : null}
            </div>
            <div className="transition-opacity">
              <PausableDropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`Actions for ${task.title}`}
                  ref={(element) => onRegisterDeleteAction(task.id, element)}
                  render={
                    <Button variant="ghost" size="icon-sm">
                      <MoreHorizontal className="size-4" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      setEditingTask(task);
                      setTaskDialogOpen(true);
                    }}
                  >
                    <Pencil className="mr-2 size-3.5" /> Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onComplete(task)}>
                    <CheckCircle2 className="mr-2 size-3.5" /> Complete
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => requestDelete(task)}
                    variant="destructive"
                  >
                    <X className="mr-2 size-3.5" /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </PausableDropdownMenu>
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}

function CompletedDonorTasks({
  completedTasks,
  total,
  onComplete,
  requestDelete,
  onRegisterCheckbox,
}: {
  completedTasks: Task[];
  total: number | null;
  onComplete: (task: Task) => void;
  requestDelete: (task: Task, trigger?: HTMLElement) => void;
  onRegisterCheckbox: (taskId: string, element: HTMLElement | null) => void;
}) {
  return (
    <div className="space-y-2">
      <SectionHeading title="Completed" total={total} />
      {completedTasks.map((task) => {
        const typeConfig =
          TASK_TYPE_CONFIG[task.task_type] ?? TASK_TYPE_CONFIG.to_do;

        const Icon = typeConfig.icon;

        return (
          <div
            key={task.id}
            className="group flex items-start gap-3 rounded-xl border border-transparent bg-muted/50 p-4"
          >
            <div className="mt-0.5 press-feedback">
              {/* One name in both states: the checked state says it is done,
                  so unchecking is what reopens the task. */}
              <Checkbox
                ref={(element) => onRegisterCheckbox(task.id, element)}
                aria-label={`Mark ${task.title} complete`}
                checked
                onCheckedChange={() => onComplete(task)}
              />
            </div>
            <div
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-lg opacity-50",
                typeConfig.bgColor,
                typeConfig.color,
              )}
            >
              <Icon className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-muted-foreground line-through">
                {task.title}
              </p>
              {task.completed_at ? (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Completed{" "}
                  {formatDistanceToNow(makeDisplayDate(task.completed_at), {
                    addSuffix: true,
                  })}
                </p>
              ) : null}
            </div>
            <div className="transition-opacity">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Delete ${task.title}`}
                onClick={(event) => requestDelete(task, event.currentTarget)}
              >
                <X className="size-4 text-muted-foreground" />
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

type DonorTasksProps = {
  donorId: string;
  donorName: string;
  onNotSetUp?: () => void;
  paused?: boolean;
};

export function DonorTasksView({
  donorId,
  donorName,
  onNotSetUp,
  paused = false,
  source,
}: DonorTasksProps & { source: ReturnType<typeof useDonorTasks> }) {
  const {
    accessRefused,
    open: openTasks,
    completed,
    counts,
    error,
    loadMore,
    loadMoreCompleted,
    loading,
    notSetUp,
    completeTask,
    reopenTask,
    deleteTask,
    refresh,
  } = source;

  React.useEffect(() => {
    if (notSetUp) {
      onNotSetUp?.();
    }
  }, [notSetUp, onNotSetUp]);
  const wasPaused = React.useRef(paused);
  React.useEffect(() => {
    if (wasPaused.current && !paused && notSetUp) {
      Promise.resolve(refresh()).catch(() => undefined);
    }

    wasPaused.current = paused;
  }, [notSetUp, paused, refresh]);
  const [taskDialogOpen, setTaskDialogOpen] = React.useState(false);
  const [editingTask, setEditingTask] = React.useState<Task | null>(null);
  const [taskToDelete, setTaskToDelete] = React.useState<Task | null>(null);
  const [deletePending, setDeletePending] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const deletionInFlight = React.useRef(false);
  const deleteActionRefs = React.useRef(new Map<string, HTMLElement>());
  const checkboxRefs = React.useRef(new Map<string, HTMLElement>());

  const completionFocus = React.useRef<{
    taskId: string;
    wasCompleted: boolean;
    fallbackId: string | null;
  } | null>(null);

  const deleteReturnFocus = React.useRef<HTMLElement | null>(null);
  const cancelDeleteRef = React.useRef<HTMLButtonElement | null>(null);
  const addTaskRef = React.useRef<HTMLButtonElement | null>(null);
  const loadRetryButton = React.useRef<HTMLButtonElement | null>(null);

  const retryTasks = React.useCallback(() => refresh("join"), [refresh]);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: loadRetryButton,
    error,
    loading,
    onRetry: retryTasks,
    landing: () => addTaskRef.current,
  });

  const activeTasks = openTasks?.tasks ?? NO_TASKS;
  const completedTasks = completed?.tasks ?? NO_TASKS;

  const hasLists =
    Boolean(openTasks && completed) &&
    !notSetUp &&
    !source.unavailable &&
    !error;

  if (accessRefused && taskToDelete) {
    setTaskToDelete(null);
  }

  if (accessRefused && editingTask) {
    setTaskDialogOpen(false);
    setEditingTask(null);
  }

  const known = knownCounts(counts);

  const activeTotal = sectionTotal(
    activeTasks.length,
    Boolean(openTasks?.next),
    known && openTaskCount(known),
  );

  const completedTotal = sectionTotal(
    completedTasks.length,
    Boolean(completed?.next),
    known && known.by_status.completed,
  );

  const focusCheckbox = React.useCallback((task: Task) => {
    checkboxRefs.current.get(task.id)?.focus();
  }, []);

  // The row that held focus unmounts as the task changes lists. Follow the
  // task to its checkbox in the new list, unless the user has moved on. Use
  // each request once: Activity re-runs effects when the page is shown again.
  React.useEffect(() => {
    const pending = completionFocus.current;

    if (!pending) {
      return;
    }

    const formerList = pending.wasCompleted ? completedTasks : activeTasks;

    if (formerList.some(({ id }) => id === pending.taskId)) {
      return;
    }

    completionFocus.current = null;
    const current = document.activeElement;

    if (current && current !== document.body && current.isConnected) {
      return;
    }

    const target =
      checkboxRefs.current.get(pending.taskId) ??
      (pending.fallbackId
        ? checkboxRefs.current.get(pending.fallbackId)
        : undefined) ??
      addTaskRef.current;

    target?.focus();
  }, [activeTasks, completedTasks]);

  const handleComplete = async (task: Task) => {
    const index = activeTasks.findIndex(({ id }) => id === task.id);
    const fallback = activeTasks[index + 1] ?? activeTasks[index - 1] ?? null;

    completionFocus.current = {
      taskId: task.id,
      wasCompleted: task.status === "completed",
      fallbackId: fallback?.id ?? null,
    };

    const changed =
      task.status === "completed"
        ? await reopenTask(task.id)
        : await completeTask(task.id);

    if (!changed && completionFocus.current?.taskId === task.id) {
      completionFocus.current = null;
    }
  };

  const triggerComplete = (task: Task) => {
    handleComplete(task).catch(() => undefined);
  };

  const handleTaskSuccess = () => {
    Promise.resolve(refresh()).catch(() => undefined);
    setEditingTask(null);
    setTaskDialogOpen(false);
  };

  const handleRegisterCheckbox = (
    taskId: string,
    element: HTMLElement | null,
  ) => {
    if (element) {
      checkboxRefs.current.set(taskId, element);
    } else {
      checkboxRefs.current.delete(taskId);
    }
  };

  const handleRegisterDeleteAction = (
    taskId: string,
    element: HTMLElement | null,
  ) => {
    if (element) {
      deleteActionRefs.current.set(taskId, element);
    } else {
      deleteActionRefs.current.delete(taskId);
    }
  };

  const requestDelete = (task: Task, trigger?: HTMLElement) => {
    if (deletionInFlight.current) {
      return;
    }

    deleteReturnFocus.current =
      trigger ?? deleteActionRefs.current.get(task.id) ?? null;
    setDeleteError(null);
    setTaskToDelete(task);
  };

  const confirmDelete = () => {
    if (!hasLists || !taskToDelete || deletionInFlight.current) {
      return;
    }

    deletionInFlight.current = true;
    setDeletePending(true);
    setDeleteError(null);

    const runDelete = async (task: Task) => {
      try {
        const deleted = await deleteTask(task);

        if (deleted === true) {
          deleteReturnFocus.current = null;
          setTaskToDelete(null);
        } else if (deleted === false) {
          setDeleteError("Could not delete this task. Please try again.");
        } else if (
          deleted.reason !== "changed" &&
          deleted.reason !== "not_set_up"
        ) {
          setDeleteError(deleted.message);
        } else {
          setTaskToDelete(null);
        }
      } catch {
        setDeleteError("Could not delete this task. Please try again.");
      } finally {
        deletionInFlight.current = false;
        setDeletePending(false);
      }
    };

    runDelete(taskToDelete).catch(() => undefined);
  };

  let tasksBody: React.ReactNode;

  if (loadRetry.error) {
    tasksBody = (
      <div ref={failureView} className="flex flex-wrap items-center gap-2">
        <p
          key={loadRetry.failedRetries}
          role="alert"
          className="text-sm text-destructive"
        >
          Couldn’t load tasks for {donorName}.
        </p>
        <Button
          ref={loadRetryButton}
          type="button"
          variant="outline"
          size="sm"
          disabled={loadRetry.retrying}
          focusableWhenDisabled
          onClick={loadRetry.retry}
        >
          {loadRetry.retrying ? "Trying again…" : "Try again"}
        </Button>
      </div>
    );
  } else if (
    loading &&
    (!hasLists || source.sessionPending || source.changing)
  ) {
    tasksBody = (
      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="flex items-start gap-3 rounded-xl border bg-card p-4"
          >
            <Skeleton className="mt-0.5 size-5 rounded-md" />
            <Skeleton className="size-9 rounded-lg" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  } else if (activeTasks.length === 0 && completedTasks.length === 0) {
    tasksBody = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ListTodo aria-hidden />
          </EmptyMedia>
          <EmptyTitle>
            {(known?.by_status.deferred ?? 0) > 0
              ? "No open tasks"
              : "No tasks yet"}
          </EmptyTitle>
          <EmptyDescription>
            Create a task to track follow-ups with {donorName}.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    tasksBody = (
      <div className="space-y-4">
        {activeTasks.length > 0 ? (
          <ActiveDonorTasks
            activeTasks={activeTasks}
            total={activeTotal}
            onComplete={triggerComplete}
            setEditingTask={setEditingTask}
            setTaskDialogOpen={setTaskDialogOpen}
            requestDelete={requestDelete}
            onRegisterCheckbox={handleRegisterCheckbox}
            onRegisterDeleteAction={handleRegisterDeleteAction}
          />
        ) : null}

        {openTasks ? (
          <LoadMoreTasks
            label="Active"
            paging={openTasks}
            onLoadMore={() => {
              loadMore().catch(() => undefined);
            }}
            focusTask={focusCheckbox}
          />
        ) : null}

        {completedTasks.length > 0 ? (
          <CompletedDonorTasks
            completedTasks={completedTasks}
            total={completedTotal}
            onComplete={triggerComplete}
            requestDelete={requestDelete}
            onRegisterCheckbox={handleRegisterCheckbox}
          />
        ) : null}

        {completed ? (
          <LoadMoreTasks
            label="Completed"
            paging={completed}
            onLoadMore={() => {
              loadMoreCompleted().catch(() => undefined);
            }}
            focusTask={focusCheckbox}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <motion.div
        initial={fadeInUp.initial}
        animate={fadeInUp.animate}
        exit={fadeInUp.exit}
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div>
          <h3 className="text-sm font-semibold text-foreground">Tasks</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Follow-ups and actions for {donorName}
          </p>
        </div>
        <TaskDialog
          task={editingTask}
          defaultDonorId={donorId}
          open={
            taskDialogOpen && !paused && !notSetUp && (!editingTask || hasLists)
          }
          onOpenChange={(opening) => {
            if (opening && loading) {
              return;
            }

            setTaskDialogOpen(opening);

            if (!opening) {
              setEditingTask(null);
            }
          }}
          onSuccess={handleTaskSuccess}
          onNotSetUp={onNotSetUp}
          onOutOfDate={() => {
            Promise.resolve(refresh()).catch(() => undefined);
          }}
          trigger={
            <Button
              ref={addTaskRef}
              size="sm"
              disabled={loading}
              focusableWhenDisabled={loading}
            >
              <Plus data-icon="inline-start" aria-hidden /> Add task
            </Button>
          }
        />
      </motion.div>

      {tasksBody}
      <AlertDialog
        open={taskToDelete !== null && hasLists && !paused}
        onOpenChange={(open, details) => {
          if (open) {
            return;
          }

          if (deletionInFlight.current) {
            details.cancel();

            return;
          }

          setTaskToDelete(null);
        }}
      >
        <AlertDialogContent
          initialFocus={cancelDeleteRef}
          finalFocus={() =>
            !loading && deleteReturnFocus.current?.isConnected
              ? deleteReturnFocus.current
              : addTaskRef.current
          }
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {taskToDelete?.title}?</AlertDialogTitle>
            <AlertDialogDescription>
              This task will be permanently deleted from this partner’s record
              and from Tasks. This can’t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deletePending ? (
            <p
              role="status"
              aria-atomic="true"
              className="text-sm text-muted-foreground"
            >
              Deleting {taskToDelete?.title}…
            </p>
          ) : null}
          {deleteError ? (
            <p role="alert" className="text-sm text-destructive">
              {deleteError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelDeleteRef} disabled={deletePending}>
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deletePending}
              focusableWhenDisabled={deletePending}
              onClick={confirmDelete}
            >
              {deletePending ? "Deleting…" : "Delete task"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function DonorTasks(props: DonorTasksProps) {
  const source = useDonorTasks({
    donorId: props.donorId,
    askAgain: !props.paused,
  });

  return <DonorTasksView {...props} source={source} />;
}
