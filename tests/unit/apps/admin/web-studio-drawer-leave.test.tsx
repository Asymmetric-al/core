// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { WEB_STUDIO_SAVE_KEY_HEADER } from "../../../../apps/admin/src/cms/save-key";
import {
  DatePicker,
  ReactSelect,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  closeStudio,
  connectStudio,
  disconnected,
  DOC,
  failed,
  field as editorField,
  formStatePace,
  formStateServer,
  held,
  openStudioEditor,
  PageLink,
  pass,
  payloadForm,
  router,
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

async function openOptions(editor: Editor) {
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

  expect(button.getAttribute("aria-expanded")).toBe("true");

  return popup;
}

async function choose(editor: Editor, action: "create" | "duplicate") {
  await openOptions(editor);

  const item = editor.getByText(
    action === "create" ? /create new/i : /^duplicate$/i,
    {
      selector: `#action-${action} .popup-button-list__label`,
    },
  );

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

const openQuestion = () =>
  screen.queryByRole("alertdialog", {
    hidden: true,
    name: "Leave without saving",
  });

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
    expect(openQuestion()).toBeNull();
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
  it("omits Duplicate for menus, which are unique by purpose", async () => {
    await openStudioEditor({ collection: "navigation" });
    const popup = await openOptions(screen);
    expect(popup.querySelector("#action-duplicate")).toBeNull();
  });

  it("blocks a full-page form while waiting and leaves its title after refusal", async () => {
    await openStudioEditor({ collection: "forms" });
    const name = screen.getByRole("textbox", { name: /^Title/ });
    const slow = held();

    type("title", "Keep my title");
    network.answers.push(slow.answer);
    await choose(screen, "duplicate");
    expect(network.saves).toHaveLength(0);
    fireEvent.click(question("Duplicate without saving changes"));
    await pass(100);
    expect(name.closest("[inert]")).not.toBeNull();
    slow.release(failed(403));
    await pass(200);
    expect(name.closest("[inert]")).toBeNull();
    expect(name).toHaveProperty("value", "Keep my title");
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

const { setImmediate } = globalThis;
const escapes = { key: "Escape", keyCode: 27 };
const exits = ["Escape", "outside", "header"] as const;

async function attemptClose(input: HTMLElement, exit: (typeof exits)[number]) {
  if (exit === "Escape") {
    fireEvent.keyDown(input, escapes);
  } else {
    const button = input
      .closest(".doc-drawer")
      ?.querySelector(
        exit === "outside"
          ? "button.drawer__close"
          : "button.doc-drawer__header-close",
      );

    if (!button) {
      throw new Error(`Missing ${exit} button`);
    }

    fireEvent.click(button);
  }

  await pass(300);
}

async function editDrawer() {
  const drawer = await openDrawer();
  const input = title(drawer);

  input.focus();
  fireEvent.change(input, { target: { value: "Retry needed" } });
  await pass(100);

  return drawer;
}

function ownQuestion(input: HTMLElement) {
  const prompt = openQuestion();

  expect(prompt).not.toBeNull();
  expect(input.closest(".doc-drawer")?.contains(prompt)).toBe(true);
}

describe("closing a drawer", () => {
  it("confirms each page save once even after discarding a drawer edit", async () => {
    await openStudioEditor({
      summaryField: <PageLink id={original} name="Open page" />,
    });

    const heard = observeAnnouncements();
    const savedMessage = "Your changes are saved.";

    const confirmations = () =>
      heard.messages.filter((message) => message === savedMessage);

    const savePage = async (text: string) => {
      type("title", text);
      fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
      await pass(1500);
    };

    await savePage("First");
    expect(confirmations()).toEqual([savedMessage]);
    fireEvent.click(screen.getByRole("button", { name: "Open page" }));
    await pass(500);
    const input = title(within(screen.getByRole("dialog")));
    input.focus();
    fireEvent.change(input, { target: { value: "Discard this" } });
    await attemptClose(input, "Escape");
    fireEvent.click(question("Leave anyway"));
    await pass(1500);
    expect(input.isConnected).toBe(false);
    expect(confirmations()).toEqual([savedMessage]);
    await savePage("Second");
    heard.disconnect();
    expect(confirmations()).toEqual([savedMessage, savedMessage]);
  });

  it("treats Escape from the body during the question as Stay and retries", async () => {
    const drawer = await pendingAutosave();
    const input = title(drawer);

    await choose(drawer, "create");
    ownQuestion(input);
    const heard = vi.fn<() => void>();

    document.body.addEventListener("keydown", heard);
    fireEvent.keyDown(document.body, escapes);
    document.body.removeEventListener("keydown", heard);
    await pass(300);
    expect(input.isConnected).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(input).toHaveProperty("value", "Retry needed");
    await pass(12_000);
    expect(network.saves.map(({ body }) => body.title)).toEqual([
      "Retry needed",
      "Retry needed",
    ]);
  });

  it.each(exits)("closes a clean drawer immediately on %s", async (exit) => {
    const input = title(await openDrawer(true));

    await attemptClose(input, exit);
    expect(input.isConnected).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  describe.each(["unsaved text", "an unanswered save"])("with %s", (state) => {
    const unanswered = state === "an unanswered save";

    async function start() {
      const drawer = unanswered ? await pendingAutosave() : await editDrawer();

      if (unanswered) {
        act(() => payloadForm().setModified(false));
      }

      expect(payloadForm().modified).toBe(!unanswered);

      return title(drawer);
    }

    it.each(exits)(
      "keeps the text and saves it after %s then Stay",
      async (exit) => {
        const input = await start();

        await attemptClose(input, exit);
        ownQuestion(input);
        fireEvent.click(question("Stay on this page"));
        await pass(12_000);
        expect(input.isConnected).toBe(true);
        expect(input).toHaveProperty("value", "Retry needed");
        expect(network.saves).toHaveLength(unanswered ? 2 : 1);
        expect(network.saves.at(-1)?.body.title).toBe("Retry needed");
        expect(network.saves.at(-1)?.url).toContain(original);
      },
    );

    it.each(exits)("closes only after %s then Leave", async (exit) => {
      const input = await start();

      await attemptClose(input, exit);
      ownQuestion(input);
      fireEvent.click(question("Leave anyway"));
      await pass(12_000);
      expect(input.isConnected).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(network.saves).toHaveLength(unanswered ? 1 : 0);
    });
  });

  it("keeps the link question and keyboard inside the drawer", async () => {
    const drawer = await editDrawer();
    const input = title(drawer);

    fireEvent.click(drawer.getByText("Another page"));
    await pass(300);
    ownQuestion(input);
    const stay = question("Stay on this page");

    stay.focus();
    expect(document.activeElement).toBe(stay);
    fireEvent.click(stay);
    await pass(300);
    expect(input.isConnected).toBe(true);
  });

  it("keeps the Back question in the active drawer", async () => {
    const drawer = await editDrawer();
    const input = title(drawer);
    const here = window.location.pathname;

    window.history.replaceState({}, "", "/web-studio/collections/pages");
    window.history.pushState({}, "", here);
    window.history.back();

    for (let turn = 0; turn < 8; turn += 1) {
      await act(async () => {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      });
    }

    await pass(300);
    ownQuestion(input);
    fireEvent.click(question("Stay on this page"));
    await pass(300);
    expect(input.isConnected).toBe(true);
    expect(window.location.pathname).toBe(here);
  });

  it.each(["open select", "calendar"])(
    "lets the %s take Escape first",
    async (kind) => {
      const select = kind === "open select";

      formStateServer.drawerFields = {
        title: { value: "Title", valid: true, initialValue: "Title" },
        summary: {
          value: "",
          valid: true,
          customComponents: {
            Field: select ? (
              <ReactSelect
                aria-label="Choose a section"
                options={[{ label: "First", value: "first" }]}
              />
            ) : (
              <DatePicker placeholder="Choose a date" />
            ),
          },
        },
      };

      const drawer = await editDrawer();
      const input = title(drawer);

      const trigger = select
        ? drawer.getByRole("combobox", { name: "Choose a section" })
        : drawer.getByPlaceholderText("Choose a date");

      const panel = () => drawer.queryByRole(select ? "listbox" : "dialog");

      trigger.focus();
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      await pass(300);
      expect(panel()).not.toBeNull();
      fireEvent.keyDown(trigger, escapes);
      await pass(300);
      expect(input.isConnected).toBe(true);
      expect(panel()).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    },
  );

  it("lets More options take Escape first", async () => {
    const drawer = await editDrawer();
    const input = title(drawer);
    const popup = await openOptions(drawer);
    const item = popup.querySelector("button#action-create");

    if (!(item instanceof HTMLButtonElement)) {
      throw new TypeError("Missing Create New");
    }

    item.focus();
    fireEvent.keyDown(item, escapes);
    await pass(300);
    expect(input.isConnected).toBe(true);
    expect(more(drawer).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("lets Payload close its Duplicate question first", async () => {
    const drawer = await editDrawer();
    const input = title(drawer);

    await choose(drawer, "duplicate");
    const duplicate = question("Duplicate without saving changes");

    expect(duplicate.closest("dialog")?.open).toBe(true);
    fireEvent.keyDown(duplicate, escapes);
    await pass(500);
    expect(input.isConnected).toBe(true);
    expect(duplicate.closest("dialog")?.open).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(network.saves).toHaveLength(0);
  });

  it("lets a nested drawer close first", async () => {
    const drawer = await editDrawer();
    const input = title(drawer);

    fireEvent.click(
      drawer.getByRole("button", { name: "Back to the first page" }),
    );
    await pass(500);
    const close = screen.getByRole("button", { name: "Close window" });

    fireEvent.keyDown(close, escapes);
    await pass(500);
    expect(input.isConnected).toBe(true);
    expect(close.isConnected).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each(["composing", "handled"])(
    "ignores %s Escape without dismissing the drawer",
    async (kind) => {
      const input = title(await editDrawer());

      if (kind === "handled") {
        input.addEventListener("keydown", (event) => event.preventDefault(), {
          once: true,
        });
      }

      fireEvent.keyDown(input, {
        ...escapes,
        isComposing: kind === "composing",
      });
      await pass(300);
      expect(input.isConnected).toBe(true);
      expect(screen.queryByRole("alertdialog")).toBeNull();
    },
  );
});

async function saveAgain(button: HTMLElement) {
  for (const mac of [false, true]) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      mac ? "Mac OS X" : "Linux",
    );

    const modifier = mac
      ? { key: "Meta", code: "MetaLeft" }
      : { key: "Control", code: "ControlLeft" };

    const key = { key: "s", code: "KeyS", ctrlKey: !mac, metaKey: mac };
    fireEvent.keyDown(document, modifier);
    expect(fireEvent.keyDown(document, key)).toBe(false);
    fireEvent.keyUp(document, key);
    fireEvent.keyUp(document, modifier);
    await pass(500);
  }

  fireEvent.click(button);
  await pass(500);
  await act(async () => {
    await payloadForm().submit();
  });
  await pass(500);
}

describe("opening the first save", () => {
  it.each([
    ["pages", "title", "Save Draft"],
    ["navigation", "label", "Save"],
    ["forms", "title", "Save"],
  ] as const)(
    "starts another %s create after hiding a completed visit",
    async (collection, name, action) => {
      const view = await openStudioEditor({ collection, isNew: true });

      const create = async (value: string) => {
        expect(editorField(name).value).toBe("");
        expect(editorField(name).closest("[inert]")).toBeNull();
        type(name, value);
        await pass(500);
        fireEvent.click(screen.getByRole("button", { name: action }));
        await pass(1500);
      };

      await create("First");
      expect(network.saves).toHaveLength(1);
      await view.leave();
      await view.returnTo();
      await create("Second");
      expect(
        network.saves.map(({ method, body }) => [method, body[name]]),
      ).toEqual([
        ["POST", "First"],
        ["POST", "Second"],
      ]);

      const keys = network.saves.map(({ headers }) =>
        headers.get(WEB_STUDIO_SAVE_KEY_HEADER),
      );

      expect(keys).not.toContain(null);
      expect(new Set(keys).size).toBe(2);
    },
  );

  it.each([
    ["pages", "title", "Save Draft"],
    ["navigation", "label", "Save"],
    ["forms", "title", "Save"],
  ] as const)(
    "holds the new %s form until the new editor arrives",
    async (collection, field, button) => {
      await openStudioEditor({ collection, isNew: true });
      type(field, "Keep these words");
      await pass(3000);
      expect(network.saves).toHaveLength(0);

      const name = screen.getByRole("textbox", {
        name: field === "title" ? /^Title/ : /^Label/,
      });

      const save = screen.getByRole("button", { name: button });
      fireEvent.click(save);
      await pass(1500);
      expect(network.saves).toHaveLength(1);
      expect(name.closest("[inert]")).not.toBeNull();
      await saveAgain(save);
      expect(network.saves).toHaveLength(1);
    },
  );

  it.each([
    ["pages", /^Title/, "Save Draft"],
    ["navigation", /^Label/, "Save"],
    ["forms", /^Title/, "Save"],
  ] as const)(
    "holds a new %s drawer until its saved editor opens",
    async (collection, field, action) => {
      await openStudioEditor({
        summaryField: <PageLink name="Add a page" collection={collection} />,
      });
      fireEvent.click(screen.getByRole("button", { name: "Add a page" }));
      await pass(500);
      const drawer = within(screen.getByRole("dialog"));
      const before = drawer.getByRole("textbox", { name: field });
      fireEvent.change(before, { target: { value: "Keep these words" } });
      await pass(500);
      formStatePace.ms = 4000;
      network.answers.push((save) => saved({ ...save, url: `/pages/${copy}` }));
      const save = drawer.getByRole("button", { name: action });
      fireEvent.click(save);
      await pass(500);
      expect(network.saves).toHaveLength(1);
      expect(before.closest("[inert]")).not.toBeNull();
      await saveAgain(save);
      expect(before.isConnected).toBe(true);
      expect(network.saves).toHaveLength(1);
      await pass(2500);
      const opened = drawer.getByRole("textbox", { name: field });
      expect(opened.closest("[inert]")).toBeNull();
      expect(document.activeElement).toBe(opened);
    },
  );

  it("opens the saved ID with full storage and leaves navigation and a direct link available", async () => {
    await openStudioEditor({ collection: "navigation", isNew: true });
    type("label", "Footer");
    await pass(500);
    const heard = observeAnnouncements();

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await pass(1500);
    const path = `/web-studio/collections/navigation/${DOC}`;
    expect(router.push).toHaveBeenCalledExactlyOnceWith(path);
    const link = screen.getByRole("link", { name: "Open saved draft" });
    expect(link.getAttribute("href")).toBe(path);
    expect(heard.messages).toEqual(["Saved. Opening your draft."]);
    expect(document.activeElement).not.toBe(link);
    await pass(30_000);
    expect(document.activeElement).toBe(link);
    heard.disconnect();
    expect(heard.messages).toEqual(["Saved. Opening your draft."]);
    expect(link.closest("[inert]")).toBeNull();
    expect(
      screen.getAllByRole("navigation").every((nav) => !nav.closest("[inert]")),
    ).toBe(true);
    expect(network.saves).toHaveLength(1);
  });

  it.each([
    { from: "nothing", ends: "moves to the direct link" },
    { from: "the held form", ends: "moves to the direct link" },
    { from: "a link the person chose", ends: "stays there" },
  ])(
    "when opening stalls, the keyboard on $from $ends",
    async ({ from, ends }) => {
      await openStudioEditor({ collection: "navigation", isNew: true });
      type("label", "Footer");
      await pass(500);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await pass(1500);

      if (from === "the held form") {
        editorField("label").focus();
      } else if (from === "a link the person chose") {
        screen.getByRole("link", { name: "Media" }).focus();
      }

      const holder = document.activeElement;
      const link = screen.getByRole("link", { name: "Open saved draft" });
      await pass(30_000);
      expect(document.activeElement).toBe(
        ends === "stays there" ? holder : link,
      );
    },
  );

  it.each(["failed", "stalled"])(
    "opens a saved drawer again without repeating the create after a %s read",
    async (failure) => {
      await openStudioEditor({ summaryField: <PageLink name="Add a page" /> });
      fireEvent.click(screen.getByRole("button", { name: "Add a page" }));
      await pass(500);
      const drawer = within(screen.getByRole("dialog"));
      fireEvent.change(title(drawer), { target: { value: "Saved once" } });
      await pass(500);
      formStatePace.failNextDrawer = failure === "failed";
      formStatePace.ms = failure === "stalled" ? 90_000 : 0;
      network.answers.push((save) => saved({ ...save, url: `/pages/${copy}` }));
      fireEvent.click(drawer.getByRole("button", { name: "Save Draft" }));
      await pass(failure === "stalled" ? 31_000 : 1500);
      const retry = drawer.getByRole("button", { name: "Open saved draft" });
      expect(document.activeElement).toBe(retry);

      if (failure === "stalled") {
        fireEvent.click(retry);
        await pass(31_000);
        formStatePace.ms = 0;
      }

      expect(retry).toHaveProperty("disabled", false);
      fireEvent.click(retry);
      await pass(1000);

      expect(title(drawer).closest("[inert]")).toBeNull();
      expect(document.activeElement).toBe(title(drawer));
      fireEvent.change(title(drawer), { target: { value: "More words" } });
      await pass(3000);
      expect(network.saves.map(({ method }) => method)).toEqual([
        "POST",
        "PATCH",
      ]);
      expect(network.saves.at(-1)?.url).toContain(copy);
    },
  );
});
