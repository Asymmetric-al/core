"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { motion, useReducedMotion } from "@asym/lib/motion";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { cn } from "@asym/ui/lib/utils";
import {
  MoreHorizontal,
  Pencil,
  CheckCircle2,
  Trash2,
  Clock,
  Sparkles,
} from "lucide-react";
import * as React from "react";

import { partnerHref } from "../home/home-model";
import {
  TASK_TYPE_CONFIG,
  PRIORITY_CONFIG,
  getDueDateStatus,
  smoothTransition,
} from "./task-config";

import type { Task } from "../../types";

interface TaskRowProps {
  task: Task;
  onComplete: () => void;
  onEdit: () => void;
  onDelete: () => void;
  index: number;
}

const priorityBadgeVariants = {
  high: "destructive-subtle",
  medium: "warning",
  low: "info",
} as const;

export function TaskRow({
  task,
  onComplete,
  onEdit,
  onDelete,
  index,
}: TaskRowProps) {
  const reduceMotion = useReducedMotion();
  const typeConfig = TASK_TYPE_CONFIG[task.task_type];
  const priorityConfig = PRIORITY_CONFIG[task.priority];
  const isCompleted = task.status === "completed";
  const Icon = typeConfig.icon;

  const dueDateStatus =
    isCompleted || task.status === "deferred"
      ? null
      : getDueDateStatus(task.due_date);

  // Stagger entrance only. No per-row `layout`: it would fight the
  // touch-safe CSS `hover-lift` utility that owns the hover motion. No
  // per-element whileTap on the checkbox.
  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -20 }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : { ...smoothTransition, delay: Math.min(index, 6) * 0.02 }
      }
      className={cn(
        "relative group flex items-start gap-5 p-6 border border-border rounded-4xl text-foreground",
        "transition-shadow duration-[var(--duration-micro)] ease-[var(--ease-out-soft)]",
        isCompleted
          ? "bg-background"
          : "bg-card hover-lift hover:border-primary [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-xl",
      )}
    >
      <div className="mt-1.5 relative z-10">
        {/* One name in both states: the checked state says it is done, so
            unchecking is what reopens the task. */}
        <Checkbox
          aria-label={`Mark ${task.title} complete`}
          expandTouchTarget
          checked={isCompleted}
          onCheckedChange={onComplete}
        />
      </div>

      <div className="flex-1 min-w-0 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              {task.is_auto_generated && <Badge>Automated</Badge>}
              <Badge variant="outline">
                <Icon />
                {typeConfig.label}
              </Badge>
            </div>

            <h3
              className={cn(
                "text-lg font-semibold tracking-tight leading-tight wrap-anywhere",
                isCompleted && "line-through text-muted-foreground",
              )}
            >
              {task.title}
            </h3>

            {task.description && (
              <p className="text-sm font-medium mt-1 line-clamp-2 text-muted-foreground">
                {task.description}
              </p>
            )}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label={`Actions for ${task.title}`}
                >
                  <MoreHorizontal className="size-5" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onEdit}>
                <Pencil />
                Edit Task
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onComplete}>
                <CheckCircle2 />
                {isCompleted ? "Reopen Task" : "Mark Complete"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onDelete} variant="destructive">
                <Trash2 />
                Delete Task
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {task.donor && (
            <Link
              href={partnerHref(task.donor.id)}
              className="flex min-w-0 items-center gap-2.5 px-3 py-1.5 rounded-2xl bg-background border border-border hover:bg-card hover:border-primary transition-colors"
            >
              <Avatar size="sm" aria-hidden>
                <AvatarImage src={task.donor.avatar_url || undefined} alt="" />
                <AvatarFallback>
                  {task.donor.name
                    .split(" ")
                    .map((n) => n[0])
                    .join("")
                    .slice(0, 2)}
                </AvatarFallback>
              </Avatar>
              <span className="text-xs font-medium wrap-anywhere">
                {task.donor.name}
              </span>
            </Link>
          )}

          {dueDateStatus && (
            <Badge
              variant={
                dueDateStatus.label === "Overdue"
                  ? "destructive-subtle"
                  : "outline"
              }
            >
              <Clock />
              {dueDateStatus.label}
            </Badge>
          )}

          {task.priority !== "none" && (
            <Badge variant={priorityBadgeVariants[task.priority]}>
              <Sparkles />
              {priorityConfig.label} Priority
            </Badge>
          )}
        </div>
      </div>
    </motion.div>
  );
}
