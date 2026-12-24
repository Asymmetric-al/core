// @vitest-environment jsdom

import { serveWorkspace } from "../../layout-shell";
import { answerTaskRead, renderLoaded } from "../../task-server";
import {
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task, TaskStatus } from "@asym/lib/hooks/use-tasks";

configure({ asyncUtilTimeout: 5000 });

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const change = z.object({
  status: z
    .enum(["not_started", "in_progress", "waiting", "completed", "deferred"])
    .optional(),
  expectedVersion: z.number(),
});

function makeTask(
  id: string,
  title: string,
  sortKey: number,
  status: TaskStatus = "not_started",
): Task {
  return {
    id,
    title,
    task_type: "call",
    status,
    priority: "none",
    sort_key: sortKey,
    row_version: 1,
    is_auto_generated: false,
    created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z",
  };
}

const START = [
  makeTask("anna", "Call Anna", 1),
  makeTask("ben", "Email Ben", 2),
  makeTask("cara", "Thank Cara", 3),
];

let stored: Task[] = [];
let sent: string[] = [];
let hold: Promise<void> = Promise.resolve();

function answerWrite(path: string, method: string, body: unknown): Response {
  const id = path.split("/").at(-1);
  const task = stored.find((candidate) => candidate.id === id);
  const { status, expectedVersion } = change.parse(JSON.parse(String(body)));
  sent.push(`${method} ${id} ${status ?? ""} v${expectedVersion}`);

  if (!task) {
    return Response.json(
      { code: "task_not_found", error: "Not found" },
      { status: 404 },
    );
  }

  if (task.row_version !== expectedVersion) {
    return Response.json(
      { code: "task_changed", error: "This task was changed.", task },
      { status: 409 },
    );
  }

  stored =
    method === "DELETE"
      ? stored.filter((candidate) => candidate !== task)
      : stored.map((candidate) =>
          candidate === task && status
            ? { ...task, status, row_version: expectedVersion + 1 }
            : candidate,
        );

  return Response.json({ ok: true });
}

const row = (title: string) =>
  screen.getByRole("checkbox", { name: `Select ${title}` });

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function openList() {
  await renderLoaded(<TasksPage />);
  press("List view");
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
}

async function openAndChoose(...titles: string[]) {
  await openList();
  press("Select tasks");

  for (const title of titles) {
    fireEvent.click(row(title));
  }

  await screen.findByText(
    titles.length === 1 ? "1 task selected" : `${titles.length} tasks selected`,
  );
}

function pressFocused(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
}

const success = vi.spyOn(toast, "success");

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopObserver);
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
  vi.stubGlobal("IntersectionObserver", NoopObserver);
  Object.defineProperty(document, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  stored = START;
  sent = [];
  hold = Promise.resolve();
  success.mockClear();
  serveWorkspace(
    "missionary-1",
    (path, init) =>
      answerTaskRead(path, init.method, stored) ??
      (path.startsWith("/api/missionary/donors")
        ? Response.json({ donors: [], total: 0 })
        : hold.then(() => answerWrite(path, init.method ?? "", init.body))),
  );
});

afterEach(cleanup);

test("marks the chosen tasks done, one request and version each, and says so once", async () => {
  await openAndChoose("Call Anna", "Thank Cara");
  pressFocused("Mark done");

  await waitFor(() =>
    expect(screen.queryByText("2 tasks selected")).toBeNull(),
  );
  expect(sent).toEqual(["PATCH anna completed v1", "PATCH cara completed v1"]);
  expect(success.mock.calls).toEqual([["2 tasks marked done"]]);
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Select Call Anna" }),
    ).toBeNull(),
  );
  expect(row("Email Ben").getAttribute("aria-checked")).toBe("false");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Select tasks" }),
    ),
  );
});

test("sets another status from the bar's menu", async () => {
  await openAndChoose("Email Ben");
  pressFocused("Change status");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Waiting" }));
  await waitFor(() =>
    expect(success.mock.calls).toEqual([["1 task set to Waiting"]]),
  );
  expect(sent).toEqual(["PATCH ben waiting v1"]);
});

test("asks before deleting several, and Cancel sends nothing and keeps the choice", async () => {
  await openAndChoose("Call Anna", "Email Ben");
  pressFocused("Delete");
  await screen.findByRole("alertdialog", { name: "Delete 2 tasks" });
  press("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toEqual([]);
  expect(screen.getByText("2 tasks selected")).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Delete" }),
    ),
  );
});

test("says which task was not deleted and why, and tries it again with its newest version", async () => {
  await openAndChoose("Call Anna", "Email Ben");
  stored = stored.map((task) =>
    task.id === "ben" ? { ...task, row_version: 4 } : task,
  );
  pressFocused("Delete");
  await screen.findByRole("alertdialog", { name: "Delete 2 tasks" });
  pressFocused("Delete 2 tasks");

  const title = await screen.findByText("1 of 2 tasks deleted");
  expect(title.closest('[role="alert"]')?.textContent).toBe(
    "1 of 2 tasks deletedEmail Ben: This task was changed in the meantime. It was not deleted.",
  );
  expect(success).not.toHaveBeenCalled();
  expect(sent).toEqual(["DELETE anna  v1", "DELETE ben  v1"]);

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const again = screen.getByRole("button", { name: "Try these again" });
  await waitFor(() => expect(document.activeElement).toBe(again));
  await waitFor(() => {
    fireEvent.click(again);
    expect(sent.at(-1)).toBe("DELETE ben  v4");
  });

  await waitFor(() =>
    expect(screen.queryByText("1 of 2 tasks deleted")).toBeNull(),
  );
  expect(success.mock.calls).toEqual([["1 task deleted"]]);
  expect(row("Thank Cara")).toBeTruthy();
  expect(
    screen.queryByRole("checkbox", { name: "Select Email Ben" }),
  ).toBeNull();
});

test("after a mouse choice, focus goes to another try rather than back to the last row", async () => {
  await openList();
  press("Select tasks");
  row("Email Ben").focus();
  fireEvent.click(row("Email Ben"));
  await screen.findByText("1 task selected");
  stored = stored.map((task) => ({ ...task, row_version: 4 }));
  pressFocused("Mark done");
  await screen.findByText("0 of 1 task marked done");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Try these again" }),
    ),
  );
});

test("focus goes to Add task when the last tasks leave the list", async () => {
  await openList();
  press("Select tasks");
  press("Select all shown");
  await screen.findByText("3 tasks selected");
  pressFocused("Mark done");
  await screen.findByText("All caught up");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});

test("another view starts with nothing chosen", async () => {
  await openAndChoose("Call Anna");
  fireEvent.click(
    within(screen.getByRole("tablist")).getByRole("tab", { name: "All" }),
  );
  await waitFor(() => expect(screen.queryByText("1 task selected")).toBeNull());
  await waitFor(() =>
    expect(row("Call Anna").getAttribute("aria-checked")).toBe("false"),
  );
});

async function chooseOnCard(title: string, item: string) {
  const trigger = await screen.findByRole("button", {
    name: `Actions for ${title}`,
  });

  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

test("after a card is deleted on the board, focus goes to the nearest card left", async () => {
  await renderLoaded(<TasksPage />);
  await chooseOnCard("Email Ben", "Delete task");
  await screen.findByRole("alertdialog", { name: "Delete task" });
  pressFocused("Delete task");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toEqual(["DELETE ben  v1"]);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Thank Cara" }),
    ),
  );
});

test.each([
  ["Edit task", "Edit Task", "Cancel"],
  ["Move to…", "Move task", "Cancel"],
])(
  "closing what %s opened returns focus to the card",
  async (item, dialog, close) => {
    await renderLoaded(<TasksPage />);
    await chooseOnCard("Email Ben", item);
    const opened = await screen.findByRole("dialog", { name: dialog });
    fireEvent.click(within(opened).getByRole("button", { name: close }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Actions for Email Ben" }),
      ),
    );
  },
);

test("a page left during the change says in a lasting message how many were not changed", async () => {
  const warning = vi.spyOn(toast, "warning");
  onTestFinished(() => warning.mockRestore());
  let release: () => void = () => {};

  hold = new Promise((resolve) => {
    release = resolve;
  });
  await openAndChoose("Call Anna", "Email Ben");
  stored = stored.map((task) =>
    task.id === "ben" ? { ...task, row_version: 4 } : task,
  );
  pressFocused("Mark done");
  cleanup();
  release();
  await waitFor(() =>
    expect(warning.mock.calls).toEqual([
      [
        "1 of 2 tasks marked done. 1 was not changed. Check your tasks.",
        {
          duration: Infinity,
          action: expect.objectContaining({ label: "Dismiss" }) as unknown,
        },
      ],
    ]),
  );
});

test("Dismiss on the board gives focus to Add task", async () => {
  await openAndChoose("Email Ben");
  stored = stored.map((task) => ({ ...task, row_version: 4 }));
  pressFocused("Mark done");
  await screen.findByText("0 of 1 task marked done");
  press("Board view");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Select tasks" })).toBeNull(),
  );
  pressFocused("Dismiss");
  await waitFor(() =>
    expect(screen.queryByText("0 of 1 task marked done")).toBeNull(),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Add task" }),
  );
});
