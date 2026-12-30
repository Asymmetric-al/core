"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import { Separator } from "@asym/ui/components/shadcn/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { cn } from "@asym/ui/lib/utils";
import { format } from "date-fns";
import {
  Calendar,
  CheckCircle2,
  Circle,
  User,
  FileText,
  StickyNote,
  Clock,
  Trash2,
  Edit2,
} from "lucide-react";
import * as React from "react";

import {
  TASK_TYPE_CONFIG,
  PRIORITY_CONFIG,
  STATUS_CONFIG,
} from "./task-config";

import type { Task, TaskPriority, TaskStatus } from "../../types";

function makeDisplayDate(value?: string | number | Date): Date {
  return value === undefined
    ? new globalThis.Date()
    : new globalThis.Date(value);
}

interface TaskDetailsSheetProps {
  task: Task | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStatusChange: (task: Task) => void;
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
}

type TaskTypeVisual = (typeof TASK_TYPE_CONFIG)[keyof typeof TASK_TYPE_CONFIG];

type TaskPriorityVisual =
  (typeof PRIORITY_CONFIG)[keyof typeof PRIORITY_CONFIG];

const statusBadgeVariants = {
  not_started: "secondary",
  in_progress: "info",
  waiting: "warning",
  completed: "success",
  deferred: "outline",
} satisfies Record<TaskStatus, React.ComponentProps<typeof Badge>["variant"]>;

function taskPriorityDotClass(priority: TaskPriority): string {
  switch (priority) {
    case "high": {
      return "bg-destructive";
    }

    case "medium": {
      return "bg-warning";
    }

    case "low": {
      return "bg-info";
    }

    case "none": {
      return "bg-muted-foreground";
    }

    default: {
      const exhaustive: never = priority;

      return exhaustive;
    }
  }
}

function TaskDetailsSheetHeader({
  task,
  isCompleted,
  typeConfig,
  onStatusChange,
  onEdit,
  onDelete,
}: {
  task: Task;
  isCompleted: boolean;
  typeConfig: TaskTypeVisual;
  onStatusChange: (task: Task) => void;
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
}) {
  return (
    <SheetHeader className="p-4 sm:p-6 pb-4 shrink-0">
      <div className="flex items-start gap-3">
        <div className="size-10 rounded-xl flex items-center justify-center shrink-0 bg-muted text-foreground">
          <typeConfig.icon className="size-5" />
        </div>
        <div className="flex-1 min-w-0 pr-8">
          <p className="text-xs font-medium text-muted-foreground mb-1">
            {typeConfig.label}
          </p>
          <SheetTitle className="text-base sm:text-lg leading-tight line-clamp-2">
            {task.title}
          </SheetTitle>
        </div>
      </div>

      <div className="flex items-center gap-2 mt-4 flex-wrap">
        <Button onClick={() => onStatusChange(task)}>
          {isCompleted ? (
            <>
              <CheckCircle2 /> Completed
            </>
          ) : (
            <>
              <Circle /> Mark done
            </>
          )}
        </Button>

        <Button variant="outline" onClick={() => onEdit(task)}>
          <Edit2 /> Edit
        </Button>

        <div className="flex-1" />

        <Button variant="ghost" size="icon" onClick={() => onDelete(task)}>
          <Trash2 className="text-destructive" />
          <span className="sr-only">Delete task</span>
        </Button>
      </div>
    </SheetHeader>
  );
}

function TaskDetailsMetaGrid({
  task,
  priorityConfig,
}: {
  task: Task;
  priorityConfig: TaskPriorityVisual;
}) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Status
        </p>
        <Badge variant={statusBadgeVariants[task.status]}>
          {STATUS_CONFIG[task.status].label}
        </Badge>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Priority
        </p>
        <div className="flex items-center gap-2">
          <div
            className={cn(
              "size-2 rounded-full",
              taskPriorityDotClass(task.priority),
            )}
          />
          <span className="text-sm font-medium text-foreground">
            {priorityConfig.label}
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Due Date
        </p>
        <div className="flex items-center gap-2 text-foreground">
          <Calendar className="size-4 text-muted-foreground" />
          <span className="text-sm">
            {task.due_date
              ? format(makeDisplayDate(task.due_date), "MMM d, yyyy")
              : "No deadline"}
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Created
        </p>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Clock className="size-4" />
          <span className="text-sm">
            {task.created_at
              ? format(makeDisplayDate(task.created_at), "MMM d, yyyy")
              : "Not recorded"}
          </span>
        </div>
      </div>
    </div>
  );
}

function TaskDetailsPartnerSection({ donor }: { donor: Task["donor"] }) {
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
        Related Partner
      </p>
      {donor ? (
        <div className="p-3 sm:p-4 rounded-xl bg-muted/50 border flex items-center gap-3">
          <Avatar size="lg" aria-hidden>
            <AvatarImage src={donor.avatar_url || undefined} alt="" />
            <AvatarFallback>
              {donor.name
                .split(" ")
                .map((n) => n[0])
                .join("")
                .slice(0, 2)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground truncate">
              {donor.name}
            </p>
            {donor.email && (
              <p className="text-xs text-muted-foreground truncate">
                {donor.email}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="p-6 rounded-xl border-2 border-dashed flex flex-col items-center justify-center text-center">
          <User className="size-6 text-muted-foreground mb-2" />
          <p className="text-sm text-muted-foreground">No partner linked</p>
        </div>
      )}
    </div>
  );
}

function TaskDetailsDescriptionSection({
  description,
}: {
  description: Task["description"];
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <FileText className="size-4 text-muted-foreground" />
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Description
        </p>
      </div>
      <div className="p-3 sm:p-4 rounded-xl bg-muted/50 border min-h-20 text-sm text-foreground leading-relaxed">
        {description || (
          <span className="text-muted-foreground italic">
            No description provided.
          </span>
        )}
      </div>
    </div>
  );
}

function TaskDetailsNotesSection({ notes }: { notes: Task["notes"] }) {
  if (!notes) {
    return null;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <StickyNote className="size-4 text-warning" />
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
          Internal Notes
        </p>
      </div>
      <div className="p-3 sm:p-4 rounded-xl bg-warning/10 border border-warning/20 text-sm leading-relaxed text-foreground">
        {notes}
      </div>
    </div>
  );
}

function TaskDetailsSheetFooter({ task }: { task: Task }) {
  return (
    <div className="p-4 border-t bg-muted/30 shrink-0">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        {task.updated_at ? (
          <span>
            Updated {format(makeDisplayDate(task.updated_at), "MMM d, h:mm a")}
          </span>
        ) : null}
        {task.completed_at && (
          <span className="text-success">
            Completed {format(makeDisplayDate(task.completed_at), "MMM d")}
          </span>
        )}
      </div>
    </div>
  );
}

export function TaskDetailsSheet({
  task,
  open,
  onOpenChange,
  onStatusChange,
  onEdit,
  onDelete,
}: TaskDetailsSheetProps) {
  if (!task) {
    return null;
  }

  const isCompleted = task.status === "completed";
  const typeConfig = TASK_TYPE_CONFIG[task.task_type];
  const priorityConfig = PRIORITY_CONFIG[task.priority];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-lg">
        <TaskDetailsSheetHeader
          task={task}
          isCompleted={isCompleted}
          typeConfig={typeConfig}
          onStatusChange={onStatusChange}
          onEdit={onEdit}
          onDelete={onDelete}
        />

        <ScrollArea className="flex-1 min-h-0">
          <div className="p-4 sm:p-6 space-y-6">
            <TaskDetailsMetaGrid task={task} priorityConfig={priorityConfig} />

            <Separator />

            <TaskDetailsPartnerSection donor={task.donor} />

            <TaskDetailsDescriptionSection description={task.description} />

            <TaskDetailsNotesSection notes={task.notes} />
          </div>
        </ScrollArea>

        <TaskDetailsSheetFooter task={task} />
      </SheetContent>
    </Sheet>
  );
}
