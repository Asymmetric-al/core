// @vitest-environment jsdom

import { toast } from "../../../../packages/ui/node_modules/sonner";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";

import type { Task } from "@asym/lib/hooks/use-tasks";

const boundary = vi.hoisted(() => ({
  fetch: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
}));

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "missionary-test",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (
    request ===
      "GET /api/missionary/donors?limit=100&offset=0&view=task-picker" ||
    request === "PATCH /api/missionary/tasks/task-dialog-fixture" ||
    request === "POST /api/missionary/tasks"
  ) {
    return boundary.fetch(path, init);
  }

  unexpected.push(request);
  throw new Error(request);
}

let toastStart = 0;

function errorToasts() {
  return toast
    .getHistory()
    .slice(toastStart)
    .filter((item) => "type" in item && item.type === "error");
}

const NOT_SET_UP = {
  error:
    "Your sign-in isn’t connected to a worker record in this organization yet.",
  code: "WORKER_RECORD_NOT_SET_UP",
};

const task: Task = {
  id: "task-dialog-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
};

const reads = () =>
  boundary.fetch.mock.calls.filter(
    ([, init]) => (init?.method ?? "GET") === "GET",
  );

function Page({ task: edited }: { task?: Task }) {
  const [open, setOpen] = useState(true);
  const [notSetUp, setNotSetUp] = useState(false);

  return (
    <>
      <p data-testid="page-notice">{notSetUp ? "not set up" : ""}</p>
      <button type="button" onClick={() => setNotSetUp(false)}>
        Repair
      </button>
      <button type="button" onClick={() => setOpen(true)}>
        Open the dialog
      </button>
      <TaskDialog
        task={edited ?? null}
        open={open && !notSetUp}
        onOpenChange={setOpen}
        onNotSetUp={() => setNotSetUp(true)}
      />
    </>
  );
}

beforeEach(() => {
  toastStart = toast.getHistory().length;
  vi.stubGlobal(
    "fetch",
    async (path: string, init?: RequestInit) =>
      await offlineRequest(path, init),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  boundary.fetch.mockReset();
});

const saveRefused = () =>
  boundary.fetch.mockImplementation(async (_path: string, init?: RequestInit) =>
    (init?.method ?? "GET") === "GET"
      ? Response.json({ donors: [], hasMore: false, nextOffset: null })
      : Response.json(NOT_SET_UP, { status: 409 }),
  );

test("2884 F5: a save refused as not set up hands the answer to the page with no toast; under the notice the dialog is gone, and when the page comes back it shows what was typed for the same task (red: the dialog closed itself, so the page could not bring it back)", async () => {
  saveRefused();
  render(<Page task={task} />);
  const title = await screen.findByRole("textbox", { name: /Title/ });
  expect(title).toHaveProperty("value", "Call partner");
  fireEvent.change(title, { target: { value: "Call the Lees" } });
  const save = screen.getByRole("button", { name: "Update Task" });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.click(save);
  await waitFor(() =>
    expect(screen.getByTestId("page-notice").textContent).toBe("not set up"),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(errorToasts()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Repair" }));
  const back = await screen.findByRole("dialog", { name: "Edit Task" });
  expect(back).toBeTruthy();
  expect(screen.getByRole("textbox", { name: /Title/ })).toHaveProperty(
    "value",
    "Call the Lees",
  );
});

test("2884 F5: a new task's typed title comes back with the page, and only Cancel empties it (red: opening reset the form)", async () => {
  saveRefused();
  render(<Page />);
  const title = await screen.findByRole("textbox", { name: /Title/ });
  fireEvent.change(title, { target: { value: "Thank the Lees" } });
  const save = screen.getByRole("button", { name: "Create Task" });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Repair" }));
  await screen.findByRole("dialog", { name: "Create Task" });
  expect(screen.getByRole("textbox", { name: /Title/ })).toHaveProperty(
    "value",
    "Thank the Lees",
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Open the dialog" }));
  await screen.findByRole("dialog", { name: "Create Task" });
  expect(screen.getByRole("textbox", { name: /Title/ })).toHaveProperty(
    "value",
    "",
  );
});

test("2884 F4: the dialog's read of partners refused as not set up reaches the page's notice once and is not asked again (red: the read was asked again and again with the dialog open)", async () => {
  boundary.fetch.mockImplementation(async () =>
    Response.json(NOT_SET_UP, { status: 409 }),
  );
  render(<Page />);
  await waitFor(() =>
    expect(screen.getByTestId("page-notice").textContent).toBe("not set up"),
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect(reads()).toHaveLength(1);
});

test("2884 F4: any other failure of that read is shown in the dialog with a way to try again, and is not retried by itself (red: retried in a loop and said nothing)", async () => {
  boundary.fetch.mockImplementation(async () =>
    Response.json({ error: "down" }, { status: 500 }),
  );
  render(<Page />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText("Couldn’t load your partners.")).toBeTruthy();
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  expect(reads()).toHaveLength(1);
  boundary.fetch.mockImplementation(async () =>
    Response.json({ donors: [], hasMore: false, nextOffset: null }),
  );
  fireEvent.click(retry);
  await waitFor(() => expect(reads()).toHaveLength(2));
  await waitFor(() =>
    expect(screen.queryByText("Couldn’t load your partners.")).toBeNull(),
  );
});

test("2884 F4: the read is abandoned when the dialog closes (red: it ran on with nothing to show it)", async () => {
  let signal: AbortSignal | undefined;
  boundary.fetch.mockImplementation(
    (_path: string, init?: RequestInit) =>
      new Promise<Response>(() => {
        signal = init?.signal ?? undefined;
      }),
  );
  render(<Page />);
  await waitFor(() => expect(signal).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(signal?.aborted).toBe(true));
});
