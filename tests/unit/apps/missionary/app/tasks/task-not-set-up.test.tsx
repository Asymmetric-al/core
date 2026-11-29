/** @vitest-environment jsdom */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import TasksPage from "../../../../../../apps/missionary/app/tasks/page-client";

import type { Task } from "@asym/lib/hooks/use-tasks";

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

const tasks = vi.hoisted(() => ({
  data: [] as Task[],
  notSetUp: false,
}));

const task: Task = {
  id: "task-unset-fixture",
  missionary_id: "missionary-unset-fixture",
  title: "Call partner",
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
};

vi.mock("@asym/lib/hooks", () => ({
  useAuth: () => ({ profile: null }),
  useTasks: () => ({
    tasks: tasks.data,
    notSetUp: tasks.notSetUp,
    loading: false,
    error: null,
    filteredTasks: tasks.data,
    stats: {
      notStarted: tasks.data.length,
      inProgress: 0,
      completed: 0,
      overdue: 0,
      dueToday: 0,
    },
    deleteTask: vi.fn(),
    refresh: vi.fn(),
    completeTask: vi.fn(),
    reopenTask: vi.fn(),
    moveTask: vi.fn(),
    markNotSetUp: vi.fn(),
  }),
}));
vi.mock("@asym/database/supabase", () => ({
  createBrowserClient: () => ({}),
}));
vi.mock("@asym/env", () => ({
  clientEnv: { NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED: false },
}));

beforeEach(() => {
  tasks.data = [task];
  tasks.notSetUp = false;
});
afterEach(cleanup);

it("shows the notice in place of a Tasks page in use, gives it focus, and keeps the page mounted under it, so nothing typed there is lost (WP7 1d, issue 2835 items 2 and 4; red: the page unmounts and the notice takes no focus)", async () => {
  const view = render(<TasksPage />);
  expect(screen.getAllByText("Call partner").length).toBeGreaterThan(0);
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  const notice = await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(document.activeElement).toBe(notice));
  const kept = screen.getAllByText("Call partner");
  expect(kept.every((node) => node.closest("[hidden]") !== null)).toBe(true);
});
