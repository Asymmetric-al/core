"use client";

import {
  bulkDoneMessage,
  bulkLeftMessage,
} from "@asym/missionary/components/tasks/task-bulk-result";
import type { BulkResult } from "@asym/missionary/components/tasks/task-bulk-result";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import type {
  SeveralTasksChange,
  Task,
  useTasks,
} from "@asym/lib/hooks/use-tasks";
import type { RefObject } from "react";

const NOTHING: ReadonlySet<string> = new Set();

function isInBar(element: Element | null): boolean {
  return Boolean(element?.closest('[data-slot="data-grid-selection-bar"]'));
}

export function useSeveralTasks({
  tasks,
  list,
  changeSeveral,
  addTaskRef,
}: {
  tasks: readonly Task[];
  list: string | null;
  changeSeveral: ReturnType<typeof useTasks>["changeSeveral"];
  addTaskRef: RefObject<HTMLButtonElement | null>;
}) {
  const [selecting, setSelecting] = useState(false);

  const [chosen, setChosen] = useState<{
    list: string | null;
    ids: ReadonlySet<string>;
  }>({ list, ids: NOTHING });

  const [running, setRunning] = useState<number | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState({ count: 0, again: false });
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  const finished = useRef<{ fromBar: boolean } | null>(null);
  const landedOnToggle = useRef(false);
  const isShown = useRef(false);
  const empty = tasks.length === 0;

  if (chosen.list !== list && running === null) {
    setChosen({ list, ids: NOTHING });
    setAsking(false);

    if (list === null) {
      setSelecting(false);
    }
  }

  const selected = selecting
    ? tasks.filter(({ id }) => chosen.ids.has(id))
    : [];

  const landing = () =>
    retryRef.current ??
    (empty ? null : toggleRef.current) ??
    addTaskRef.current;

  useEffect(() => {
    isShown.current = true;

    return () => {
      isShown.current = false;
    };
  }, []);

  useEffect(() => {
    if (running !== null || !finished.current) {
      return;
    }

    const { fromBar } = finished.current;
    finished.current = null;
    const active = document.activeElement;

    if (
      !active ||
      active === document.body ||
      !active.isConnected ||
      isInBar(active) ||
      (fromBar && result)
    ) {
      landing()?.focus();
    }

    landedOnToggle.current = document.activeElement === toggleRef.current;
  });

  useEffect(() => {
    if (!empty || !landedOnToggle.current) {
      return;
    }

    landedOnToggle.current = false;

    if (
      document.activeElement === document.body ||
      document.activeElement === toggleRef.current
    ) {
      addTaskRef.current?.focus();
    }
  }, [addTaskRef, empty]);

  const choose = (ids: ReadonlySet<string>) => {
    if (running === null) {
      setChosen({ list, ids });
    }
  };

  const run = async (
    several: readonly Task[],
    change: SeveralTasksChange,
    kept: BulkResult["unchanged"] = [],
  ) => {
    if (running !== null || several.length === 0) {
      return;
    }

    setRunning(several.length);

    try {
      const unchanged = await changeSeveral(several, change);

      if (unchanged === null) {
        return;
      }

      if (
        isShown.current &&
        unchanged.some(({ reason }) => reason === "not_set_up")
      ) {
        setResult(null);

        return;
      }

      const done = several.length - unchanged.length;
      const left = [...unchanged, ...kept];
      setChosen({ list, ids: NOTHING });

      if (left.length === 0) {
        setResult(null);
        toast.success(bulkDoneMessage(change, done));
      } else if (isShown.current) {
        setResult((earlier) => ({
          attempt: (earlier?.attempt ?? 0) + 1,
          change,
          done,
          unchanged: left,
        }));
      } else {
        toast.warning(bulkLeftMessage(change, done, left.length), {
          duration: Infinity,
          action: { label: "Dismiss", onClick: () => undefined },
        });
      }
    } finally {
      finished.current = { fromBar: isInBar(document.activeElement) };
      setRunning(null);
      setAsking(false);
    }
  };

  const retryOf = ({ task, reason }: BulkResult["unchanged"][number]) => {
    if (reason === "changed") {
      return tasks.find(({ id }) => id === task.id);
    }

    return reason === "failed" ? task : undefined;
  };

  const retries = (result?.unchanged ?? []).flatMap((entry) => {
    const task = retryOf(entry);

    return task ? [{ entry, task }] : [];
  });

  const runLeft = async () => {
    if (!result) {
      return;
    }

    const again = new Set(retries.map(({ entry }) => entry));

    await run(
      retries.map(({ task }) => task),
      result.change,
      result.unchanged.filter((entry) => !again.has(entry)),
    );
  };

  return {
    selecting,
    selected,
    selectedCount: running ?? selected.length,
    running: running !== null,
    result,
    canRetry: retries.length > 0,
    asking,
    asked,
    toggleRef,
    retryRef,
    landing,
    isSelected: (task: Task) => chosen.ids.has(task.id),
    setSelecting(next: boolean) {
      if (running === null) {
        setSelecting(next);
        setChosen({ list, ids: NOTHING });
      }
    },
    toggle(task: Task) {
      const ids = new Set(chosen.ids);

      if (!ids.delete(task.id)) {
        ids.add(task.id);
      }

      choose(ids);
    },
    selectAll: () => choose(new Set(tasks.map(({ id }) => id))),
    clear: () => choose(NOTHING),
    askDelete: () => {
      if (running === null) {
        setAsked({ count: selected.length, again: false });
        setAsking(true);
      }
    },
    cancelDelete() {
      if (running === null) {
        setAsking(false);
      }
    },
    change: (change: SeveralTasksChange) => run(selected, change),
    async confirmDelete() {
      const several = asked.again ? retries : selected;

      if (running === null && several.length === 0) {
        setAsking(false);
        toast.info("The tasks you chose are no longer in this list.");

        return;
      }

      await (asked.again ? runLeft() : run(selected, "delete"));
    },
    async retry() {
      if (
        running === null &&
        result?.change === "delete" &&
        retries.some(({ entry }) => entry.reason === "changed")
      ) {
        setAsked({ count: retries.length, again: true });
        setAsking(true);

        return;
      }

      await runLeft();
    },
    dismiss: () => {
      setResult(null);
      (toggleRef.current ?? addTaskRef.current)?.focus();
    },
  };
}
