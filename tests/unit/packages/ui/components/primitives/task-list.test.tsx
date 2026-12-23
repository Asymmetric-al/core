// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TaskList } from "../../../../../../packages/ui/components/primitives/task-list";
import type { TaskListGroup } from "../../../../../../packages/ui/components/primitives/task-list";
import type { ComponentProps } from "react";

afterEach(cleanup);

function PlainLink({ children, ...props }: ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}

const GROUPS: TaskListGroup[] = [
  {
    key: "prepare",
    title: "Prepare",
    tasks: [
      {
        key: "room",
        title: "Book the room",
        summary: "Reserve a room for the day.",
        status: { tone: "success", icon: <svg />, text: "Done" },
        updated: "Last updated by Amara Okafor, 3 March 2027",
        link: { text: "Open booking", render: <PlainLink href="#room" /> },
      },
      {
        key: "food",
        title: "Order food",
        summary: "Choose a menu.",
        status: {
          tone: "warning",
          icon: <svg />,
          text: "Needs attention",
        },
        updated: "Last updated by Lucas Silva, 4 March 2027",
        link: { text: "Open menu", render: <PlainLink href="#food" /> },
      },
    ],
  },
  {
    key: "day",
    title: "On the day",
    tasks: [
      {
        key: "doors",
        title: "Open the doors",
        summary: "Let people in.",
        status: {
          tone: "neutral",
          icon: <svg />,
          text: "Cannot start yet",
        },
        updated: "Last updated by Amara Okafor, 5 March 2027",
        blockedReason: "Order food must be done first.",
        link: { text: "Open doors plan", render: <PlainLink href="#doors" /> },
      },
    ],
  },
];

const task = (title: string) => {
  const item = screen.getByText(title).closest("li");
  expect(item).not.toBeNull();

  return within(item ?? document.body);
};

describe("TaskList", () => {
  it("shows the caller's groups in order, each a list named by its heading", () => {
    render(<TaskList groups={GROUPS} headingLevel={3} />);

    expect(
      screen
        .getAllByRole("heading", { level: 3 })
        .map(({ textContent }) => textContent),
    ).toEqual(["Prepare", "On the day"]);
    expect(
      within(screen.getByRole("list", { name: "Prepare" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(2);
    expect(
      within(screen.getByRole("list", { name: "On the day" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(1);
  });

  it("shows a task's status as colour, icon and words, with its line, link and last update", () => {
    render(<TaskList groups={GROUPS} />);

    const food = task("Order food");
    const status = food.getByText("Needs attention");
    expect(status.getAttribute("data-variant")).toBe("warning");
    expect(
      status.querySelector("svg")?.closest('[aria-hidden="true"]'),
    ).not.toBeNull();
    expect(food.getByText("Choose a menu.")).not.toBeNull();
    expect(
      food.getByText("Last updated by Lucas Silva, 4 March 2027"),
    ).not.toBeNull();

    const link = food.getByRole("link", { name: "Open menu" });
    expect(link.getAttribute("href")).toBe("#food");
    expect(link.getAttribute("aria-describedby")).toBe(
      food.getByText("Order food").id,
    );
  });

  it("shows why a task cannot start beside its link, and has no button for it", () => {
    render(<TaskList groups={GROUPS} />);

    const doors = task("Open the doors");
    expect(doors.getByText("Cannot start yet")).not.toBeNull();
    expect(doors.getByText("Order food must be done first.")).not.toBeNull();
    expect(
      doors.getByText("Last updated by Amara Okafor, 5 March 2027"),
    ).not.toBeNull();
    expect(
      doors.getByRole("link", { name: "Open doors plan" }).getAttribute("href"),
    ).toBe("#doors");
    expect(doors.queryByRole("button")).toBeNull();
    expect(document.querySelector("[disabled], [aria-disabled]")).toBeNull();
  });

  it("has no control to assign a task", () => {
    render(<TaskList groups={GROUPS} />);

    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("adds no words of its own", () => {
    const { container } = render(<TaskList groups={GROUPS} />);

    const given = GROUPS.flatMap((group) => [
      group.title,
      ...group.tasks.flatMap((entry) => [
        entry.title,
        entry.status.text,
        entry.summary,
        ...(entry.blockedReason ? [entry.blockedReason] : []),
        entry.updated,
        entry.link.text,
      ]),
    ]);

    let left = container.textContent ?? "";

    for (const words of given) {
      expect(left).toContain(words);
      left = left.replace(words, "");
    }

    expect(left.trim()).toBe("");
  });
});
