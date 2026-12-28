"use client";

import { useReducedMotion } from "@asym/lib/motion";
import { DURATION_STANDARD, EASE_OUT_SOFT } from "@asym/lib/motion-presets";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";
import { CollisionPriority } from "@dnd-kit/abstract";
import {
  Accessibility,
  Feedback,
  PointerActivationConstraints,
} from "@dnd-kit/dom";
import { OptimisticSortingPlugin } from "@dnd-kit/dom/sortable";
import { move } from "@dnd-kit/helpers";
import {
  DragDropProvider,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
} from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import {
  GripVertical,
  Plus,
  Calendar,
  CheckCircle2,
  Clock,
  AlertCircle,
  PauseCircle,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { LoadMoreTasks } from "./load-more-tasks";
import { MoveTaskDialog } from "./move-task-dialog";
import { TaskActionsMenu } from "./task-actions-menu";

import type { TaskPaging } from "./load-more-tasks";
import type { MoveChoice, MoveOutcome } from "./move-task-dialog";
import type { Task, TaskStatus } from "../types";
import type { TaskRefusal } from "@asym/lib/hooks/use-tasks";
import type { Plugins } from "@dnd-kit/abstract";
import type { SortableTransition } from "@dnd-kit/dom/sortable";
import type {
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
} from "@dnd-kit/react";

const DRAG_TRANSITION: SortableTransition = {
  duration: DURATION_STANDARD * 1000,
  easing: `cubic-bezier(${EASE_OUT_SOFT.join(",")})`,
};

const DRAG_SENSORS = [
  PointerSensor.configure({
    activationConstraints: [
      new PointerActivationConstraints.Distance({ value: 8 }),
    ],
  }),
  KeyboardSensor,
];

type Columns = Record<TaskStatus, Task[]>;

type ColumnPaging = Omit<TaskPaging, "tasks"> & { total: number | null };

export type BoardPaging = Partial<Record<TaskStatus, ColumnPaging>>;

type BoardAnnouncements = {
  dragstart: (event: DragStartEvent) => string | undefined;
  dragover: (event: DragOverEvent) => string | undefined;
  dragend: (event: DragEndEvent) => string | undefined;
};

const SCREEN_READER_INSTRUCTIONS = {
  draggable:
    "To pick up a task, press Space or Enter. While dragging, use the up and down arrow keys to change its position in a column and the left and right arrow keys to move it to another column. Press Space or Enter again to drop it, or press Escape to cancel.",
};

// The plugin announces before the board's own dragover handler runs; both
// apply the same move once, whichever runs first.
const movedByEvent = new WeakMap<DragOverEvent, Columns>();

function moveOnce(columns: Columns, event: DragOverEvent): Columns {
  let next = movedByEvent.get(event);

  if (!next) {
    next = move(columns, event);
    movedByEvent.set(event, next);
  }

  return next;
}

type DragItemId = NonNullable<DragStartEvent["operation"]["source"]>["id"];

function isStringDragId(id: DragItemId | undefined): id is string {
  return typeof id === "string";
}

function columnTotal(
  status: TaskStatus,
  shown: Columns,
  committed: Columns,
  paging: BoardPaging,
): number {
  const total = paging[status]?.total ?? committed[status].length;

  return total + shown[status].length - committed[status].length;
}

function boardAnnouncements(
  view: () => {
    tasks: Task[];
    committed: Columns;
    draft: Columns | null;
    paging: BoardPaging;
  },
): BoardAnnouncements {
  const titleOf = (id: DragItemId | undefined) =>
    view().tasks.find((task) => task.id === id)?.title;

  const placeOf = (columns: Columns, id: DragItemId | undefined) => {
    for (const column of COLUMNS) {
      const list = columns[column.id];
      const index = list.findIndex((task) => task.id === id);

      if (index !== -1) {
        const { committed, paging } = view();
        const total = columnTotal(column.id, columns, committed, paging);

        return `${column.label}, position ${index + 1} of ${total}`;
      }
    }

    return null;
  };

  return {
    dragstart({ operation: { source } }) {
      const { committed, draft } = view();
      const title = titleOf(source?.id);
      const place = placeOf(draft ?? committed, source?.id);

      return title && place ? `Picked up ${title}. ${place}.` : undefined;
    },
    dragover(event) {
      const { source, target } = event.operation;
      const { draft } = view();

      let announcement: string | undefined;

      if (source && target && source.id !== target.id && draft) {
        const title = titleOf(source.id);
        const place = placeOf(moveOnce(draft, event), source.id);

        if (title && place) {
          announcement = `${title} is in ${place}.`;
        }
      }

      return announcement;
    },
    dragend({ operation: { source, target }, canceled }) {
      const { committed, draft } = view();
      const title = titleOf(source?.id);

      if (canceled || !target) {
        const place = placeOf(committed, source?.id);

        return title && place
          ? `Move cancelled. ${title} returned to ${place}.`
          : undefined;
      }

      const place = placeOf(draft ?? committed, source?.id);

      return title && place ? `Dropped ${title} in ${place}.` : undefined;
    },
  };
}

// dnd-kit's default announcements read out raw ids; these name the task,
// its column and its position. Options must keep one identity per board, or
// the provider rebuilds the plugin (and its live region) on every render.
const boardPlugins =
  (announcements: BoardAnnouncements) =>
  (defaults: Plugins): Plugins =>
    defaults.map((plugin) => {
      if (plugin === Feedback) {
        return Feedback.configure({ keyboardTransition: null });
      }

      if (plugin === Accessibility) {
        return Accessibility.configure({
          announcements,
          screenReaderInstructions: SCREEN_READER_INSTRUCTIONS,
        });
      }

      return plugin;
    });

function createBoardDragSession(
  initialTasks: Task[],
  initialColumns: Columns,
  initialPaging: BoardPaging,
) {
  let tasks = initialTasks;
  let committed = initialColumns;
  let paging = initialPaging;
  let draft: Columns | null = null;

  const read = () => ({ tasks, committed, draft, paging });

  return {
    plugins: boardPlugins(boardAnnouncements(read)),
    read,
    commit(nextTasks: Task[], nextColumns: Columns, nextPaging: BoardPaging) {
      tasks = nextTasks;
      committed = nextColumns;
      paging = nextPaging;
    },
    preview(next: Columns | null) {
      draft = next;
    },
  };
}

// React owns these controlled lists; the default plugin also reparents DOM nodes.
const controlledSortablePlugins = (defaults: Plugins): Plugins =>
  defaults.filter((plugin) => plugin !== OptimisticSortingPlugin);

const SHORT_DAY = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

export interface TaskDueState {
  label: string;
  overdue: boolean;
}

/**
 * How a task's due date reads on the board. Dates are calendar days, so they
 * compare as YYYY-MM-DD strings in local time. Finished tasks are never late.
 */
export function taskDueState(
  dueDate: string,
  status: string,
  today: Date = new Date(),
): TaskDueState {
  const day = dueDate.slice(0, 10);
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const pretty = SHORT_DAY.format(new Date(year, month - 1, date));
  const open = status !== "completed" && status !== "deferred";

  if (open && day < todayKey) {
    return { label: `Overdue · ${pretty}`, overdue: true };
  }

  if (open && day === todayKey) {
    return { label: "Due today", overdue: false };
  }

  return { label: `Due ${pretty}`, overdue: false };
}

const COLUMNS: {
  id: TaskStatus;
  label: string;
  icon: React.ElementType;
  color: string;
}[] = [
  {
    id: "not_started",
    label: "To do",
    icon: Clock,
    color: "text-muted-foreground bg-muted",
  },
  {
    id: "in_progress",
    label: "In progress",
    icon: AlertCircle,
    color: "text-info bg-info/10",
  },
  {
    id: "waiting",
    label: "Waiting",
    icon: PauseCircle,
    color: "text-warning bg-warning/10",
  },
  {
    id: "completed",
    label: "Done",
    icon: CheckCircle2,
    color: "text-success bg-success/10",
  },
];

interface KanbanCardProps {
  task: Task;
  isOverlay?: boolean;
  handleRef?: React.Ref<HTMLButtonElement>;
  completeRef?: React.Ref<HTMLButtonElement>;
  menuRef?: React.Ref<HTMLButtonElement>;
  onMove?: (task: Task) => void;
  onEdit?: (task: Task) => void;
  onComplete?: (task: Task) => void;
  onDelete?: (task: Task) => void;
}

function DueBadge({
  dueDate,
  status,
}: {
  dueDate: string;
  status: TaskStatus;
}) {
  const due = taskDueState(dueDate, status);

  return (
    <Badge variant={due.overdue ? "destructive-subtle" : "outline"}>
      <Calendar data-icon="inline-start" aria-hidden />
      {due.label}
    </Badge>
  );
}

function KanbanCard({
  task,
  isOverlay,
  handleRef,
  completeRef,
  menuRef,
  onEdit,
  onMove,
  onComplete,
  onDelete,
}: KanbanCardProps) {
  return (
    <div data-drag-overlay={isOverlay}>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              ref={handleRef}
              disabled={isOverlay}
              aria-label={`Move ${task.title}`}
            >
              <GripVertical className="size-4" />
            </Button>
            <div className="min-w-0 flex-1">
              <h4
                className={cn(
                  "text-sm font-semibold leading-snug text-pretty",
                  task.status === "completed" &&
                    "text-muted-foreground line-through",
                )}
              >
                {task.title}
              </h4>
            </div>
            <TaskActionsMenu
              task={task}
              triggerRef={menuRef}
              onEdit={() => onEdit?.(task)}
              onMove={() => onMove?.(task)}
              onComplete={() => onComplete?.(task)}
              onDelete={() => onDelete?.(task)}
            />
          </div>

          {task.description && (
            <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed font-medium">
              {task.description}
            </p>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            {task.priority !== "none" && (
              <Badge
                variant={task.priority === "high" ? "destructive" : "secondary"}
              >
                {task.priority.charAt(0).toUpperCase() + task.priority.slice(1)}
              </Badge>
            )}
            {task.due_date ? (
              <DueBadge dueDate={task.due_date} status={task.status} />
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
            {/* Long partner names take up to two lines rather than cutting
                off after one, and the action keeps its full label beside them. */}
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {task.donor && (
                <>
                  <Avatar className="size-5">
                    <AvatarImage src={task.donor.avatar_url ?? undefined} />
                    <AvatarFallback>{task.donor.name[0]}</AvatarFallback>
                  </Avatar>
                  <span
                    title={task.donor.name}
                    className="line-clamp-2 min-w-0 text-xs font-medium text-pretty wrap-break-word text-muted-foreground"
                  >
                    {task.donor.name}
                  </span>
                </>
              )}
            </div>

            {/* Completing a finished task reopens it, so it says so. */}
            <Button
              ref={completeRef}
              variant="ghost"
              size="xs"
              onClick={() => onComplete?.(task)}
              aria-label={
                task.status === "completed"
                  ? `Reopen: ${task.title}`
                  : `Mark done: ${task.title}`
              }
            >
              {task.status === "completed" ? "Reopen" : "Mark done"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function SortableKanbanCard({
  task,
  index,
  group,
  transition,
  registerHandle,
  registerCompleteButton,
  registerMenuButton,
  onEdit,
  onMove,
  onComplete,
  onDelete,
}: KanbanCardProps & {
  index: number;
  group: TaskStatus;
  transition: SortableTransition | null;
  registerHandle: (taskId: string, element: HTMLButtonElement | null) => void;
  registerCompleteButton: (
    taskId: string,
    element: HTMLButtonElement | null,
  ) => void;
  registerMenuButton: (
    taskId: string,
    element: HTMLButtonElement | null,
  ) => void;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id: task.id,
    index,
    group,
    type: "task",
    accept: "task",
    transition,
    plugins: controlledSortablePlugins,
  });

  const setHandle = React.useCallback(
    (element: HTMLButtonElement | null) => {
      handleRef(element);
      registerHandle(task.id, element);
    },
    [handleRef, registerHandle, task.id],
  );

  const setCompleteButton = React.useCallback(
    (element: HTMLButtonElement | null) =>
      registerCompleteButton(task.id, element),
    [registerCompleteButton, task.id],
  );

  const setMenuButton = React.useCallback(
    (element: HTMLButtonElement | null) => registerMenuButton(task.id, element),
    [registerMenuButton, task.id],
  );

  return (
    <div
      ref={ref}
      className={cn("group select-none", isDragging && "opacity-50")}
    >
      <KanbanCard
        task={task}
        handleRef={setHandle}
        completeRef={setCompleteButton}
        menuRef={setMenuButton}
        onEdit={onEdit}
        onMove={onMove}
        onComplete={onComplete}
        onDelete={onDelete}
      />
    </div>
  );
}

interface KanbanColumnProps {
  id: TaskStatus;
  title: string;
  icon: React.ElementType;
  color: string;
  tasks: Task[];
  total: number;
  paging: TaskPaging;
  onLoadMore: () => void;
  focusTask: (task: Task) => void;
  transition: SortableTransition | null;
  registerHandle: (taskId: string, element: HTMLButtonElement | null) => void;
  registerCompleteButton: (
    taskId: string,
    element: HTMLButtonElement | null,
  ) => void;
  registerMenuButton: (
    taskId: string,
    element: HTMLButtonElement | null,
  ) => void;
  onEditTask: (task: Task) => void;
  onMoveTask: (task: Task) => void;
  onCompleteTask: (task: Task) => void;
  onDeleteTask: (task: Task) => void;
  onCreateTask?: (status: TaskStatus) => void;
}

function KanbanColumn({
  id,
  title,
  icon: Icon,
  color,
  tasks,
  total,
  paging,
  onLoadMore,
  focusTask,
  transition,
  registerHandle,
  registerCompleteButton,
  registerMenuButton,
  onEditTask,
  onMoveTask,
  onCompleteTask,
  onDeleteTask,
  onCreateTask,
}: KanbanColumnProps) {
  const { ref } = useDroppable({
    id,
    accept: "task",
    collisionPriority: CollisionPriority.Low,
  });

  return (
    <section
      aria-label={title}
      // From xl the four columns share the width so Done is not clipped at
      // laptop widths; narrower screens keep fixed columns and scroll.
      className="flex h-full w-80 max-w-full shrink-0 flex-col xl:w-auto xl:min-w-52 xl:flex-1"
    >
      <div className="flex items-center justify-between mb-4 px-2">
        <div className="flex items-center gap-2">
          <div className={cn("p-2 rounded-xl", color)}>
            <Icon className="size-4" />
          </div>
          <h3
            aria-label={`${title} ${total}`}
            className="text-sm font-semibold text-foreground"
          >
            {title}
            <span className="ml-2 text-muted-foreground font-semibold">
              {total}
            </span>
          </h3>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Add task to ${title}`}
          onClick={() => onCreateTask?.(id)}
        >
          <Plus className="size-4 text-muted-foreground" />
        </Button>
      </div>

      <div
        ref={ref}
        className="group flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border bg-muted/30 p-2"
      >
        {tasks.map((task, index) => (
          <SortableKanbanCard
            key={task.id}
            task={task}
            index={index}
            group={id}
            transition={transition}
            registerHandle={registerHandle}
            registerCompleteButton={registerCompleteButton}
            registerMenuButton={registerMenuButton}
            onEdit={onEditTask}
            onMove={onMoveTask}
            onComplete={onCompleteTask}
            onDelete={onDeleteTask}
          />
        ))}
        {tasks.length === 0 && (
          <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
            Drop tasks here
          </div>
        )}
        <LoadMoreTasks
          paging={paging}
          onLoadMore={onLoadMore}
          focusTask={focusTask}
          label={title}
        />
      </div>
    </section>
  );
}

const NO_PAGING: BoardPaging = {};

const MOVE_FAILED_MESSAGE = "Task move failed. Please try again.";

const MOVE_CHANGED_MESSAGE =
  "This task was changed in the meantime. It was not moved.";

interface TaskKanbanBoardProps {
  tasks: Task[];
  paging?: BoardPaging;
  onLoadMore?: (status: TaskStatus) => void;
  onMoveTask: (
    taskId: string,
    newStatus: TaskStatus,
    newIndex: number,
  ) => Promise<boolean | TaskRefusal>;
  onEditTask: (task: Task) => void;
  onCompleteTask: ((task: Task) => void) | ((task: Task) => Promise<boolean>);
  onDeleteTask: (task: Task) => void;
  onCreateTask?: (status: TaskStatus) => void;
  emptyFocusRef?: React.RefObject<HTMLElement | null>;
}

function logTaskMoveError(cause: unknown) {
  console.error("Failed to move task:", cause);
}

function logTaskCompleteError(cause: unknown) {
  console.error("Failed to complete task:", cause);
}

export function TaskKanbanBoard({
  tasks,
  paging = NO_PAGING,
  onLoadMore,
  onMoveTask,
  onEditTask,
  onCompleteTask,
  onDeleteTask,
  onCreateTask,
  emptyFocusRef,
}: TaskKanbanBoardProps) {
  const reducedMotion = useReducedMotion();
  const [keyboardInteraction, setKeyboardInteraction] = React.useState(false);
  const moveErrorToastId = React.useRef<string | number | undefined>(undefined);

  const [draftTasks, setDraftTasks] = React.useState<Record<
    TaskStatus,
    Task[]
  > | null>(null);

  const dragHandles = React.useRef(new Map<string, HTMLButtonElement>());
  const keyboardSourceId = React.useRef<string | null>(null);
  const restoreFocusId = React.useRef<string | null>(null);

  const movedFocus = React.useRef<{
    taskId: string;
    status: TaskStatus;
  } | null>(null);

  const completeButtons = React.useRef(new Map<string, HTMLButtonElement>());

  const menuButtons = React.useRef(new Map<string, HTMLButtonElement>());
  const [moveOpen, setMoveOpen] = React.useState(false);
  const [moveTaskId, setMoveTaskId] = React.useState<string | null>(null);
  const moveSpot = React.useRef<MoveChoice | null>(null);
  const leavingCard = React.useRef<string | null>(null);

  const completionFocus = React.useRef<{
    taskId: string;
    status: TaskStatus;
  } | null>(null);

  const registerHandle = React.useCallback(
    (taskId: string, element: HTMLButtonElement | null) => {
      if (element) {
        dragHandles.current.set(taskId, element);
      } else {
        dragHandles.current.delete(taskId);
      }
    },
    [],
  );

  const registerCompleteButton = React.useCallback(
    (taskId: string, element: HTMLButtonElement | null) => {
      if (element) {
        completeButtons.current.set(taskId, element);
      } else {
        completeButtons.current.delete(taskId);
      }
    },
    [],
  );

  const registerMenuButton = React.useCallback(
    (taskId: string, element: HTMLButtonElement | null) => {
      if (element) {
        menuButtons.current.set(taskId, element);
      } else {
        menuButtons.current.delete(taskId);
      }
    },
    [],
  );

  const transition =
    reducedMotion || keyboardInteraction ? null : DRAG_TRANSITION;

  const tasksByStatus = React.useMemo(() => {
    const grouped: Record<TaskStatus, Task[]> = {
      not_started: [],
      in_progress: [],
      waiting: [],
      completed: [],
      deferred: [],
    };

    for (const task of tasks) {
      // An unexpected status has no column; skip it rather than crash the
      // page (the API normalises known legacy values on read).
      grouped[task.status]?.push(task);
    }

    return grouped;
  }, [tasks]);

  const [drag] = React.useState(() =>
    createBoardDragSession(tasks, tasksByStatus, paging),
  );

  React.useLayoutEffect(() => {
    drag.commit(tasks, tasksByStatus, paging);
  }, [drag, paging, tasks, tasksByStatus]);

  function showDraft(next: Columns | null) {
    drag.preview(next);
    setDraftTasks(next);
  }

  // Done and reopened cards change column, so React remounts them and the
  // focused button goes with them; focus the same button on the moved card.
  React.useLayoutEffect(() => {
    const pending = completionFocus.current;

    if (!pending) {
      return;
    }

    const task = tasks.find((candidate) => candidate.id === pending.taskId);

    if (task?.status === pending.status) {
      return;
    }

    completionFocus.current = null;
    const active = document.activeElement;

    if (active && active !== document.body && active.isConnected) {
      return;
    }

    (
      completeButtons.current.get(pending.taskId) ??
      dragHandles.current.get(pending.taskId)
    )?.focus();
  }, [tasks]);

  // dnd-kit runs onDragEnd in a transition, so a saved move can reach `tasks`
  // after the preview is cleared and remount the card in its new column once
  // more; focus its handle there if that took focus away.
  React.useLayoutEffect(() => {
    const pending = movedFocus.current;

    if (!pending) {
      return;
    }

    const task = tasks.find((candidate) => candidate.id === pending.taskId);

    if (task && task.status !== pending.status) {
      return;
    }

    movedFocus.current = null;
    const active = document.activeElement;

    if (active && active !== document.body && active.isConnected) {
      return;
    }

    dragHandles.current.get(pending.taskId)?.focus();
  }, [tasks]);

  const focusHandle = React.useCallback((task: Task) => {
    dragHandles.current.get(task.id)?.focus();
  }, []);

  async function completeTask(task: Task) {
    completionFocus.current = { taskId: task.id, status: task.status };

    const forget = () => {
      if (completionFocus.current?.taskId === task.id) {
        completionFocus.current = null;
      }
    };

    try {
      if ((await onCompleteTask(task)) === false) {
        forget();
      }
    } catch (error) {
      forget();
      throw error;
    }
  }

  const nearestLeft = React.useCallback((): HTMLElement | null => {
    const { status, index } = moveSpot.current ?? {
      status: "not_started",
      index: 0,
    };

    const leavingId = leavingCard.current;

    const remaining = (id: TaskStatus) =>
      tasksByStatus[id].filter((task) => task.id !== leavingId);

    const column = remaining(status);

    const nearest =
      column[Math.min(index, column.length - 1)] ??
      COLUMNS.flatMap(({ id }) => remaining(id))[0];

    return (
      (nearest && menuButtons.current.get(nearest.id)) ??
      emptyFocusRef?.current ??
      null
    );
  }, [emptyFocusRef, tasksByStatus]);

  React.useLayoutEffect(() => {
    const id = leavingCard.current;

    if (id === null || tasks.some((task) => task.id === id)) {
      return;
    }

    leavingCard.current = null;

    if (document.activeElement === document.body) {
      nearestLeft()?.focus();
    }
  }, [nearestLeft, tasks]);

  const taskToMove = tasks.find(({ id }) => id === moveTaskId) ?? null;

  if (moveOpen && !taskToMove) {
    setMoveOpen(false);
  }

  const getTasksForStatus = React.useCallback(
    (status: TaskStatus) => (draftTasks ?? tasksByStatus)[status] ?? [],
    [draftTasks, tasksByStatus],
  );

  React.useLayoutEffect(() => {
    if (draftTasks !== null || !restoreFocusId.current) {
      return;
    }

    const id = restoreFocusId.current;
    restoreFocusId.current = null;
    const handle = dragHandles.current.get(id);

    if (
      document.activeElement === document.body ||
      document.activeElement === handle
    ) {
      handle?.focus();
    }
  }, [draftTasks]);

  function resetDraft() {
    const sourceId = keyboardSourceId.current;
    const focused = document.activeElement;
    restoreFocusId.current =
      sourceId &&
      (focused === document.body ||
        focused === dragHandles.current.get(sourceId))
        ? sourceId
        : null;
    keyboardSourceId.current = null;
    showDraft(null);
  }

  function handleDragOver(event: DragOverEvent) {
    const { draft } = drag.read();

    if (!draft || !event.operation.source || !event.operation.target) {
      return;
    }

    showDraft(moveOnce(draft, event));
  }

  function dismissMoveError() {
    if (moveErrorToastId.current !== undefined) {
      toast.dismiss(moveErrorToastId.current);
      moveErrorToastId.current = undefined;
    }
  }

  function reportMoveError(message = MOVE_FAILED_MESSAGE) {
    dismissMoveError();
    moveErrorToastId.current = toast.error(message);
  }

  function reportMoveRefusal({ reason, message }: TaskRefusal) {
    if (reason !== "not_set_up") {
      reportMoveError(reason === "changed" ? MOVE_CHANGED_MESSAGE : message);
    }
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { source, target } = event.operation;

    if (event.canceled || !source || !target || !isSortable(source)) {
      resetDraft();

      return;
    }

    const activeId = source.id;
    const activeTask = tasks.find((task) => task.id === activeId);
    const { draft } = drag.read();

    const status = COLUMNS.find((column) =>
      draft?.[column.id].some((task) => task.id === activeId),
    )?.id;

    if (!isStringDragId(activeId) || !activeTask || !draft || !status) {
      resetDraft();

      return;
    }

    const index = draft[status].findIndex((task) => task.id === activeId);

    const originalIndex = tasksByStatus[activeTask.status].findIndex(
      (task) => task.id === activeId,
    );

    if (status === activeTask.status && index === originalIndex) {
      resetDraft();

      return;
    }

    const pending = event.suspend();

    try {
      const moved = await onMoveTask(activeId, status, index);

      if (moved === false) {
        reportMoveError();
      } else if (moved !== true) {
        reportMoveRefusal(moved);
      } else if (
        keyboardSourceId.current === activeId &&
        drag.read().tasks.find((task) => task.id === activeId)?.status !==
          status
      ) {
        movedFocus.current = { taskId: activeId, status };
      }
    } catch {
      reportMoveError();
    } finally {
      resetDraft();
      pending.resume();
    }
  }

  function openMove(task: Task) {
    leavingCard.current = null;
    moveSpot.current = {
      status: task.status,
      index: tasksByStatus[task.status].findIndex(({ id }) => id === task.id),
    };
    setMoveTaskId(task.id);
    setMoveOpen(true);
  }

  async function moveFromMenu(
    task: Task,
    { status, index }: MoveChoice,
  ): Promise<MoveOutcome> {
    let moved: Awaited<ReturnType<typeof onMoveTask>>;

    try {
      moved = await onMoveTask(task.id, status, index);
    } catch (error) {
      logTaskMoveError(error);
      moved = false;
    }

    if (moved === false) {
      return { kind: "not_moved", message: MOVE_FAILED_MESSAGE };
    }

    if (moved === true) {
      const { committed, paging: pages } = drag.read();
      const others = committed[status].filter(({ id }) => id !== task.id);
      const counted = pages[status]?.total ?? committed[status].length;
      const total = Math.max(counted, others.length + 1);
      const label = COLUMNS.find(({ id }) => id === status)?.label;

      moveSpot.current = { status, index };
      setMoveOpen(false);

      return {
        kind: "moved",
        message: `Moved ${task.title} to ${label}, position ${index + 1} of ${total}.`,
      };
    }

    if (moved.reason === "failed") {
      return { kind: "not_moved", message: moved.message };
    }

    const leaves =
      moved.reason === "gone" ||
      (moved.newest !== undefined &&
        !COLUMNS.some(({ id }) => id === moved.newest?.status));

    if (moved.reason === "changed" && !leaves) {
      return {
        kind: "not_moved",
        message: `${MOVE_CHANGED_MESSAGE} You can move it again from where it is now.`,
      };
    }

    leavingCard.current = leaves ? task.id : null;
    setMoveOpen(false);
    reportMoveRefusal(moved);

    return { kind: "closed" };
  }

  function moveFinalFocus(): HTMLElement | null {
    const leaving = moveTaskId !== null && leavingCard.current === moveTaskId;

    return (
      (!leaving && moveTaskId
        ? menuButtons.current.get(moveTaskId)
        : undefined) ?? nearestLeft()
    );
  }

  function onBoardDragEnd(event: DragEndEvent) {
    handleDragEnd(event).catch(logTaskMoveError);
  }

  function handleCompleteTask(task: Task) {
    completeTask(task).catch(logTaskCompleteError);
  }

  return (
    <DragDropProvider
      sensors={DRAG_SENSORS}
      plugins={drag.plugins}
      onDragStart={(event) => {
        dismissMoveError();

        const keyboard = event.nativeEvent instanceof KeyboardEvent;
        movedFocus.current = null;
        setKeyboardInteraction(keyboard);
        const sourceId = event.operation.source?.id;
        keyboardSourceId.current =
          keyboard && isStringDragId(sourceId) ? sourceId : null;
        showDraft(tasksByStatus);
      }}
      onDragOver={handleDragOver}
      onDragEnd={onBoardDragEnd}
    >
      <div className="task-board-height flex min-h-125 items-start gap-4 overflow-x-auto pb-4">
        {COLUMNS.map((column) => (
          <KanbanColumn
            key={column.id}
            id={column.id}
            title={column.label}
            icon={column.icon}
            color={column.color}
            tasks={getTasksForStatus(column.id)}
            total={columnTotal(
              column.id,
              draftTasks ?? tasksByStatus,
              tasksByStatus,
              paging,
            )}
            paging={{
              tasks: tasksByStatus[column.id],
              next: paging[column.id]?.next ?? null,
              more: paging[column.id]?.more ?? "idle",
            }}
            onLoadMore={() => onLoadMore?.(column.id)}
            focusTask={focusHandle}
            transition={transition}
            registerHandle={registerHandle}
            registerCompleteButton={registerCompleteButton}
            registerMenuButton={registerMenuButton}
            onEditTask={onEditTask}
            onMoveTask={openMove}
            onCompleteTask={handleCompleteTask}
            onDeleteTask={onDeleteTask}
            onCreateTask={onCreateTask}
          />
        ))}
      </div>

      <DragOverlay dropAnimation={transition}>
        {(source) => {
          const task = tasks.find((candidate) => candidate.id === source.id);

          return task ? (
            <div
              inert
              aria-hidden="true"
              className={cn("w-full", transition && "rotate-2 scale-105")}
            >
              <KanbanCard task={task} isOverlay />
            </div>
          ) : null;
        }}
      </DragOverlay>

      <MoveTaskDialog
        open={moveOpen}
        onOpenChange={setMoveOpen}
        task={taskToMove}
        columns={COLUMNS.map(({ id, label }) => ({
          id,
          label,
          tasks: tasksByStatus[id],
          hasMore: Boolean(paging[id]?.next),
        }))}
        onMove={moveFromMenu}
        finalFocus={moveFinalFocus}
      />
    </DragDropProvider>
  );
}
