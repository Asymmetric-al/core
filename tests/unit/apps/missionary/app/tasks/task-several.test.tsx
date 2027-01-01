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
let notSetUp: string | null = null;

function answerWrite(path: string, method: string, body: unknown): Response {
  const id = path.split("/").at(-1);
  const task = stored.find((candidate) => candidate.id === id);
  const { status, expectedVersion } = change.parse(JSON.parse(String(body)));
  sent.push(`${method} ${id} ${status ?? ""} v${expectedVersion}`);

  if (id === notSetUp) {
    return Response.json(
      { code: "WORKER_RECORD_NOT_SET_UP", error: "Not set up" },
      { status: 409 },
    );
  }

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

  const saved = {
    ...task,
    status: status ?? task.status,
    row_version: expectedVersion + 1,
  };

  stored =
    method === "DELETE"
      ? stored.filter((candidate) => candidate !== task)
      : stored.map((candidate) => (candidate === task ? saved : candidate));

  return method === "DELETE"
    ? Response.json({ ok: true })
    : Response.json({ task: saved, rowVersion: saved.row_version });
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
  notSetUp = null;
  success.mockClear();
  serveWorkspace(
    "missionary-1",
    (path, init) =>
      answerTaskRead(path, init.method, stored) ??
      (path.startsWith("/api/missionary/donors")
        ? Response.json({ donors: [], hasMore: false, nextOffset: null })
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

test("says which task was not deleted and why, and asks again before it deletes the newest version", async () => {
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
  fireEvent.click(again);

  const question = await screen.findByRole("alertdialog", {
    name: "Delete 1 task",
  });

  expect(question.textContent).toContain(
    "It was changed after you chose to delete it.",
  );
  press("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toHaveLength(2);
  expect(screen.getByText("1 of 2 tasks deleted")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(again));

  fireEvent.click(again);
  await screen.findByRole("alertdialog", { name: "Delete 1 task" });
  pressFocused("Delete 1 task");

  await waitFor(() =>
    expect(screen.queryByText("1 of 2 tasks deleted")).toBeNull(),
  );
  expect(sent.slice(2)).toEqual(["DELETE ben  v4"]);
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

test("a page left during the change says in a lasting message how many may not have been changed", async () => {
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
        "1 of 2 tasks marked done. 1 may not have been changed. Check your tasks.",
        {
          duration: Infinity,
          action: expect.objectContaining({ label: "Dismiss" }) as unknown,
        },
      ],
    ]),
  );
});

test("a page left before the last tasks were tried counts them too", async () => {
  const warning = vi.spyOn(toast, "warning");
  onTestFinished(() => warning.mockRestore());
  let release: () => void = () => {};

  hold = new Promise((resolve) => {
    release = resolve;
  });
  await openAndChoose("Call Anna", "Email Ben", "Thank Cara");
  notSetUp = "ben";
  pressFocused("Mark done");
  cleanup();
  release();
  await waitFor(() =>
    expect(warning.mock.calls.map(([message]) => message)).toEqual([
      "1 of 3 tasks marked done. 2 may not have been changed. Check your tasks.",
    ]),
  );
  expect(sent).toEqual(["PATCH anna completed v1", "PATCH ben completed v1"]);
});

test("Delete closes the question when a new read took the chosen tasks away", async () => {
  const info = vi.spyOn(toast, "info");
  onTestFinished(() => info.mockRestore());
  await openAndChoose("Email Ben");
  pressFocused("Delete");
  const question = await screen.findByRole("alertdialog");
  stored = stored.filter(({ id }) => id !== "ben");
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh tasks", hidden: true }),
  );
  await waitFor(() => expect(screen.queryByText("Email Ben")).toBeNull());
  fireEvent.click(within(question).getByRole("button", { name: /^Delete/u }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toEqual([]);
  expect(info.mock.calls).toEqual([
    ["The tasks you chose are no longer in this list."],
  ]);
});

const refreshBehind = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh tasks", hidden: true }),
  );

const confirmDelete = () =>
  fireEvent.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: /^Delete/u,
    }),
  );

test("deletes only the versions the question was asked about", async () => {
  await openAndChoose("Email Ben");
  pressFocused("Delete");
  await screen.findByRole("alertdialog", { name: "Delete 1 task" });
  stored = stored.map((task) =>
    task.id === "ben"
      ? { ...task, title: "Email Benno", row_version: 4 }
      : task,
  );
  refreshBehind();
  await screen.findByText("Email Benno");
  confirmDelete();

  await screen.findByText("0 of 1 task deleted");
  expect(sent).toEqual(["DELETE ben  v1"]);
  expect(stored).toHaveLength(3);
});

test("a task that comes back while the question is open is not deleted with the others", async () => {
  await openAndChoose("Call Anna", "Email Ben");
  stored = stored.map((task) => ({ ...task, row_version: 4 }));
  pressFocused("Delete");
  await screen.findByRole("alertdialog", { name: "Delete 2 tasks" });
  pressFocused("Delete 2 tasks");
  await screen.findByText("0 of 2 tasks deleted");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  const all = stored;

  const anna = () =>
    screen.queryByRole("checkbox", { name: /Call Anna/u, hidden: true });

  stored = all.filter(({ id }) => id !== "anna");
  press("Refresh tasks");
  await waitFor(() => expect(anna()).toBeNull());
  pressFocused("Try these again");
  await screen.findByRole("alertdialog", { name: "Delete 1 task" });
  stored = all;
  refreshBehind();
  await waitFor(() => expect(anna()).not.toBeNull());
  confirmDelete();

  await screen.findByText("1 of 2 tasks deleted");
  expect(sent.slice(2)).toEqual(["DELETE ben  v4"]);
  expect(stored.map(({ id }) => id)).toEqual(["anna", "cara"]);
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

test("a repeated failure with the same words is announced again", async () => {
  await openAndChoose("Email Ben");
  stored = stored.map((task) => ({ ...task, row_version: 4 }));
  pressFocused("Mark done");

  const first = (await screen.findByText("0 of 1 task marked done")).closest(
    '[role="alert"]',
  );

  stored = stored.map((task) => ({ ...task, row_version: 5 }));
  pressFocused("Try these again");
  await waitFor(() => expect(sent).toHaveLength(2));

  await waitFor(() => {
    const again = screen
      .getByText("0 of 1 task marked done")
      .closest('[role="alert"]');

    expect(again).not.toBe(first);
    expect(again?.textContent).toBe(first?.textContent);
  });
});

async function select(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(item, { pointerType: "mouse" });
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
}

test("a move refused for a newer version is sent once more with that version", async () => {
  await renderLoaded(<TasksPage />);
  await chooseOnCard("Email Ben", "Move to…");
  await screen.findByRole("dialog", { name: "Move task" });
  await select("Column", "Waiting");
  stored = stored.map((task) => ({ ...task, row_version: 4 }));
  pressFocused("Move task");
  await screen.findByText(/You can move it again from where it is now/);
  pressFocused("Move task");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toEqual(["PATCH ben waiting v1", "PATCH ben waiting v4"]);
});

test("a task put aside in the meantime closes the move dialog and says why", async () => {
  const error = vi.spyOn(toast, "error");
  onTestFinished(() => error.mockRestore());
  await renderLoaded(<TasksPage />);
  await chooseOnCard("Email Ben", "Move to…");
  await screen.findByRole("dialog", { name: "Move task" });
  await select("Column", "Waiting");
  stored = stored.map((task) =>
    task.id === "ben" ? { ...task, status: "deferred", row_version: 4 } : task,
  );
  pressFocused("Move task");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(error.mock.calls.map(([message]) => message)).toEqual([
    "This task was changed in the meantime. It was not moved.",
  ]);
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "Email Ben" })).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Thank Cara" }),
    ),
  );
});

test.each([
  {
    name: "a card of another column",
    left: [makeTask("cara", "Thank Cara", 3, "waiting")],
    lands: "Actions for Thank Cara",
  },
  { name: "Add task", left: [], lands: "Add task" },
])(
  "when the last card of a column is gone, focus goes to $name",
  async ({ left, lands }) => {
    stored = [makeTask("ben", "Email Ben", 2), ...left];
    await renderLoaded(<TasksPage />);
    await chooseOnCard("Email Ben", "Move to…");
    await screen.findByRole("dialog", { name: "Move task" });
    await select("Column", "Done");
    stored = left;
    pressFocused("Move task");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Actions for Email Ben" }),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: lands }),
      ),
    );
  },
);

test.each([
  { view: "List view", status: "Completed", lands: "Actions for Thank Cara" },
  { view: "Board view", status: "Deferred", lands: "Actions for Thank Cara" },
  {
    view: "List view",
    status: "Completed",
    lands: "Add task",
    only: true,
  },
  {
    view: "Board view",
    status: "Deferred",
    lands: "Add task",
    only: true,
  },
  { view: "Board view", status: "Waiting", lands: "Actions for Email Ben" },
])(
  "$view: after an edit to $status focus goes to $lands",
  async ({ view, status, lands, only }) => {
    if (only) {
      stored = [makeTask("ben", "Email Ben", 2)];
    }

    await renderLoaded(<TasksPage />);
    press(view);
    await chooseOnCard("Email Ben", "Edit task");
    await screen.findByRole("dialog", { name: "Edit Task" });
    await select("Status", status);
    pressFocused("Update Task");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveLength(1);
    await new Promise((resolve) => {
      setTimeout(resolve, 600);
    });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: lands }),
    );
  },
);
