"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import * as React from "react";

import type { Task } from "../types";

export interface TaskPaging {
  tasks: Task[];
  next: string | null;
  more: "idle" | "loading" | "failed";
}

const LABELS = {
  idle: "Load more tasks",
  loading: "Loading tasks",
  failed: "Try again",
} as const;

export function LoadMoreTasks({
  paging,
  onLoadMore,
  focusTask,
  label,
}: {
  paging: TaskPaging;
  onLoadMore: () => void;
  focusTask: (task: Task, index: number) => void;
  label?: string;
}) {
  const { tasks, next, more } = paging;
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const shownBefore = React.useRef<ReadonlySet<string> | null>(null);

  React.useLayoutEffect(() => {
    const before = shownBefore.current;

    if (!before || more === "loading") {
      return;
    }

    shownBefore.current = null;
    const active = document.activeElement;

    if (
      more === "failed" ||
      (active &&
        active !== document.body &&
        active !== buttonRef.current &&
        active.isConnected)
    ) {
      return;
    }

    const index = tasks.findIndex(({ id }) => !before.has(id));
    const added = tasks[index];

    if (added) {
      focusTask(added, index);
    }
  }, [focusTask, more, tasks]);

  if (next === null) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      {more === "failed" ? (
        <p role="alert" className="text-center text-sm text-destructive">
          Couldn’t load more tasks.
        </p>
      ) : null}
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        size="sm"
        className="w-full"
        aria-label={label ? `${LABELS[more]}: ${label}` : undefined}
        disabled={more === "loading"}
        focusableWhenDisabled
        onClick={() => {
          shownBefore.current = new Set(tasks.map(({ id }) => id));
          onLoadMore();
        }}
      >
        {more === "loading" ? <Spinner data-icon="inline-start" /> : null}
        {LABELS[more]}
      </Button>
    </div>
  );
}
