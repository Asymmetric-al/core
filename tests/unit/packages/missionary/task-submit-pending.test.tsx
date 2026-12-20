// @vitest-environment jsdom

import { serveWorkspace } from "../../apps/missionary/layout-shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import type { Task } from "../../../../packages/missionary/types";

/**
 * WP2b, AL-2675: the dialog saves through the missionary workspace's task
 * routes (server commands, behind the own-API wrapper) instead of writing
 * `missionary_tasks` with the browser client, and lists partners from the
 * redacted partner route. `write` records each task request's method, path
 * and body; `single` stands for the route's response, as it stood for the
 * table write's result before.
 */
const mutation = vi.hoisted(() => ({
  write:
    vi.fn<
      (request: {
        method: string | undefined;
        path: string;
        body: unknown;
      }) => void
    >(),
  single:
    vi.fn<
      () => Promise<
        { data: Task; error: null } | { data: null; error: { message: string } }
      >
    >(),
}));

async function saveTask(path: string, init: RequestInit) {
  const body: unknown = JSON.parse(await new Response(init.body).text());
  mutation.write({ method: init.method, path, body });

  const { data, error } = await mutation.single();

  return error
    ? Response.json({ error: error.message }, { status: 500 })
    : Response.json({ task: data });
}

beforeEach(() => {
  serveWorkspace("missionary-1", (path, init) => {
    if (
      path === "/api/missionary/donors?limit=100&offset=0" &&
      (init.method ?? "GET") === "GET"
    ) {
      return Response.json({
        donors: [{ id: "partner-1", name: "Existing partner" }],
        hasMore: false,
        nextOffset: null,
      });
    }

    if (
      (init.method === "POST" && path === "/api/missionary/tasks") ||
      (init.method === "PATCH" && path === "/api/missionary/tasks/task-1")
    ) {
      return saveTask(path, init);
    }

    throw new Error(`Unexpected request ${init.method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const task: Task = {
  id: "task-1",
  title: "Call existing partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
};

test.each([
  { editing: false, action: "Create Task", pending: "Creating task…" },
  { editing: true, action: "Update Task", pending: "Updating task…" },
])(
  "names the pending $action while preserving its payload and single submission",
  async ({ editing, action, pending }) => {
    let finish!: (value: { data: Task; error: null }) => void;
    mutation.single.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onSuccess = vi.fn<() => void>();
    await act(async () => {
      render(
        <TaskDialog
          open
          task={editing ? task : undefined}
          onOpenChange={vi.fn<() => void>()}
          onSuccess={onSuccess}
        />,
      );
    });

    if (!editing) {
      fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
        target: { value: task.title },
      });
    }

    fireEvent.click(screen.getByRole("button", { name: action, exact: true }));

    const button = await screen.findByRole("button", {
      name: pending,
      exact: true,
    });

    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    // The route takes the missionary from the resolved assignment, so the
    // body names the task and never the missionary.

    const expectedBody: unknown = expect.objectContaining({
      title: task.title,
    });

    expect(mutation.write).toHaveBeenCalledExactlyOnceWith({
      method: editing ? "PATCH" : "POST",
      path: editing ? "/api/missionary/tasks/task-1" : "/api/missionary/tasks",
      body: expectedBody,
    });
    const firstCall = mutation.write.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0].body).not.toHaveProperty("missionary_id");
    await act(async () => {
      finish({ data: task, error: null });
    });
    expect(onSuccess).toHaveBeenCalledOnce();
  },
);

/** Opens the dialog and waits for its first field to take focus. */
async function openTaskDialog() {
  render(<TaskDialog open onOpenChange={vi.fn<() => void>()} />);
  const title = screen.getByRole("textbox", { name: /Title/ });
  await waitFor(() => expect(document.activeElement).toBe(title));

  return title;
}

test("parks focus on the form while saving, then returns it to Create Task on failure", async () => {
  let finish!: (value: { data: null; error: { message: string } }) => void;
  mutation.single.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const title = await openTaskDialog();
  fireEvent.change(title, { target: { value: task.title } });
  const save = screen.getByRole("button", { name: "Create Task", exact: true });
  save.focus();
  fireEvent.click(save);
  await screen.findByRole("button", { name: "Creating task…", exact: true });
  const form = screen.getByRole("dialog").querySelector("form");
  expect(document.activeElement).toBe(form);
  expect(form?.tabIndex).toBe(-1);
  await act(async () => {
    finish({ data: null, error: { message: "Fixture rejected task" } });
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Create Task", exact: true }),
    ),
  );
});

test("moves focus to the title when validation stops the save", async () => {
  const title = await openTaskDialog();
  const save = screen.getByRole("button", { name: "Create Task", exact: true });
  save.focus();
  fireEvent.click(save);
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(mutation.write).not.toHaveBeenCalled();
});
