// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TaskTable } from "../../../../packages/missionary/components/tasks/task-table";

afterEach(cleanup);

test("names the task table and its actions column", () => {
  render(
    <TaskTable
      tasks={[]}
      selectedTaskIds={[]}
      onToggleSelection={vi.fn<() => void>()}
      onSelectAll={vi.fn<() => void>()}
      onTaskClick={vi.fn<() => void>()}
      onStatusChange={vi.fn<() => void>()}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );
  expect(screen.getByRole("table", { name: "Tasks" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();
});
