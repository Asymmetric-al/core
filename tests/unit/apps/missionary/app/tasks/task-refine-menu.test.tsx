// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";

import type { TaskKanbanBoard } from "../../../../../../packages/missionary/components/task-kanban-board";

const hooks = { tasks: new Array<Task>() };

vi.mock("@asym/missionary/components/task-kanban-board", () => ({
  TaskKanbanBoard: ({
    tasks,
  }: React.ComponentProps<typeof TaskKanbanBoard>) => (
    <output aria-label="Shown task IDs">
      {tasks.map((task) => task.id).join(",")}
    </output>
  ),
}));

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "refine-missionary",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (request === "GET /api/missionary/tasks?") {
    return Response.json({ tasks: hooks.tasks });
  }

  unexpected.push(request);
  throw new Error(request);
}

function prepareTasks() {
  const base: Task = {
    id: "call-high",
    title: "Call partner",
    task_type: "call",
    status: "not_started",
    priority: "high",
    sort_key: 100,
    is_auto_generated: false,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
  };

  hooks.tasks = [
    base,
    {
      ...base,
      id: "email-low",
      title: "Email partner",
      task_type: "email",
      priority: "low",
      sort_key: 200,
    },
    {
      ...base,
      id: "meeting-none",
      title: "Meet partner",
      task_type: "meeting",
      priority: "none",
      sort_key: 300,
    },
  ];
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    offlineRequest(path, init),
  );
  prepareTasks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

function shownTaskIds() {
  return screen.getByRole("status", { name: "Shown task IDs" }).textContent;
}

/** One of the Refine menu's labelled groups; the menu stays open after a choice. */
async function refineGroup(name: string) {
  if (!screen.queryByRole("menu")) {
    fireEvent.click(screen.getByRole("button", { name: "Refine" }));
  }

  return await screen.findByRole("group", { name });
}

function choiceNames(group: HTMLElement) {
  return within(group)
    .getAllByRole("menuitemradio")
    .map((choice) => choice.textContent);
}

function checkedChoiceNames(group: HTMLElement) {
  return within(group)
    .getAllByRole("menuitemradio", { checked: true })
    .map((choice) => choice.textContent);
}

test("offers task type and priority as one-of-many choices that start unfiltered", async () => {
  render(<TasksPage />);
  await waitFor(() =>
    expect(shownTaskIds()).toBe("call-high,email-low,meeting-none"),
  );

  const type = await refineGroup("Task type");
  expect(choiceNames(type)).toEqual([
    "All types",
    "Call",
    "Email",
    "To-do",
    "Follow Up",
    "Thank You",
    "Meeting",
  ]);
  expect(checkedChoiceNames(type)).toEqual(["All types"]);

  const priority = await refineGroup("Priority");
  expect(choiceNames(priority)).toEqual([
    "All priorities",
    "None",
    "Low",
    "Medium",
    "High",
  ]);
  expect(checkedChoiceNames(priority)).toEqual(["All priorities"]);

  // A checkbox would promise that several types can be on at once.
  expect(
    within(screen.getByRole("menu")).queryAllByRole("menuitemcheckbox"),
  ).toEqual([]);
});

test.each([
  ["Task type", "Email", "All types", "Type: Email"],
  ["Priority", "Low", "All priorities", "Priority: Low"],
] as const)(
  "filters by one %s choice and returns to every task from its all option",
  async (groupName, choice, allChoice, chip) => {
    render(<TasksPage />);
    await waitFor(() =>
      expect(shownTaskIds()).toBe("call-high,email-low,meeting-none"),
    );
    const group = await refineGroup(groupName);

    fireEvent.click(within(group).getByRole("menuitemradio", { name: choice }));
    await waitFor(() => expect(shownTaskIds()).toBe("email-low"));
    expect(checkedChoiceNames(group)).toEqual([choice]);
    expect(screen.getByText(chip)).toBeTruthy();

    // Choosing the selected value again keeps it; it never leaves nothing chosen.
    fireEvent.click(within(group).getByRole("menuitemradio", { name: choice }));
    expect(checkedChoiceNames(group)).toEqual([choice]);
    expect(shownTaskIds()).toBe("email-low");

    fireEvent.click(
      within(group).getByRole("menuitemradio", { name: allChoice }),
    );
    await waitFor(() =>
      expect(shownTaskIds()).toBe("call-high,email-low,meeting-none"),
    );
    expect(checkedChoiceNames(group)).toEqual([allChoice]);
    expect(screen.queryByText(chip)).toBeNull();
  },
);

// "None" is a real priority (no priority set), not the absence of a filter.
test("filters to tasks without a priority from the None choice", async () => {
  render(<TasksPage />);
  await waitFor(() =>
    expect(shownTaskIds()).toBe("call-high,email-low,meeting-none"),
  );
  const priority = await refineGroup("Priority");

  fireEvent.click(
    within(priority).getByRole("menuitemradio", { name: "None" }),
  );

  await waitFor(() => expect(shownTaskIds()).toBe("meeting-none"));
  expect(checkedChoiceNames(priority)).toEqual(["None"]);
  expect(screen.getByText("Priority: None")).toBeTruthy();
});
