/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  boundary.fetch.mockReset();
  boundary.success.mockReset();
  boundary.error.mockReset();
});

it("hands a not-set-up answer to the page, with no toast, and closes without clearing the task (WP7 1d, issue 2835 item 2; red: the 409's text toasted and the dialog left open)", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  boundary.fetch.mockImplementation(async (path: string, init?: RequestInit) =>
    (init?.method ?? "GET") === "GET"
      ? Response.json({ donors: [], hasMore: false })
      : Response.json(
          {
            error:
              "Your sign-in isn’t connected to a worker record in this organization yet.",
            code: "WORKER_RECORD_NOT_SET_UP",
          },
          { status: 409 },
        ),
  );
  const onOpenChange = vi.fn();
  const onNotSetUp = vi.fn();
  render(
    <TaskDialog open onOpenChange={onOpenChange} onNotSetUp={onNotSetUp} />,
  );
  const title = await screen.findByRole("textbox", { name: /Title/ });
  fireEvent.change(title, { target: { value: "Thank the Lees" } });
  const save = screen.getByRole("button", { name: "Create Task" });
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(onNotSetUp).toHaveBeenCalledTimes(1));
  expect(boundary.error).not.toHaveBeenCalled();
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect((title as HTMLInputElement).value).toBe("Thank the Lees");
});
