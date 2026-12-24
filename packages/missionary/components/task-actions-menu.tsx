"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  ArrowLeftRight,
  CheckCircle2,
  MoreHorizontal,
  Pencil,
  Trash2,
  User,
} from "lucide-react";

import { partnerHref } from "./home/home-model";
import { PausableDropdownMenu } from "./paused-overlays";

import type { Task } from "../types";
import type { Ref } from "react";

export function TaskActionsMenu({
  task,
  triggerRef,
  onEdit,
  onMove,
  onComplete,
  onDelete,
}: {
  task: Task;
  triggerRef?: Ref<HTMLButtonElement>;
  onEdit: () => void;
  onMove?: () => void;
  onComplete: () => void;
  onDelete: () => void;
}) {
  return (
    <PausableDropdownMenu>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={`Actions for ${task.title}`}
        data-task-actions={task.id}
        render={
          <Button variant="ghost" size="icon-sm">
            <MoreHorizontal className="size-4" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>
          <Pencil className="mr-2 size-3.5 text-muted-foreground" />
          Edit task
        </DropdownMenuItem>
        {onMove ? (
          <DropdownMenuItem onClick={onMove}>
            <ArrowLeftRight className="mr-2 size-3.5 text-muted-foreground" />
            Move to…
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={onComplete}>
          <CheckCircle2 className="mr-2 size-3.5 text-muted-foreground" />
          {task.status === "completed" ? "Reopen" : "Mark done"}
        </DropdownMenuItem>
        {task.donor && (
          <DropdownMenuItem render={<Link href={partnerHref(task.donor.id)} />}>
            <User className="mr-2 size-3.5 text-muted-foreground" />
            View partner
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onDelete} variant="destructive">
          <Trash2 className="mr-2 size-3.5" />
          Delete task
        </DropdownMenuItem>
      </DropdownMenuContent>
    </PausableDropdownMenu>
  );
}
