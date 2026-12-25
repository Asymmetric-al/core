import "virtual:base-ui-styles";

import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  completeTaskDeleteFixtureFromRefresh,
  setTaskDeleteFixtureMode,
  setTaskLoadingFixture,
  setTaskProfileFixture,
  settleTaskDeleteFixture,
  useTaskDeleteFixtureState,
} from "./task-toolbar-hooks-stub";
import TasksPage from "../../../apps/missionary/app/tasks/page-client";
import { DonorTasks } from "../../../apps/missionary/app/donors/donor-tasks";
import {
  isString,
  isBoolean,
  isObjectValue,
} from "../../../apps/admin/lib/value-guards";
import { MotionProvider } from "../../../packages/lib/motion-provider";
import { ThemeProvider } from "../../../packages/ui/lib/theme-provider";

const initialCounts = {
  refresh: 0,
  complete: 0,
  reopen: 0,
  delete: 0,
  move: 0,
};

function isTaskAction(value: unknown): value is keyof typeof initialCounts {
  return isString(value) && Object.hasOwn(initialCounts, value);
}

function TaskToolbarContracts() {
  const [counts, setCounts] = useState(initialCounts);
  const deletion = useTaskDeleteFixtureState();

  useEffect(() => {
    const record = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return;
      }

      const action: unknown = event.detail;

      if (!isTaskAction(action)) {
        return;
      }

      setCounts((current) => ({ ...current, [action]: current[action] + 1 }));
    };

    document.addEventListener("fixture-task-toolbar-action", record);

    return () =>
      document.removeEventListener("fixture-task-toolbar-action", record);
  }, []);

  useEffect(() => {
    const control = (event: Event) => {
      if (!(event instanceof CustomEvent)) {
        return;
      }

      const detail: unknown = event.detail;

      if (!isObjectValue(detail) || !("command" in detail)) {
        return;
      }

      if (detail.command === "mode" && "mode" in detail) {
        const mode = detail.mode;

        if (
          mode === "success" ||
          mode === "false" ||
          mode === "throw" ||
          mode === "deferred"
        ) {
          setTaskDeleteFixtureMode(mode);
        }
      } else if (
        detail.command === "settle" &&
        "success" in detail &&
        isBoolean(detail.success)
      ) {
        settleTaskDeleteFixture(detail.success);
      } else if (detail.command === "complete-from-refresh") {
        completeTaskDeleteFixtureFromRefresh();
      } else if (
        detail.command === "loading" &&
        "loading" in detail &&
        isBoolean(detail.loading)
      ) {
        setTaskLoadingFixture(detail.loading);
      } else if (
        detail.command === "signed-in" &&
        "signedIn" in detail &&
        isBoolean(detail.signedIn)
      ) {
        setTaskProfileFixture(detail.signedIn);
      }
    };

    document.addEventListener("fixture-task-delete-control", control);

    return () =>
      document.removeEventListener("fixture-task-delete-control", control);
  }, []);

  return (
    <main
      id="task-toolbar-contracts"
      className="min-h-svh bg-background text-foreground"
    >
      {new URLSearchParams(location.search).get("surface") === "donor" ? (
        <DonorTasks donorId="donor-toolbar-fixture" donorName="Anna" />
      ) : (
        <TasksPage />
      )}
      <output aria-label="Task action counts">
        {JSON.stringify(counts, null, 2)}
      </output>
      <output aria-label="Task deletion fixture state">
        {JSON.stringify(
          {
            mode: deletion.deleteMode,
            pending: deletion.deletePending,
            taskIds: deletion.tasks.map((item) => item.id),
          },
          null,
          2,
        )}
      </output>
    </main>
  );
}

setTaskLoadingFixture(
  new URLSearchParams(location.search).get("loading") === "true",
);

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  <ThemeProvider
    attribute="class"
    forcedTheme="light"
    defaultTheme="light"
    enableSystem={false}
  >
    <MotionProvider>
      <TaskToolbarContracts />
    </MotionProvider>
  </ThemeProvider>,
);
