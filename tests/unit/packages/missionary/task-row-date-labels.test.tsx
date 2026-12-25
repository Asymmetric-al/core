// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TaskRow } from "../../../../packages/missionary/components/task-row";

import type { Task } from "../../../../packages/missionary/types";

const NOW = new Date(2026, 11, 20, 10, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function localDay(month: number, day: number, year = 2026) {
  return new Date(year, month, day, 12, 0, 0).toISOString();
}

function byFullText(text: string) {
  return (_content: string, element: Element | null) =>
    element?.textContent === text &&
    [...element.children].every((child) => child.textContent !== text);
}

function renderRow(overrides: Partial<Task>) {
  const task: Task = {
    id: "task-1",
    title: "Call Avery Brooks",
    task_type: "call",
    status: "in_progress",
    priority: "high",
    sort_key: 1,
    is_auto_generated: true,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };

  render(
    <TaskRow
      task={task}
      index={0}
      onComplete={vi.fn<() => void>()}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );
}

test("names the due date and the reminder date apart", () => {
  renderRow({
    due_date: localDay(0, 11, 2027),
    reminder_date: localDay(11, 25),
  });

  expect(screen.getByText(byFullText("Due Jan 11"))).toBeTruthy();
  expect(screen.getByText(byFullText("Reminder Dec 25"))).toBeTruthy();
  expect(screen.queryByText(byFullText("Jan 11"))).toBeNull();
  expect(screen.queryByText(byFullText("Dec 25"))).toBeNull();
  expect(screen.getByText("High")).toBeTruthy();
  expect(screen.getByText("Auto")).toBeTruthy();
  expect(screen.getByText("In progress")).toBeTruthy();
});

test.each([
  ["today", localDay(11, 20), "Due today"],
  ["tomorrow", localDay(11, 21), "Due tomorrow"],
  ["later this week", localDay(11, 23), "Due Wednesday"],
  ["after this week", localDay(11, 30), "Due Dec 30"],
])("labels a date due %s as a due date", (_when, dueDate, label) => {
  renderRow({ due_date: dueDate });

  expect(screen.getByText(label)).toBeTruthy();
});

test("keeps the missed date on an overdue task", () => {
  renderRow({ due_date: localDay(11, 1) });

  expect(screen.getByText("Overdue · Dec 1")).toBeTruthy();
});

test("leaves dates off completed tasks and the urgency off deferred ones", () => {
  renderRow({
    status: "completed",
    due_date: localDay(11, 1),
    reminder_date: localDay(11, 25),
  });

  expect(screen.queryByText(/^Due |^Overdue|^Reminder /)).toBeNull();
  cleanup();

  renderRow({ status: "deferred", due_date: localDay(11, 1) });

  expect(screen.queryByText(/^Due |^Overdue/)).toBeNull();
});
