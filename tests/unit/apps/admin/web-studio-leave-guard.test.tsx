// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field,
  LEAVE_LINK,
  openStudioEditor,
  OPENED,
  pass,
  router,
  saved,
  type,
} from "./web-studio-payload-editor";

let network: ReturnType<typeof connectStudio>;

const invalid = failed(400, {
  errors: [
    {
      name: "ValidationError",
      message: "The following field is invalid: Title",
      data: { errors: [{ message: "Too long.", path: "title" }] },
    },
  ],
});

const stale = failed(409, {
  errors: [
    {
      message: "Stale",
      data: {
        code: "stale_document",
        collection: "pages",
        id: DOC,
        loadedAt: OPENED,
        savedAt: "2026-12-01T08:03:00.000Z",
      },
    },
  ],
});

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  router.push.mockClear();
  network = connectStudio();
});

afterEach(closeStudio);

const leaveButtons = () =>
  screen.queryAllByRole("button", { name: "Leave anyway", hidden: true });

async function followLink() {
  const link = screen.getByText("Another page");
  link.focus();
  const wentOn = fireEvent.click(link);
  await pass(300);

  return wentOn;
}

async function leaveAnyway() {
  const [button] = leaveButtons();

  if (!button) {
    throw new Error("Nothing asked");
  }

  fireEvent.click(button);
  await pass(300);
}

const pushed = () => router.push.mock.calls.map(([href]) => String(href));

describe("FR-88: leaving a page with unsaved text", () => {
  it("never asks when nothing is unsaved: on opening, and after a save", async () => {
    await openStudioEditor();
    expect(asksBeforeUnload()).toBe(false);

    type("title", "One");
    await pass(3000);
    expect(network.saves).toHaveLength(1);
    expect(asksBeforeUnload()).toBe(false);
    await followLink();
    expect(leaveButtons()).toHaveLength(0);
  });

  it("asks once while valid text waits to be saved, and goes on when the person says so", async () => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);

    expect(asksBeforeUnload()).toBe(true);
    await expect(followLink()).resolves.toBe(false);
    expect(leaveButtons()).toHaveLength(1);
    expect(pushed()).toEqual([]);

    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
    expect(leaveButtons()).toHaveLength(0);
  });

  it("asks exactly once while the form is invalid and Payload mounts its own guard", async () => {
    await openStudioEditor();
    network.answers.push(invalid);
    type("title", "One");
    await pass(3000);

    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
  });

  it("asks on a new page that was never saved", async () => {
    await openStudioEditor({ isNew: true });
    type("title", "One");
    await pass(5000);

    expect(network.saves).toHaveLength(0);
    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
  });

  it("keeps the question working while a retry runs under it", async () => {
    await openStudioEditor();
    network.otherwise = disconnected;
    type("title", "One");
    await pass(3000);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);

    const before = network.saves.length;
    await pass(16_000);
    expect(network.saves.length).toBeGreaterThan(before);
    expect(leaveButtons()).toHaveLength(1);

    await leaveAnyway();
    expect(pushed()).toEqual([`${window.location.origin}${LEAVE_LINK}`]);
  });

  it("asks at every moment of a failing save, in flight or between tries", async () => {
    await openStudioEditor();
    network.otherwise = async (save) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 3000);
      });

      return await failed(503)(save);
    };

    type("title", "One");

    for (let second = 0; second < 40; second += 1) {
      await pass(1000);
      expect(asksBeforeUnload()).toBe(true);
    }

    expect(network.saves.length).toBeGreaterThan(2);
  });

  it("stays on the page, with the text, when the person chooses to stay", async () => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    await followLink();
    fireEvent.click(
      screen.getByRole("button", { name: "Stay on this page", hidden: true }),
    );
    await pass(300);

    expect(leaveButtons()).toHaveLength(0);
    expect(pushed()).toEqual([]);
    expect(field("title").value).toBe("One");
  });

  it.each([
    ["a new tab", { ctrlKey: true }],
    ["the menu of another button", { button: 1 }],
  ])("does not ask for a click that opens %s", async (_name, init) => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    fireEvent.click(screen.getByText("Another page"), init);
    await pass(300);

    expect(leaveButtons()).toHaveLength(0);
  });

  it.each([
    ["a place on this page", { href: "#summary" }],
    [
      "an address that opens in a new tab",
      { href: LEAVE_LINK, target: "_blank" },
    ],
    ["a download", { download: "", href: LEAVE_LINK }],
  ])("does not ask for a link to %s", async (_name, attributes) => {
    await openStudioEditor();
    type("title", "One");
    await pass(100);
    const link = document.createElement("a");

    for (const [name, value] of Object.entries(attributes)) {
      link.setAttribute(name, value);
    }

    link.addEventListener("click", (event) => event.preventDefault());
    document.body.append(link);
    fireEvent.click(link);
    await pass(300);
    link.remove();

    expect(leaveButtons()).toHaveLength(0);
    expect(asksBeforeUnload()).toBe(true);
  });

  it("leaves a collection without drafts to Payload's one guard", async () => {
    await openStudioEditor({ collection: "navigation" });
    type("label", "Main menu");
    await pass(100);

    expect(asksBeforeUnload()).toBe(true);
    await followLink();
    expect(leaveButtons()).toHaveLength(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

test("raises no prompt for the one reload the stale notice begins, and asks again after it, because Reload is itself the choice to leave", async () => {
  await openStudioEditor();
  network.answers.push(stale);
  type("title", "One");
  await pass(3000);
  expect(asksBeforeUnload()).toBe(true);

  const prompts: boolean[] = [];
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    prompts.push(asksBeforeUnload(), asksBeforeUnload());
  });

  expect(prompts).toEqual([false, true]);
});

test("keeps the answer of a good save out of the question", async () => {
  await openStudioEditor();
  network.answers.push(failed(503), saved);
  type("title", "One");
  await pass(3000);
  expect(asksBeforeUnload()).toBe(true);
  await pass(5100);
  expect(asksBeforeUnload()).toBe(false);
});
