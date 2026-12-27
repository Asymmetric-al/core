// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { Activity } from "react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerTaskRead, renderWithQueries } from "./task-server";
import type { Task } from "@asym/lib/hooks/use-tasks";

const store = vi.hoisted<{
  initial: Task[];
  settle: ((ok: boolean) => void)[];
}>(() => ({
  initial: [],
  // Each status change waits for the test to settle it, like a request.
  settle: [],
}));

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "missionary-fixture",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  const read = answerTaskRead(path, init?.method, store.initial);

  if (read) {
    return read;
  }

  const target = store.initial.find(
    (row) => request === `PATCH /api/missionary/tasks/${row.id}`,
  );

  const changed = target?.status === "completed" ? "not_started" : "completed";

  if (
    target &&
    init?.body === JSON.stringify({ status: changed, expectedVersion: 1 })
  ) {
    return new Promise<Response>((resolve) => {
      store.settle.push((ok) => {
        if (!ok) {
          resolve(
            Response.json({ error: "Task change failed" }, { status: 500 }),
          );

          return;
        }

        store.initial = store.initial.map((row) =>
          row.id === target.id ? { ...row, status: changed } : row,
        );
        resolve(Response.json({ ok: true }));
      });
    });
  }

  unexpected.push(request);
  throw new Error(request);
}

const { DonorTasks } =
  await import("../../../../apps/missionary/app/donors/donor-tasks");

let created = 0;

function task(
  id: string,
  title: string,
  status: Task["status"] = "not_started",
): Task {
  created += 1;

  return {
    id,
    title,
    status,
    task_type: "to_do",
    donor_id: "donor-anna",
    priority: "none",
    sort_key: created,
    row_version: 1,
    is_auto_generated: false,
    completed_at: status === "completed" ? "2026-10-01T00:00:00.000Z" : null,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
  };
}

async function settleNext(ok = true) {
  await waitFor(() => expect(store.settle.length).toBeGreaterThan(0));
  const settle = store.settle.shift();
  assert.isDefined(settle);
  await act(async () => settle(ok));
}

function checkbox(title: string, checked: boolean) {
  return screen.getByRole("checkbox", {
    name: `Mark ${title} complete`,
    checked,
  });
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (path: string, init?: RequestInit) =>
      await offlineRequest(path, init),
  );
  created = 0;
  store.settle = [];
  store.initial = [
    task("task-anna", "Call Anna"),
    task("task-ben", "Email Ben"),
    task("task-cara", "Thank Cara", "completed"),
  ];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("follows a completed task to its checkbox in the Completed list", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);

  await settleNext();

  await waitFor(() => expect(active.isConnected).toBe(false));
  expect(document.activeElement).toBe(checkbox("Call Anna", true));
});

test("follows a reopened task back to its checkbox in the active list", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const completed = checkbox("Thank Cara", true);
  act(() => completed.focus());
  fireEvent.click(completed);

  await settleNext();

  await waitFor(() => expect(completed.isConnected).toBe(false));
  expect(document.activeElement).toBe(checkbox("Thank Cara", false));
});

test("follows a task completed from its row menu once the request lands", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const trigger = screen.getByRole("button", { name: "Actions for Email Ben" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Complete" }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  await settleNext();

  await waitFor(() => expect(trigger.isConnected).toBe(false));
  expect(document.activeElement).toBe(checkbox("Email Ben", true));
});

test("does not apply a handled completion again when the page is shown again", async () => {
  function Page({ mode }: { mode: "visible" | "hidden" }) {
    return (
      <Activity mode={mode}>
        <DonorTasks donorId="donor-anna" donorName="Anna" />
      </Activity>
    );
  }

  const { rerender } = renderWithQueries(<Page mode="visible" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);
  await settleNext();
  await waitFor(() =>
    expect(document.activeElement).toBe(checkbox("Call Anna", true)),
  );

  // Back from another route: Next hides the page with Activity and later shows
  // it again, by which time focus has fallen back to <body>.
  rerender(<Page mode="hidden" />);

  const otherRoute = document.createElement("button");
  document.body.append(otherRoute);
  act(() => otherRoute.focus());
  otherRoute.remove();
  expect(document.activeElement).toBe(document.body);
  rerender(<Page mode="visible" />);

  expect(document.activeElement).toBe(document.body);
});

test("keeps focus on the checkbox when completing fails", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);

  await settleNext(false);

  expect(document.activeElement).toBe(checkbox("Call Anna", false));
});

test("leaves focus alone when the user has moved on before the request lands", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);
  const elsewhere = screen.getByRole("button", { name: "Add task" });
  act(() => elsewhere.focus());

  await settleNext();
  await screen.findByRole("checkbox", {
    name: "Mark Call Anna complete",
    checked: true,
  });

  expect(document.activeElement).toBe(elsewhere);
});

// Only the five most recent completed tasks are listed.
test("falls back to the next active task when the completed one is not listed", async () => {
  store.initial = [
    ...Array.from({ length: 5 }, (_, index) =>
      task(`done-${index}`, `Done ${index}`, "completed"),
    ),
    task("task-anna", "Call Anna"),
    task("task-ben", "Email Ben"),
  ];
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);

  await settleNext();

  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Mark Call Anna complete" }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(checkbox("Email Ben", false));
});

test("falls back to Add task when no other task can take focus", async () => {
  store.initial = [
    ...Array.from({ length: 5 }, (_, index) =>
      task(`done-${index}`, `Done ${index}`, "completed"),
    ),
    task("task-anna", "Call Anna"),
  ];
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
  const active = checkbox("Call Anna", false);
  act(() => active.focus());
  fireEvent.click(active);

  await settleNext();

  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add task" }),
    ),
  );
});
