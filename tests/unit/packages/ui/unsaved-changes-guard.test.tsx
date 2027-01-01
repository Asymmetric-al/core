// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import { UnsavedChangesGuard } from "../../../../packages/ui/components/primitives/unsaved-changes-guard";

// Each click on a link, and whether it was let through to navigate.
let clicks: { href: string; allowed: boolean }[] = [];

const follow = vi.fn<(href: string) => void>();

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
  follow.mockReset();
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
      <UnsavedChangesGuard when={dirty} follow={follow} />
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

function PageThatSaves({
  save,
  discard,
  menu = true,
}: {
  save: () => Promise<boolean>;
  discard?: () => void;
  menu?: boolean;
}) {
  return (
    <>
      {menu ? <a href="/tasks?status=open#today">Tasks</a> : null}
      <UnsavedChangesGuard
        when
        follow={follow}
        onSave={save}
        onDiscard={discard}
      />
    </>
  );
}

test("offers to save, and follows the link only once that worked", async () => {
  const answers = [false, true];

  const save = vi.fn(
    async () => await Promise.resolve(answers.shift() ?? true),
  );

  const discard = vi.fn<() => void>();
  render(<PageThatSaves save={save} discard={discard} />);

  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  await screen.findByRole("alertdialog", { name: "Save your changes?" });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(clicks).toEqual([
    { href: "/tasks?status=open#today", allowed: false },
  ]);

  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(clicks.at(-1)).toEqual({
      href: "/tasks?status=open#today",
      allowed: true,
    }),
  );
  expect(save).toHaveBeenCalledTimes(2);
  expect(discard).not.toHaveBeenCalled();
});

test("discards what the page holds before it follows the link", async () => {
  const save = vi.fn(async () => await Promise.resolve(true));
  const discard = vi.fn<() => void>();
  render(<PageThatSaves save={save} discard={discard} />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() =>
    expect(clicks.at(-1)).toEqual({
      href: "/tasks?status=open#today",
      allowed: true,
    }),
  );
  expect(discard).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

test("goes where a link led that its closed menu took away", async () => {
  const save = vi.fn(async () => await Promise.resolve(true));
  const view = render(<PageThatSaves save={save} />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  await screen.findByRole("alertdialog", { name: "Save your changes?" });
  view.rerender(<PageThatSaves save={save} menu={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(follow).toHaveBeenCalledExactlyOnceWith("/tasks?status=open#today"),
  );
});

test("lets the writer stay while a save runs, and doesn’t leave after it", async () => {
  const saved = Promise.withResolvers<boolean>();
  render(<PageThatSaves save={async () => await saved.promise} />);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await screen.findByRole("button", { name: "Saving…" });
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  saved.resolve(true);
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  await screen.findByRole("button", { name: "Save" });
  expect(clicks.map(({ allowed }) => allowed)).toEqual([false, false]);
});

test("stays on the page when the save breaks", async () => {
  const report = vi.fn<(error: unknown) => void>();
  vi.stubGlobal("reportError", report);
  render(
    <PageThatSaves
      save={async () => await Promise.reject(new Error("Broken"))}
    />,
  );
  fireEvent.click(screen.getByRole("link", { name: "Tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(report).toHaveBeenCalledOnce();
  expect(clicks.map(({ allowed }) => allowed)).toEqual([false]);
  vi.unstubAllGlobals();
});
