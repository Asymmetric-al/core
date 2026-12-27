// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { answerTaskRead, renderWithQueries } from "./task-server";
import type { Task } from "@asym/lib/hooks/use-tasks";

const tasks = vi.hoisted(() => ({
  completeTask: vi.fn(),
  reopenTask: vi.fn(),
}));

const row: Task = {
  id: "task-anna",
  title: "Call Anna",
  status: "not_started",
  task_type: "call",
  donor_id: "donor-anna",
  priority: "none",
  sort_key: 0,
  row_version: 1,
  is_auto_generated: false,
  created_at: "2026-10-01T00:00:00.000Z",
  updated_at: "2026-10-01T00:00:00.000Z",
};

const rows: Task[] = [
  row,
  {
    ...row,
    id: "task-ben",
    title: "Email Ben",
    status: "in_progress",
    task_type: "email",
    sort_key: 1,
  },
  {
    ...row,
    id: "task-cara",
    title: "Thank Cara",
    status: "completed",
    task_type: "thank_you",
    completed_at: "2026-10-03T00:00:00.000Z",
    sort_key: 2,
  },
];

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

  const read = answerTaskRead(path, init?.method, rows);

  if (read) {
    return read;
  }

  const target = rows.find(
    (task) => request === `PATCH /api/missionary/tasks/${task.id}`,
  );

  if (
    target &&
    init?.body === JSON.stringify({ status: "completed", expectedVersion: 1 })
  ) {
    tasks.completeTask(target.id);

    return Response.json({ ok: true });
  }

  if (
    target &&
    init?.body === JSON.stringify({ status: "not_started", expectedVersion: 1 })
  ) {
    tasks.reopenTask(target.id);

    return Response.json({ ok: true });
  }

  unexpected.push(request);
  throw new Error(request);
}

const { DonorTasks } =
  await import("../../../../apps/missionary/app/donors/donor-tasks");

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    offlineRequest(path, init),
  );
  tasks.completeTask.mockReset();
  tasks.reopenTask.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("names each active task's actions menu for its own task", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });

  const anna = screen.getByRole("button", { name: "Actions for Call Anna" });
  const ben = screen.getByRole("button", { name: "Actions for Email Ben" });
  expect(anna).not.toBe(ben);
  expect(screen.queryByRole("button", { name: "Open actions" })).toBeNull();

  fireEvent.click(ben);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Complete" }));
  expect(tasks.completeTask).toHaveBeenCalledExactlyOnceWith("task-ben");
});

// A real checkbox: the name stays put and the checked state says whether the
// task is complete, so unchecking a finished task is what reopens it.
test("names the completion checkbox the same way for active and completed tasks", async () => {
  renderWithQueries(<DonorTasks donorId="donor-anna" donorName="Anna" />);
  await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });

  const active = screen.getByRole("checkbox", {
    name: "Mark Call Anna complete",
    checked: false,
  });

  const completed = screen.getByRole("checkbox", {
    name: "Mark Thank Cara complete",
    checked: true,
  });

  expect(screen.queryByRole("checkbox", { name: /^Complete / })).toBeNull();

  fireEvent.click(completed);
  expect(tasks.reopenTask).toHaveBeenCalledExactlyOnceWith("task-cara");
  expect(tasks.completeTask).not.toHaveBeenCalled();

  fireEvent.click(active);
  expect(tasks.completeTask).toHaveBeenCalledExactlyOnceWith("task-anna");
});
