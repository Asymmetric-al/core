// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { assert, afterEach, beforeEach, expect, test } from "vitest";

import { UnsavedChangesGuard } from "../../../../packages/ui/components/primitives/unsaved-changes-guard";

// Each click on a link, and whether it was let through to navigate.
let clicks: { href: string; allowed: boolean }[] = [];

const record = (event: MouseEvent) => {
  assert.instanceOf(event.target, Element);
  const link = event.target.closest("a");

  if (link) {
    clicks.push({
      href: link.getAttribute("href") ?? "",
      allowed: !event.defaultPrevented,
    });
  }

  // jsdom can't navigate; stop it from trying once recorded.
  event.preventDefault();
};

beforeEach(() => {
  clicks = [];
  document.addEventListener("click", record);
});

afterEach(() => {
  document.removeEventListener("click", record);
  cleanup();
});

function Page({ dirty }: { dirty: boolean }) {
  return (
    <>
      <a href="/tasks">Tasks</a>
      <a href="https://example.org/elsewhere">Elsewhere</a>
      <UnsavedChangesGuard when={dirty} />
    </>
  );
}

test("holds an in-app link while changes are unsaved and follows it on request", async () => {
  render(<Page dirty />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  expect(clicks).toEqual([{ href: "/tasks", allowed: false }]);
  await expect(
    screen.findByRole("alertdialog", { name: "Leave without saving?" }),
  ).resolves.toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  await waitFor(() =>
    expect(clicks.at(-1)).toEqual({ href: "/tasks", allowed: true }),
  );
});

test("stays on the page when the writer keeps editing", async () => {
  render(<Page dirty />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(clicks).toEqual([{ href: "/tasks", allowed: false }]);
});

test("lets links through when nothing is unsaved, and never holds other sites", () => {
  const view = render(<Page dirty={false} />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  view.rerender(<Page dirty />);
  fireEvent.click(screen.getByRole("link", { name: "Elsewhere" }));
  expect(clicks).toEqual([
    { href: "/tasks", allowed: true },
    { href: "https://example.org/elsewhere", allowed: true },
  ]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
