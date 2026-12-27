// @vitest-environment jsdom

import { serveWorkspace } from "../../apps/missionary/layout-shell";
import { renderDocumentScope } from "../database/scope-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import type { Task } from "../../../../packages/missionary/types";

const CHANGED =
  "This task was changed in the meantime. Nothing of yours was saved.";

const task: Task = {
  id: "task-1",
  title: "Call Ana",
  description: "First note",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  row_version: 2,
  is_auto_generated: false,
  created_at: "2026-12-03T00:00:00Z",
  updated_at: "2026-12-03T00:00:00Z",
};

const newest: Task = {
  ...task,
  title: "Call Ana and Ben",
  description: "Second note",
  row_version: 7,
};

const SCOPE = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-00000000000a",
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  addressPrefix: "/00000000-0000-4000-8000-00000000000a",
};

const STORAGE = "asym.missionary.pending-task-commands.v1";
const kept = () => window.sessionStorage.getItem(STORAGE) ?? "";

type Sent = { method: string; key: string | null; body: unknown };

let answers: (() => Response | Promise<Response>)[] = [];
let sent: Sent[] = [];
let asked: string[] = [];
let receipt: () => Response = () => Response.json({});

async function answer(init: RequestInit) {
  sent.push({
    method: init.method ?? "GET",
    key: new Headers(init.headers).get("idempotency-key"),
    body: await new Response(init.body).json(),
  });

  return await (answers.shift() ?? (() => Response.json({ task })))();
}

beforeEach(() => {
  answers = [];
  sent = [];
  asked = [];
  receipt = () =>
    Response.json({
      status: "succeeded",
      taskId: task.id,
      rowVersion: 2,
      task,
    });
  window.sessionStorage.clear();
  vi.spyOn(toast, "warning");
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "success");
  vi.spyOn(console, "error").mockImplementation(() => {});
  serveWorkspace("missionary-1", (path, init) => {
    if (path === "/api/missionary/donors?limit=100&offset=0&view=task-picker") {
      return Response.json({ donors: [], hasMore: false, nextOffset: null });
    }

    if (path.startsWith("/api/missionary/tasks/receipts/")) {
      asked.push(path.split("/").at(-1) ?? "");

      return receipt();
    }

    return path.startsWith("/api/missionary/tasks") ? answer(init) : undefined;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(editing?: Task) {
  const props = {
    onOpenChange: vi.fn<(open: boolean) => void>(),
    onSuccess: vi.fn<(saved: Task) => void>(),
    onOutOfDate: vi.fn<() => void>(),
  };

  await act(async () => {
    render(<TaskDialog open task={editing} {...props} />);
  });

  return props;
}

const title = () => screen.getByRole("textbox", { name: /Title/ });

const type = (value: string) =>
  fireEvent.change(title(), { target: { value } });

async function save(name: "Create Task" | "Update Task") {
  const before = sent.length;
  await waitFor(() =>
    expect(screen.getByRole("button", { name })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(sent).toHaveLength(before + 1));
  await screen.findByRole("button", { name });
}

test("a create whose answer was lost is sent again with its key, and the next task gets its own", async () => {
  const { onSuccess, onOutOfDate } = await open();
  answers = [
    () => new Response("cut off", { status: 201 }),
    () => Response.json({ error: "Not now" }, { status: 503 }),
  ];
  type("Call Ana");
  await save("Create Task");
  expect(toast.error).toHaveBeenLastCalledWith(
    "We couldn’t tell whether this was saved. Try again: it won’t be saved twice.",
  );
  expect(onOutOfDate).toHaveBeenCalledOnce();
  expect(title()).toHaveProperty("value", "Call Ana");
  await save("Create Task");
  expect(onSuccess).not.toHaveBeenCalled();
  await save("Create Task");
  expect(onSuccess).toHaveBeenCalledOnce();
  type("Call Ana");
  await save("Create Task");

  const keys = sent.map(({ key }) => key);
  expect(keys[0]).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  expect(keys.slice(1, 3)).toEqual([keys[0], keys[0]]);
  expect(keys[3]).not.toBe(keys[0]);
});

test("a refused save starts a new command when it is sent again", async () => {
  await open();
  answers = [() => Response.json({ error: "Too long" }, { status: 400 })];
  type("Call Ana");
  await save("Create Task");
  expect(toast.error).toHaveBeenLastCalledWith("Too long");
  await save("Create Task");
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test("keeps what was typed when the task was changed in the meantime, and shows the newest version on request", async () => {
  const { onSuccess, onOutOfDate } = await open(task);
  answers = [
    () =>
      Response.json(
        { code: "task_changed", error: CHANGED, task: newest },
        { status: 409 },
      ),
  ];
  type("Call Ana on Friday");
  await save("Update Task");

  expect((await screen.findByRole("alert")).textContent).toContain(CHANGED);
  expect(title()).toHaveProperty("value", "Call Ana on Friday");
  expect(onSuccess).not.toHaveBeenCalled();
  expect(onOutOfDate).toHaveBeenCalledOnce();
  expect(sent[0]?.body).toMatchObject({ expectedVersion: 2 });

  fireEvent.click(
    screen.getByRole("button", { name: "Show the newest version" }),
  );
  await waitFor(() =>
    expect(title()).toHaveProperty("value", "Call Ana and Ben"),
  );
  expect(screen.getByRole("textbox", { name: "Description" })).toHaveProperty(
    "value",
    "Second note",
  );
  expect(screen.queryByRole("alert")).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("dialog").querySelector("form"),
    ),
  );

  type("Call Ana and Ben on Friday");
  await save("Update Task");
  expect(sent[1]?.body).toMatchObject({
    title: "Call Ana and Ben on Friday",
    expectedVersion: 7,
  });
  expect(sent[1]?.body).not.toHaveProperty("description");
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
  expect(onSuccess).toHaveBeenCalledOnce();
});

test("says so when the task it created has been deleted since", async () => {
  const { onOpenChange, onSuccess, onOutOfDate } = await open();
  answers = [() => Response.json({ task: null }, { status: 201 })];
  type("Call Ana");
  await save("Create Task");
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenLastCalledWith(
    "This task was saved, and has been deleted since.",
  );
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(onOutOfDate).toHaveBeenCalledOnce();
  expect(onSuccess).not.toHaveBeenCalled();
});

const refusedAs = (body: { code?: string; error: string; task?: Task }) =>
  Response.json(body, { status: 409 });

const showNewest = () =>
  screen.queryByRole("button", { name: "Show the newest version" });

test("after a save on the newest version, the same task opens again as it was saved", async () => {
  const saved = { ...newest, title: "Call Ben", row_version: 8 };
  const props = { onOpenChange: vi.fn<(open: boolean) => void>() };
  const view = render(<TaskDialog open task={task} {...props} />);
  answers = [
    () => refusedAs({ code: "task_changed", error: CHANGED, task: newest }),
    () => Response.json({ task: saved }),
  ];
  type("Call Ana on Friday");
  await save("Update Task");
  fireEvent.click(
    await screen.findByRole("button", { name: "Show the newest version" }),
  );
  await waitFor(() => expect(title()).toHaveProperty("value", newest.title));
  type("Call Ben");
  await save("Update Task");
  expect(props.onOpenChange).toHaveBeenLastCalledWith(false);

  view.rerender(<TaskDialog open={false} task={null} {...props} />);
  view.rerender(<TaskDialog open task={saved} {...props} />);
  await waitFor(() => expect(title()).toHaveProperty("value", "Call Ben"));
  type("Call Ben today");
  await save("Update Task");
  expect(sent[2]?.body).toMatchObject({
    title: "Call Ben today",
    expectedVersion: 8,
  });
});

test("a refused save is logged without the title or the description", async () => {
  await open(task);
  answers = [
    () => refusedAs({ code: "task_changed", error: CHANGED, task: newest }),
  ];
  type("Call Ana on Friday");
  await save("Update Task");

  const logged = vi
    .mocked(console.error)
    .mock.calls.flat()
    .map((part: unknown) => JSON.stringify(part))
    .join(" ");

  expect(logged).toContain("task_changed");
  expect(logged).not.toContain(newest.title);
  expect(logged).not.toContain("Second note");
});

test("a dialog the page closes forgets that the task was changed", async () => {
  const view = render(<TaskDialog open task={task} />);
  answers = [
    () => refusedAs({ code: "task_changed", error: CHANGED, task: newest }),
  ];
  type("Call Ana on Friday");
  await save("Update Task");
  await waitFor(() => expect(showNewest()).not.toBeNull());
  view.rerender(<TaskDialog open={false} task={task} />);
  view.rerender(<TaskDialog open task={task} />);
  await screen.findByRole("button", { name: "Update Task" });
  expect(showNewest()).toBeNull();
});

test("the notice about a changed task leaves when the next answer is another one", async () => {
  await open(task);
  answers = [
    () => refusedAs({ code: "task_changed", error: CHANGED, task: newest }),
    () =>
      Response.json(
        { code: "task_not_found", error: "Not found" },
        { status: 404 },
      ),
  ];
  type("Call Ana on Friday");
  await save("Update Task");
  await waitFor(() => expect(showNewest()).not.toBeNull());
  await save("Update Task");
  await waitFor(() => expect(showNewest()).toBeNull());
  expect(toast.error).toHaveBeenLastCalledWith("Not found");
});

test.each(["expected_version_required", "idempotency_key_required"])(
  "reads the list again when the page is out of date: %s",
  async (code) => {
    const { onOutOfDate } = await open(task);
    const error = "This page is out of date. Refresh it and try again.";
    answers = [() => Response.json({ code, error }, { status: 400 })];
    type("Call Ana on Friday");
    await save("Update Task");
    expect(toast.error).toHaveBeenLastCalledWith(error);
    expect(onOutOfDate).toHaveBeenCalledOnce();
  },
);

test("closing the form after a lost answer asks what became of it and refreshes the list", async () => {
  const props = await open();
  type("Thank Ben");
  answers = [() => Response.json({ error: "Not now" }, { status: 503 })];
  await save("Create Task");
  props.onOutOfDate.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(props.onOutOfDate).toHaveBeenCalledOnce());
  expect(sent).toHaveLength(1);
});

const lost = () => new Response("cut off", { status: 201 });

const conflict = () =>
  refusedAs({ code: "idempotency_conflict", error: "Already sent" });

test.each([400, 401, 403, 404, 429])(
  "a create whose answer was lost keeps its key and its entry through a %i",
  async (status) => {
    await renderDocumentScope(SCOPE);
    const { onSuccess } = await open();
    answers = [lost, () => Response.json({ error: "Not now" }, { status })];
    type("Call Ana");
    await save("Create Task");
    await save("Create Task");
    expect(kept()).toContain(sent[0]?.key);
    await save("Create Task");
    expect(new Set(sent.map(({ key }) => key)).size).toBe(1);
    expect(onSuccess).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem(STORAGE)).toBeNull();
  },
);

test("a corrected create that meets its stored first version becomes a change of that task", async () => {
  await renderDocumentScope(SCOPE);

  const { onOpenChange, onSuccess } = await open();
  answers = [lost, conflict];
  type("Call Ana");
  await save("Create Task");
  type("Call Ana on Friday");
  fireEvent.click(screen.getByRole("button", { name: "Create Task" }));
  await screen.findByRole("button", { name: "Update Task" });
  expect(screen.queryByRole("button", { name: "Create Task" })).toBeNull();
  expect(title()).toHaveProperty("value", "Call Ana on Friday");
  expect(toast.warning).toHaveBeenLastCalledWith(
    "Your first version of this task was saved. Save again to change it to what you typed.",
  );
  expect(asked).toEqual([sent[0]?.key]);
  expect(kept()).toBe("");

  fireEvent.click(screen.getByRole("button", { name: "Update Task" }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(sent[2]).toMatchObject({
    method: "PATCH",
    body: { title: "Call Ana on Friday", expectedVersion: 2 },
  });
  expect(sent[2]?.key).not.toBe(sent[0]?.key);
});

test("a corrected create does not undo what was changed in its stored first version since", async () => {
  const { onSuccess } = await open();
  receipt = () =>
    Response.json({
      status: "succeeded",
      taskId: task.id,
      rowVersion: 2,
      task: { ...task, status: "completed", row_version: 5 },
    });
  answers = [
    lost,
    conflict,
    () =>
      Response.json(
        { error: CHANGED, code: "task_changed", task: newest },
        { status: 409 },
      ),
  ];
  type("Call Ana");
  await save("Create Task");
  type("Call Ana on Friday");
  fireEvent.click(screen.getByRole("button", { name: "Create Task" }));
  await screen.findByRole("button", { name: "Update Task" });
  await save("Update Task");

  expect(sent[2]).toMatchObject({
    method: "PATCH",
    body: { title: "Call Ana on Friday", expectedVersion: 2 },
  });
  expect(onSuccess).not.toHaveBeenCalled();
  expect(title()).toHaveProperty("value", "Call Ana on Friday");
  expect(
    screen.getByRole("button", { name: "Show the newest version" }),
  ).toBeTruthy();
});

test("a correction stays in the form while the stored first version can not be read", async () => {
  const { onOpenChange, onSuccess } = await open();
  const read = receipt;
  receipt = () => Response.json({ error: "Not now" }, { status: 503 });
  answers = [lost, conflict, conflict];
  type("Call Ana");
  await save("Create Task");
  type("Call Ana on Friday");
  await save("Create Task");
  await waitFor(() =>
    expect(toast.warning).toHaveBeenLastCalledWith(
      "Your first version of this task was saved, but it can’t be loaded right now. What you typed is still here. Save again to try once more.",
      { duration: 15_000 },
    ),
  );
  expect(title()).toHaveProperty("value", "Call Ana on Friday");
  expect(onOpenChange).not.toHaveBeenCalled();

  receipt = read;
  fireEvent.click(screen.getByRole("button", { name: "Create Task" }));
  await screen.findByRole("button", { name: "Update Task" });
  expect(new Set(sent.map(({ key }) => key)).size).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Update Task" }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(sent[3]).toMatchObject({
    method: "PATCH",
    body: { title: "Call Ana on Friday", expectedVersion: 2 },
  });
});

async function closeWhileSaving() {
  await renderDocumentScope(SCOPE);

  const props = await open();
  let respond: (response: Response) => void = () => {};

  const held = new Promise<Response>((resolve) => {
    respond = resolve;
  });

  answers = [() => held];
  type("Call Ana");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Create Task" })).toHaveProperty(
      "disabled",
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create Task" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(props.onOpenChange).toHaveBeenLastCalledWith(false);

  return { ...props, respond };
}

test("a form closed during the save asks what became of it, and does not say to try again", async () => {
  const { respond, onOutOfDate } = await closeWhileSaving();
  respond(lost());
  await waitFor(() =>
    expect(toast.success).toHaveBeenLastCalledWith(
      "The task you added was saved.",
    ),
  );
  expect(asked).toEqual([sent[0]?.key]);
  expect(toast.error).not.toHaveBeenCalled();
  await waitFor(() => expect(onOutOfDate).toHaveBeenCalledOnce());
});

test("a save that ends after its form was closed leaves the next form and its key alone", async () => {
  const { respond, onOpenChange, onSuccess } = await closeWhileSaving();
  onOpenChange.mockClear();
  type("Thank Ben");
  respond(Response.json({ task }));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(title()).toHaveProperty("value", "Thank Ben");
});
