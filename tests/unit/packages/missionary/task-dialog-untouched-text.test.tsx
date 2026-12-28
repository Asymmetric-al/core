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
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { TaskDialog } from "../../../../packages/missionary/components/task-dialog";
import type { Task } from "../../../../packages/missionary/types";

const TEXT_FIELDS = z.object({
  title: z.string().optional(),
  description: z.string().nullable().optional(),
  priority: z.string(),
});

const STORED = "Notes from the visit. ".repeat(200);

const cutTask: Task = {
  id: "task-1",
  title: "Call existing partner",
  description: STORED.slice(0, 2000),
  description_cut: true,
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  is_auto_generated: false,
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function editTask(task: Task) {
  const saved: z.infer<typeof TEXT_FIELDS>[] = [];

  const keep = async (init: RequestInit) => {
    saved.push(TEXT_FIELDS.parse(await new Response(init.body).json()));

    return Response.json({ task });
  };

  serveWorkspace("missionary-1", (path, init) => {
    if (path === "/api/missionary/donors?limit=100&offset=0&view=task-picker") {
      return Response.json({ donors: [], hasMore: false, nextOffset: null });
    }

    return init.method === "PATCH" && path === "/api/missionary/tasks/task-1"
      ? keep(init)
      : undefined;
  });
  await act(async () => {
    render(<TaskDialog open task={task} onOpenChange={vi.fn<() => void>()} />);
  });

  return async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update Task" }));
    await waitFor(() => expect(saved).toHaveLength(1));

    return saved[0];
  };
}

test("leaves a cut description out of a save that did not change it", async () => {
  const save = await editTask(cutTask);
  fireEvent.change(screen.getByRole("textbox", { name: /Title/ }), {
    target: { value: "Call them on Friday" },
  });
  const body = await save();
  expect(body).toMatchObject({ title: "Call them on Friday" });
  expect(body).not.toHaveProperty("description");
});

test("leaves an untouched title out of a save, and sends a changed description", async () => {
  const save = await editTask(cutTask);
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
    target: { value: "A new note" },
  });
  const body = await save();
  expect(body).toMatchObject({ description: "A new note" });
  expect(body).not.toHaveProperty("title");
});

test("clears a description the missionary emptied", async () => {
  const save = await editTask({ ...cutTask, description_cut: false });
  fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
    target: { value: "" },
  });
  await expect(save()).resolves.toMatchObject({ description: null });
});

test("says when only the beginning of a description is shown", async () => {
  await editTask(cutTask);
  expect(
    screen.getByText(
      "Only the first 2,000 characters are shown. If you change them, they replace the whole description.",
    ),
  ).toBeTruthy();
  cleanup();
  await editTask({ ...cutTask, description_cut: false });
  expect(screen.queryByText(/Only the first 2,000 characters/)).toBeNull();
});
