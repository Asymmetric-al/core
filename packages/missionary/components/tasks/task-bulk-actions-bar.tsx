"use client";

import { DataGridSelectionBar } from "@asym/ui/components/data-grid-panel";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { ChevronDown, Trash2 } from "lucide-react";

import { PausableDropdownMenu } from "../paused-overlays";

import type { TaskStatus } from "../../types";

const OPEN_STATUSES: { id: TaskStatus; label: string }[] = [
  { id: "not_started", label: "Not started" },
  { id: "in_progress", label: "In progress" },
  { id: "waiting", label: "Waiting" },
  { id: "deferred", label: "Deferred" },
];

interface TaskBulkActionsBarProps {
  selectedCount: number;
  running: boolean;
  onClear: () => void;
  onUpdateStatus: (status: TaskStatus) => void;
  onDelete: () => void;
}

export function TaskBulkActionsBar({
  selectedCount,
  running,
  onClear,
  onUpdateStatus,
  onDelete,
}: TaskBulkActionsBarProps) {
  return (
    <DataGridSelectionBar count={selectedCount} noun="task" onClear={onClear}>
      <PausableDropdownMenu>
        <DropdownMenuTrigger
          disabled={running}
          render={
            <Button
              variant="outline"
              size="sm"
              aria-label="Change status"
              focusableWhenDisabled
            >
              Status
              <ChevronDown aria-hidden data-icon="inline-end" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          {OPEN_STATUSES.map(({ id, label }) => (
            <DropdownMenuItem key={id} onClick={() => onUpdateStatus(id)}>
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </PausableDropdownMenu>
      <Button
        size="sm"
        disabled={running}
        focusableWhenDisabled
        onClick={() => onUpdateStatus("completed")}
      >
        {running ? "Changing…" : "Mark done"}
      </Button>
      <Button
        variant="destructive"
        size="sm"
        disabled={running}
        focusableWhenDisabled
        onClick={onDelete}
      >
        <Trash2 aria-hidden data-icon="inline-start" />
        Delete
      </Button>
    </DataGridSelectionBar>
  );
}
