/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";

import type { Task } from "@asym/lib/hooks/use-tasks";

const boundary = vi.hoisted(() => ({
  fetch: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@asym/lib/hooks", () => ({
  useAuth: () => ({ profile: { id: "missionary-test" } }),
}));
vi.mock("@asym/database/own-api", () => ({ ownApiFetch: boundary.fetch }));
vi.mock("sonner", () => ({
  toast: { success: boundary.success, error: boundary.error },
}));

const NOT_SET_UP = {
  error:
    "Your sign-in isn’t connected to a worker record in this organization yet.",
  code: "WORKER_RECORD_NOT_SET_UP",
};

const task: Task = {
  id: "task-dialog-fixture",
  missionary_id: "missionary-test",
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
    ([, init]) =>
      ((init as RequestInit | undefined)?.method ?? "GET") === "GET",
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
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  boundary.fetch.mockReset();
  boundary.success.mockReset();
  boundary.error.mockReset();
});

const saveRefused = () =>
  boundary.fetch.mockImplementation(
    async (_path: string, init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? Response.json({ donors: [], hasMore: false })
        : Response.json(NOT_SET_UP, { status: 409 }),
  );

it("2884 F5: a save refused as not set up hands the answer to the page with no toast; under the notice the dialog is gone, and when the page comes back it shows what was typed for the same task (red: the dialog closed itself, so the page could not bring it back)", async () => {
  saveRefused();
  render(<Page task={task} />);
  const title = await screen.findByRole("textbox", { name: /Title/ });
  expect((title as HTMLInputElement).value).toBe("Call partner");
  fireEvent.change(title, { target: { value: "Call the Lees" } });
  const save = screen.getByRole("button", { name: "Update Task" });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.click(save);
  await waitFor(() =>
    expect(screen.getByTestId("page-notice").textContent).toBe("not set up"),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(boundary.error).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Repair" }));
  const back = await screen.findByRole("dialog", { name: "Edit Task" });
  expect(back).toBeTruthy();
  expect(
    (screen.getByRole("textbox", { name: /Title/ }) as HTMLInputElement).value,
  ).toBe("Call the Lees");
});

it("2884 F5: a new task's typed title comes back with the page, and only Cancel empties it (red: opening reset the form)", async () => {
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
  expect(
    (screen.getByRole("textbox", { name: /Title/ }) as HTMLInputElement).value,
  ).toBe("Thank the Lees");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Open the dialog" }));
  await screen.findByRole("dialog", { name: "Create Task" });
  expect(
    (screen.getByRole("textbox", { name: /Title/ }) as HTMLInputElement).value,
  ).toBe("");
});

it("2884 F4: the dialog's read of partners refused as not set up reaches the page's notice once and is not asked again (red: the read was asked again and again with the dialog open)", async () => {
  boundary.fetch.mockImplementation(async () =>
    Response.json(NOT_SET_UP, { status: 409 }),
  );
  render(<Page />);
  await waitFor(() =>
    expect(screen.getByTestId("page-notice").textContent).toBe("not set up"),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(reads()).toHaveLength(1);
});

it("2884 F4: any other failure of that read is shown in the dialog with a way to try again, and is not retried by itself (red: retried in a loop and said nothing)", async () => {
  boundary.fetch.mockImplementation(async () =>
    Response.json({ error: "down" }, { status: 500 }),
  );
  render(<Page />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText("Couldn’t load your partners.")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(reads()).toHaveLength(1);
  boundary.fetch.mockImplementation(async () =>
    Response.json({ donors: [], hasMore: false }),
  );
  fireEvent.click(retry);
  await waitFor(() => expect(reads()).toHaveLength(2));
  await waitFor(() =>
    expect(screen.queryByText("Couldn’t load your partners.")).toBeNull(),
  );
});

it("2884 F4: the read is abandoned when the dialog closes (red: it ran on with nothing to show it)", async () => {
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
