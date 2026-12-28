// @vitest-environment jsdom

import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { toast } from "sonner";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { TaskKanbanBoard } from "../../../../packages/missionary/components/task-kanban-board";

import type { Task, TaskStatus } from "../../../../packages/missionary/types";

configure({ asyncUtilTimeout: 5000 });

type BoardProps = React.ComponentProps<typeof TaskKanbanBoard>;

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

vi.stubGlobal("IntersectionObserver", NoopObserver);

if (!("ResizeObserver" in globalThis)) {
  vi.stubGlobal("ResizeObserver", NoopObserver);
}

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

Object.defineProperty(document, "getAnimations", {
  configurable: true,
  value: () => [],
});

function makeTask(id: string, title: string, status: TaskStatus): Task {
  return {
    id,
    title,
    task_type: "call",
    status,
    priority: "none",
    sort_key: 100,
    is_auto_generated: false,
    created_at: "2026-10-04T00:00:00Z",
    updated_at: "2026-10-04T00:00:00Z",
  };
}

const savesMove: BoardProps["onMoveTask"] = async () => true;

function listen(): string[] {
  const heard: string[] = [];

  const spoken = () =>
    document.querySelector('[data-ui-sdk-announcer=""]')?.textContent ?? "";

  let last = spoken();

  const observer = new MutationObserver(() => {
    const said = spoken();

    if (said && said !== last) {
      heard.push(said);
    }

    last = said;
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  onTestFinished(() => observer.disconnect());

  return heard;
}

const START = [
  makeTask("anna", "Call Anna", "not_started"),
  makeTask("ben", "Email Ben", "not_started"),
  makeTask("cara", "Thank Cara", "waiting"),
  makeTask("dan", "Visit Dan", "waiting"),
];

function placed(
  tasks: Task[],
  id: string,
  status: TaskStatus,
  index: number,
): Task[] {
  const moving = tasks.find((task) => task.id === id);

  if (!moving) {
    return tasks;
  }

  const column = tasks.filter(
    (task) => task.status === status && task.id !== id,
  );

  column.splice(index, 0, { ...moving, status });

  return [
    ...tasks.filter((task) => task.status !== status && task.id !== id),
    ...column,
  ];
}

function Board({
  answer = savesMove,
  ...props
}: Partial<BoardProps> & { answer?: BoardProps["onMoveTask"] }) {
  const [tasks, setTasks] = React.useState(START);

  return (
    <TaskKanbanBoard
      tasks={tasks}
      onEditTask={vi.fn<BoardProps["onEditTask"]>()}
      onCompleteTask={vi.fn<(task: Task) => void>()}
      onDeleteTask={vi.fn<BoardProps["onDeleteTask"]>()}
      {...props}
      onMoveTask={async (id, status, index) => {
        const result = await answer(id, status, index);

        if (result === true) {
          setTasks((current) => placed(current, id, status, index));
        }

        return result;
      }}
    />
  );
}

const menuButton = (title: string) =>
  screen.getByRole("button", { name: `Actions for ${title}` });

async function choose(title: string, item: string) {
  menuButton(title).focus();
  fireEvent.click(menuButton(title));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

async function select(label: string, option: string) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(item, { pointerType: "mouse" });
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
}

const moveButton = () => screen.getByRole("button", { name: "Move task" });

const cardsIn = (column: string) =>
  within(screen.getByRole("region", { name: column }))
    .queryAllByRole("heading", { level: 4 })
    .map((heading) => heading.textContent);

afterEach(cleanup);

test("View partner on a card opens that partner, not only the list", async () => {
  render(
    <Board
      tasks={[
        {
          ...makeTask("anna", "Call Anna", "not_started"),
          donor_id: "donor 1",
          donor: {
            id: "donor 1",
            name: "Avery Lopez",
            email: null,
            avatar_url: null,
          },
        },
      ]}
    />,
  );
  fireEvent.click(menuButton("Call Anna"));

  const link = await screen.findByRole("menuitem", { name: "View partner" });
  expect(link.getAttribute("href")).toBe("/donors?partner=donor%201");
});

test("the card menu offers edit, move, done and delete, and each acts on that card", async () => {
  const onEditTask = vi.fn<BoardProps["onEditTask"]>();
  const onCompleteTask = vi.fn<(task: Task) => void>();
  const onDeleteTask = vi.fn<BoardProps["onDeleteTask"]>();

  render(
    <Board
      onEditTask={onEditTask}
      onCompleteTask={onCompleteTask}
      onDeleteTask={onDeleteTask}
    />,
  );
  fireEvent.click(menuButton("Email Ben"));

  expect(
    (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
  ).toEqual(["Edit task", "Move to…", "Mark done", "Delete task"]);

  fireEvent.click(screen.getByRole("menuitem", { name: "Edit task" }));
  expect(onEditTask).toHaveBeenCalledWith(START[1]);

  await choose("Email Ben", "Mark done");
  expect(onCompleteTask).toHaveBeenCalledWith(START[1]);

  await choose("Email Ben", "Delete task");
  expect(onDeleteTask).toHaveBeenCalledWith(START[1]);
});

test("moving by menu sends the drag's request, says the result once and leaves focus on the card", async () => {
  const answer = vi.fn<BoardProps["onMoveTask"]>(async () => true);
  render(<Board answer={answer} />);
  const heard = listen();
  await choose("Call Anna", "Move to…");
  await screen.findByRole("dialog", { name: "Move task" });

  await select("Column", "Waiting");
  await select("Place", "Position 2, after Thank Cara");
  fireEvent.click(moveButton());

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(answer.mock.calls).toEqual([["anna", "waiting", 1]]);
  expect(cardsIn("Waiting")).toEqual(["Thank Cara", "Call Anna", "Visit Dan"]);

  await waitFor(() =>
    expect(heard).toEqual(["Moved Call Anna to Waiting, position 2 of 3."]),
  );

  await waitFor(() =>
    expect(document.activeElement).toBe(menuButton("Call Anna")),
  );
});

test("moving inside a column counts places without the card itself", async () => {
  const answer = vi.fn<BoardProps["onMoveTask"]>(async () => true);
  render(<Board answer={answer} />);
  await choose("Call Anna", "Move to…");
  await screen.findByRole("dialog", { name: "Move task" });

  expect(screen.getByText("The task is at this place now.")).toBeTruthy();
  fireEvent.click(moveButton());
  expect(answer).not.toHaveBeenCalled();

  await select("Place", "Position 2, after Email Ben");
  expect(screen.queryByText("The task is at this place now.")).toBeNull();
  fireEvent.click(moveButton());

  await waitFor(() =>
    expect(cardsIn("To do")).toEqual(["Email Ben", "Call Anna"]),
  );
  expect(answer.mock.calls).toEqual([["anna", "not_started", 1]]);
});

test("a second press while the move runs sends nothing, and Escape does not hide it", async () => {
  let finish: (moved: boolean) => void = () => undefined;

  const answer = vi.fn<BoardProps["onMoveTask"]>(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  render(<Board answer={answer} />);
  await choose("Call Anna", "Move to…");
  const dialog = await screen.findByRole("dialog", { name: "Move task" });
  await select("Column", "Done");
  fireEvent.click(moveButton());

  const running = await screen.findByRole("button", { name: "Moving…" });
  fireEvent.click(running);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "Move task" })).toBeTruthy();

  finish(true);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(answer).toHaveBeenCalledOnce();
  expect(cardsIn("Done")).toEqual(["Call Anna"]);
});

test.each([
  {
    name: "an unknown answer",
    refusal: { reason: "failed", message: "We couldn’t tell. Try again." },
    said: "We couldn’t tell. Try again.",
  },
  {
    name: "a conflict",
    refusal: { reason: "changed", message: "Not saved" },
    said: "This task was changed in the meantime. It was not moved. You can move it again from where it is now.",
  },
] as const)(
  "$name is said in the dialog, which keeps the choice for another try",
  async ({ refusal, said }) => {
    const answer = vi
      .fn<BoardProps["onMoveTask"]>()
      .mockResolvedValueOnce({ saved: false, ...refusal })
      .mockResolvedValueOnce(true);

    render(<Board answer={answer} />);
    const heard = listen();
    await choose("Call Anna", "Move to…");
    await screen.findByRole("dialog", { name: "Move task" });
    await select("Column", "Waiting");
    fireEvent.click(moveButton());

    const problem = await screen.findByText(said);
    expect(problem.closest('[role="alert"]')).toBeTruthy();
    expect(heard.filter((words) => words.includes("Waiting"))).toEqual([]);

    fireEvent.click(moveButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(answer.mock.calls).toEqual([
      ["anna", "waiting", 0],
      ["anna", "waiting", 0],
    ]);
    await waitFor(() =>
      expect(heard.filter((words) => words.includes("Waiting"))).toEqual([
        "Moved Call Anna to Waiting, position 1 of 3.",
      ]),
    );
  },
);

test("a task deleted in the meantime closes the dialog and says so once", async () => {
  const toastError = vi.spyOn(toast, "error");
  toastError.mockClear();

  render(
    <Board
      answer={async () => ({
        saved: false,
        reason: "gone",
        message: "This task was deleted.",
      })}
    />,
  );
  await choose("Call Anna", "Move to…");
  await screen.findByRole("dialog", { name: "Move task" });
  await select("Column", "Waiting");
  fireEvent.click(moveButton());

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(toastError.mock.calls.map(([message]) => message)).toEqual([
    "This task was deleted.",
  ]);
});

test("a second refusal from the menu takes the first one's notice away", async () => {
  const toastError = vi.spyOn(toast, "error");
  const toastDismiss = vi.spyOn(toast, "dismiss");
  toastError.mockClear();
  toastDismiss.mockClear();

  render(
    <Board
      answer={async () => ({
        saved: false,
        reason: "gone",
        message: "This task was deleted.",
      })}
    />,
  );

  for (const refusals of [1, 2]) {
    await choose("Call Anna", "Move to…");
    await screen.findByRole("dialog", { name: "Move task" });
    await select("Column", "Waiting");
    fireEvent.click(moveButton());
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(refusals));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  const [first, second] = toastError.mock.results.flatMap((result) =>
    result.type === "return" ? [result.value] : [],
  );

  expect(second).toBeDefined();
  expect(second).not.toBe(first);
  expect(toastDismiss.mock.calls).toEqual([[first]]);
});

test("focus waits in the dialog while the move runs and returns to Move task after a refusal", async () => {
  let finish: (refusal: Awaited<ReturnType<typeof savesMove>>) => void = () =>
    undefined;

  render(
    <Board
      answer={() =>
        new Promise((resolve) => {
          finish = resolve;
        })
      }
    />,
  );
  await choose("Call Anna", "Move to…");
  const dialog = await screen.findByRole("dialog", { name: "Move task" });
  await select("Column", "Waiting");
  moveButton().focus();
  fireEvent.click(moveButton());
  await screen.findByRole("button", { name: "Moving…" });
  expect(document.activeElement).toBe(dialog.querySelector("form"));

  finish({ saved: false, reason: "failed", message: "Not now" });
  await screen.findByText("Not now");
  expect(document.activeElement).toBe(moveButton());
});
