/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
  loading: false,
  deleteTask: (async () => true) as (id: string) => Promise<unknown>,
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
    loading: tasks.loading,
    error: null,
    filteredTasks: tasks.data,
    stats: {
      notStarted: tasks.data.length,
      inProgress: 0,
      completed: 0,
      overdue: 0,
      dueToday: 0,
    },
    deleteTask: tasks.deleteTask,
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

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

beforeEach(() => {
  tasks.data = [task];
  tasks.notSetUp = false;
  tasks.loading = false;
  tasks.deleteTask = async () => true;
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

const titleValue = () =>
  (screen.getByRole("textbox", { name: /Title/ }) as HTMLInputElement).value;

it("2884 F5: the first read refused while Add task is open hides the dialog under the notice and keeps the typed title for when the page comes back (red: the page unmounted and the title was lost)", async () => {
  tasks.data = [];
  tasks.loading = true;
  const view = render(<TasksPage />);
  fireEvent.click(screen.getByRole("button", { name: "Add task" }));
  await screen.findByRole("dialog", { name: "Create Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Typed while loading" },
  });
  tasks.loading = false;
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  tasks.notSetUp = false;
  view.rerender(<TasksPage />);
  await screen.findByRole("dialog", { name: "Create Task" });
  expect(titleValue()).toBe("Typed while loading");
});

it("2884 F5: under the notice the edit dialog is out of the accessibility tree, and when the page comes back it is the same task with what was typed (red: the edit dialog stayed open over the notice)", async () => {
  const view = render(<TasksPage />);
  fireEvent.click(screen.getByRole("button", { name: "Edit Call partner" }));
  await screen.findByRole("dialog", { name: "Edit Task" });
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call the Lees" },
  });
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  tasks.notSetUp = false;
  view.rerender(<TasksPage />);
  await screen.findByRole("dialog", { name: "Edit Task" });
  expect(titleValue()).toBe("Call the Lees");
});

it("2884 F8: a refusal on the first load is carried by one status region that was on the page before its text changed (red: the region was replaced, already holding its text)", async () => {
  tasks.loading = true;
  const view = render(<TasksPage />);
  const region = screen.getByTestId("worker-record-status");
  expect(region.textContent).toBe("");
  tasks.loading = false;
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  await screen.findByTestId("worker-record-not-set-up");
  expect(screen.getByTestId("worker-record-status")).toBe(region);
  expect(region.textContent).not.toBe("");
  expect(screen.getAllByTestId("worker-record-status")).toHaveLength(1);
});

it("2884 F8: when the notice replaces a page in use, the notice takes focus and the status region says nothing, so the sentence is said once", async () => {
  const view = render(<TasksPage />);
  const region = screen.getByTestId("worker-record-status");
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  const notice = await screen.findByTestId("worker-record-not-set-up");
  await waitFor(() => expect(document.activeElement).toBe(notice));
  expect(screen.getByTestId("worker-record-status")).toBe(region);
  expect(region.textContent).toBe("");
});

it("2884 F8: a delete refused as not set up leaves no stale delete error behind (red: the error came back with the page)", async () => {
  tasks.deleteTask = async () => "not_set_up";
  const view = render(<TasksPage />);
  fireEvent.click(screen.getByLabelText("List view"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Actions for Call partner" })[0]!,
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete task" }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
  tasks.notSetUp = true;
  view.rerender(<TasksPage />);
  await screen.findByTestId("worker-record-not-set-up");
  tasks.notSetUp = false;
  view.rerender(<TasksPage />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    screen.queryByText("Could not delete this task. Please try again."),
  ).toBeNull();
});
