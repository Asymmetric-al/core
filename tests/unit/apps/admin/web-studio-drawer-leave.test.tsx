// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeStudio,
  connectStudio,
  disconnected,
  failed,
  formStatePace,
  held,
  openStudioEditor,
  PageLink,
  pass,
  payloadForm,
  saved,
  type,
} from "./web-studio-payload-editor";

const original = "22222222-2222-4222-8222-222222222222";
const copy = "22222222-2222-4222-8222-222222222223";
let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
});

afterEach(closeStudio);

async function openDrawer(editBehind = false) {
  await openStudioEditor({
    summaryField: <PageLink id={original} name="Open page" />,
  });

  if (editBehind) {
    type("title", "Behind");
  }

  fireEvent.click(screen.getByRole("button", { name: "Open page" }));
  await pass(500);

  return within(screen.getByRole("dialog"));
}

type Editor = Pick<typeof screen, "getByRole" | "getByText">;

const title = (editor: Editor) =>
  editor.getByRole("textbox", { name: /^Title/ });

const more = (editor: Editor) =>
  editor.getByRole("button", { name: /more options.*document/i });

async function choose(editor: Editor, action: "create" | "duplicate") {
  const button = more(editor);

  const popup = document.querySelector(
    `[id="${button.getAttribute("aria-controls")}"]`,
  );

  if (!popup) {
    throw new Error("Missing document options");
  }

  Object.defineProperties(popup, {
    showPopover: { value: vi.fn(), configurable: true },
    hidePopover: { value: vi.fn(), configurable: true },
  });
  button.focus();
  fireEvent.click(button);
  await pass(50);

  const item = editor.getByText(
    action === "create" ? /create new/i : /^duplicate$/i,
    {
      selector: `#action-${action} .popup-button-list__label`,
    },
  );

  expect(button.getAttribute("aria-expanded")).toBe("true");
  item.closest("button")?.focus();
  fireEvent.click(item);
  await pass(200);
}

async function pendingAutosave(answer = failed(503)) {
  const drawer = await openDrawer();

  network.answers.push(answer);
  fireEvent.change(title(drawer), { target: { value: "Retry needed" } });
  await pass(2500);
  expect(network.saves).toHaveLength(1);
  expect(network.saves[0]?.url).toContain(original);

  return drawer;
}

const question = (name: string) =>
  screen.getByRole("button", { name, hidden: true });

describe("leaving a document", () => {
  it("keeps the text and retries after Stay on Create New", async () => {
    const drawer = await pendingAutosave();
    await choose(drawer, "create");
    fireEvent.click(question("Stay on this page"));
    await pass(12_000);
    expect(title(drawer)).toHaveProperty("value", "Retry needed");
    expect(
      network.saves.map(({ body, method }) => [method, body.title]),
    ).toEqual([
      ["PATCH", "Retry needed"],
      ["PATCH", "Retry needed"],
    ]);
    expect(network.saves[1]?.url).toContain(original);
  });

  it("opens the empty form and stops the retry after Leave on Create New", async () => {
    const drawer = await pendingAutosave();
    act(() => payloadForm().setModified(false));
    await choose(drawer, "create");
    fireEvent.click(question("Leave anyway"));
    await pass(12_000);
    expect(title(drawer)).toHaveProperty("value", "");
    expect(network.saves).toHaveLength(1);
  });

  it("asks about new typing even before autosave starts", async () => {
    const drawer = await openDrawer();
    fireEvent.change(title(drawer), { target: { value: "Keep this" } });
    await choose(drawer, "create");
    const stay = question("Stay on this page");

    stay.focus();
    expect(document.activeElement).toBe(stay);
    fireEvent.click(stay);
    await pass(300);
    expect(more(drawer).getAttribute("aria-expanded")).toBe("false");
    await choose(drawer, "create");
    fireEvent.keyDown(question("Stay on this page"), {
      key: "Escape",
      keyCode: 27,
    });
    await pass(300);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(title(drawer)).toHaveProperty("value", "Keep this");
  });

  it("does not ask about the page behind a clean drawer", async () => {
    const drawer = await openDrawer(true);
    await choose(drawer, "create");
    expect(title(drawer)).toHaveProperty("value", "");
    expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
    await pass(3500);
    expect(network.saves.map(({ body }) => body.title)).toEqual(["Behind"]);
  });

  it.each(["running", "unanswered"])(
    "asks before duplicating while the autosave is %s",
    async (state) => {
      const drawer = await pendingAutosave(
        state === "running" ? held().answer : failed(503),
      );

      act(() => payloadForm().setModified(false));
      expect(payloadForm().modified).toBe(false);
      await choose(drawer, "duplicate");
      expect(network.saves).toHaveLength(1);
      const confirm = question("Duplicate without saving changes");

      network.answers.push((save) => saved({ ...save, url: `/pages/${copy}` }));
      fireEvent.click(confirm);
      await pass(500);
      expect(network.saves[1]?.url).toContain(`/${original}/duplicate`);
    },
  );
});

describe("copying a document", () => {
  it("blocks a full-page menu while waiting and leaves its label after refusal", async () => {
    await openStudioEditor({ collection: "navigation" });
    const label = screen.getByRole("textbox", { name: /^Label/ });
    const slow = held();

    type("label", "Keep my label");
    network.answers.push(slow.answer);
    await choose(screen, "duplicate");
    expect(network.saves).toHaveLength(0);
    fireEvent.click(question("Duplicate without saving changes"));
    await pass(100);
    expect(label.closest("[inert]")).not.toBeNull();
    slow.release(failed(403));
    await pass(200);
    expect(label.closest("[inert]")).toBeNull();
    expect(label).toHaveProperty("value", "Keep my label");
  });

  it("holds the original from the click until the copy opens", async () => {
    const drawer = await openDrawer();
    const before = title(drawer);
    const slow = held();
    network.answers.push(slow.answer);
    await choose(drawer, "duplicate");
    expect(network.saves[0]?.url).toContain(`/${original}/duplicate`);
    expect(before.closest("[inert]")).not.toBeNull();
    formStatePace.ms = 1500;
    slow.release((save) => saved({ ...save, url: `/pages/${copy}` }));
    await pass(300);
    expect(before.isConnected).toBe(true);
    expect(before.closest("[inert]")).not.toBeNull();
    await pass(1600);
    expect(before.isConnected).toBe(false);
    expect(title(drawer).closest("[inert]")).toBeNull();
    fireEvent.change(title(drawer), { target: { value: "New title" } });
    await pass(4500);
    expect(network.saves.at(-1)?.url).toContain(copy);
  });

  it.each(["a refusal", "no answer"])(
    "releases the original after %s",
    async (outcome) => {
      const drawer = await openDrawer();
      const before = title(drawer);
      const slow = held();
      network.answers.push(slow.answer);
      network.otherwise = disconnected;
      await choose(drawer, "duplicate");
      expect(before.closest("[inert]")).not.toBeNull();
      more(drawer).blur();
      slow.release(outcome === "a refusal" ? failed(403) : disconnected);
      await pass(outcome === "a refusal" ? 200 : 15_000);
      expect(before.closest("[inert]")).toBeNull();
      expect(before).toHaveProperty("value", "The title");
      expect(document.activeElement).toBe(more(drawer));
      network.otherwise = saved;
      fireEvent.change(before, { target: { value: "Still editing" } });
      await pass(3000);
      expect(network.saves.at(-1)?.body.title).toBe("Still editing");
      expect(network.saves.at(-1)?.url).toContain(original);
    },
  );
});
