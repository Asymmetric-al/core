"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { TriangleAlert } from "lucide-react";

import type {
  SeveralTasksChange,
  UnchangedTask,
} from "@asym/lib/hooks/use-tasks";
import type { Ref } from "react";

export type BulkResult = {
  attempt: number;
  change: SeveralTasksChange;
  done: number;
  unchanged: UnchangedTask[];
};

const STATUS_WORDS = {
  not_started: "set to Not started",
  in_progress: "set to In progress",
  waiting: "set to Waiting",
  completed: "marked done",
  deferred: "set to Deferred",
} as const;

const taskNumber = (count: number) =>
  count === 1 ? "1 task" : `${count} tasks`;

export function changedWords(change: SeveralTasksChange): string {
  return change === "delete" ? "deleted" : STATUS_WORDS[change.status];
}

export function bulkDoneMessage(
  change: SeveralTasksChange,
  done: number,
): string {
  return `${taskNumber(done)} ${changedWords(change)}`;
}

function partlyDoneMessage(
  change: SeveralTasksChange,
  done: number,
  left: number,
): string {
  return `${done} of ${taskNumber(done + left)} ${changedWords(change)}`;
}

export function bulkLeftMessage(
  change: SeveralTasksChange,
  done: number,
  left: number,
): string {
  return `${partlyDoneMessage(change, done, left)}. ${left} ${left === 1 ? "was" : "were"} not ${change === "delete" ? "deleted" : "changed"}. Check your tasks.`;
}

export function TaskBulkResult({
  result: { attempt, change, done, unchanged },
  running,
  canRetry,
  retryRef,
  onRetry,
  onDismiss,
}: {
  result: BulkResult;
  running: boolean;
  canRetry: boolean;
  retryRef: Ref<HTMLButtonElement>;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <Alert key={attempt} variant="destructive" role="alert">
        <TriangleAlert aria-hidden />
        <AlertTitle>
          {partlyDoneMessage(change, done, unchanged.length)}
        </AlertTitle>
        <AlertDescription>
          <ul className="flex flex-col gap-1">
            {unchanged.map(({ task, message }) => (
              <li key={task.id} className="wrap-anywhere">
                <span className="font-medium">{task.title}</span>: {message}
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        {canRetry ? (
          <Button
            ref={retryRef}
            variant="outline"
            size="sm"
            disabled={running}
            focusableWhenDisabled
            onClick={onRetry}
          >
            {running ? "Trying again…" : "Try these again"}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          disabled={running}
          onClick={onDismiss}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
