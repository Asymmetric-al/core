// @vitest-environment jsdom

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { installPopovers } from "./web-studio-browser";
import {
  askToDelete,
  closeDeleteWindow,
  confirmDelete,
  deletes,
  deleteWindow,
  endless,
  never,
  serverError,
  typeWords,
  wait,
} from "./web-studio-deletion";
import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  pass,
  router,
  state,
  toasts,
  type,
} from "./web-studio-payload-editor";
import {
  button,
  comeBackToTab,
  connectEditing,
  KEPT,
  KIND,
  KINDS,
  looks,
  ME,
  notices,
  noticeText,
  openDocument,
  press,
  river,
  save,
  saveButton,
  saves,
  watchReload,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

const LIMIT_MS = 30_000;

let editing: EditingServer;

beforeAll(installPopovers);

beforeEach(() => {
  ({ editing } = connectEditing());
  router.push.mockClear();
});

afterEach(closeStudio);

const stored = (collection: EditedCollection) =>
  editing.read(collection, DOC).values[KIND[collection].text];

const nobodyKnows = (collection: EditedCollection) =>
  `We don’t know yet whether this ${KIND[collection].name} was deleted. Check your connection, then try again.`;

const isGone = (collection: EditedCollection) =>
  `This ${KIND[collection].name} is no longer here.`;

const leaveButtons = () =>
  screen.queryAllByRole("button", { hidden: true, name: "Leave anyway" });

async function expectLinksAsk() {
  fireEvent.click(screen.getByText("Another page"));
  await pass(300);
  expect(leaveButtons()).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("button", { hidden: true, name: "Stay on this page" }),
  );
  await pass(300);
  expect(leaveButtons()).toEqual([]);
}

async function deleteUnanswered(
  collection: EditedCollection,
  answer: Parameters<EditingServer["meet"]>[2] = never,
) {
  editing.meet("DELETE", `/api/${collection}/`, answer);
  await askToDelete();
  await confirmDelete();
  expect(deletes(collection)).toHaveLength(1);
}

describe("a Delete without an answer", () => {
  it.each(KINDS)(
    "keeps my words in the %s unsaved while it runs",
    async (collection) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      await deleteUnanswered(collection);
      expect(asksBeforeUnload()).toBe(true);
      await closeDeleteWindow();
      expect(state().badge).toBe("Unsaved changes");
      expect(asksBeforeUnload()).toBe(true);
      await expectLinksAsk();
      await pass(20_000);
      expect(field(text).value).toBe("My words");
      expect(saves(collection)).toEqual([]);
      expect(state().badge).toBe("Unsaved changes");
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each(KINDS)(
    "asks nothing while it runs when the %s has no words of mine",
    async (collection) => {
      await openDocument(collection);
      await deleteUnanswered(collection);
      await closeDeleteWindow();
      expect(state().badge).not.toBe("Unsaved changes");
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each(KINDS)(
    "names my words when somebody takes the %s over meanwhile",
    async (collection) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      await deleteUnanswered(collection);
      river(collection).takesOver();
      comeBackToTab();
      await pass(1500);
      expect(deleteWindow()).toBeNull();
      expect(noticeText()).toContain(KEPT);
      expect(button("Compare changes")).toBeTruthy();
      expect(state().badge).toBe("Not saved");

      await press(button("Take over editing"));
      await pass(4000);
      expect(notices()).toEqual([]);
      expect(field(text).value).toBe("My words");

      const isSaved = collection === "navigation";
      expect(stored(collection) === "My words").toBe(isSaved);
      expect(state().badge === "Unsaved changes").toBe(!isSaved);
      expect(asksBeforeUnload()).toBe(!isSaved);
    },
  );

  it.each(KINDS)(
    "says that nobody knows after the time limit of a save: %s",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection);
      await pass(LIMIT_MS);
      expect(toasts()).toEqual([nobodyKnows(collection)]);
      expect(deleteWindow()).toBeNull();
      expect(notices()).toEqual([]);
      expect(state().badge).toBe("Unsaved changes");
      expect(asksBeforeUnload()).toBe(true);

      await save(collection);
      expect(stored(collection)).toBe("My words");
      expect(asksBeforeUnload()).toBe(false);

      await askToDelete();
      await confirmDelete();
      await pass(500);
      expect(router.push).toHaveBeenCalledOnce();
    },
  );

  it.each(KINDS)(
    "says the same when the answer about the %s starts and never ends",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection, endless);
      await pass(LIMIT_MS);
      expect(toasts()).toEqual([nobodyKnows(collection)]);
      expect(deleteWindow()).toBeNull();
      expect(state().badge).toBe("Unsaved changes");
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each(KINDS)(
    "says that the %s is gone when it was carried out",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection, (serve) => {
        serve();

        return never();
      });
      await pass(LIMIT_MS + 500);
      expect(noticeText()).toBe(
        `${isGone(collection)} Copy anything you want to keep, then reload.Reload`,
      );
      expect(field(KIND[collection].text).value).toBe("My words");
      expect(state().badge).toBe("Not saved");

      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
    },
  );

  it.each(KINDS)(
    "never ends in a wrong sentence when the %s is deleted even later",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection, async (serve) => {
        await wait(LIMIT_MS + 1000);
        serve();

        return await never();
      });
      await pass(LIMIT_MS);
      expect(notices()).toEqual([]);
      await pass(500);
      type(KIND[collection].text, "My words go on");
      await pass(1000);
      await save(collection);
      expect(document.body.textContent).toContain("is no longer here.");
      expect(document.body.textContent).not.toContain("have access");
      expect(field(KIND[collection].text).value).toBe("My words go on");
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each(KINDS)(
    "stays quiet when a save finds the %s already deleted by it",
    async (collection) => {
      await typeWords(collection);
      await pass(3000);
      const before = saves(collection).length;
      type(KIND[collection].text, "My words go on");
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        await wait(3000);

        return serve();
      });

      await (collection === "pages" ? pass(2000) : press(saveButton()));
      expect(saves(collection)).toHaveLength(before + 1);
      await deleteUnanswered(collection, async (serve) => {
        const answer = serve();
        await wait(6000);

        return answer;
      });
      const asked = looks().length;
      await pass(5000);
      expect(notices()).toEqual([]);
      expect(looks()).toHaveLength(asked);
      await pass(2000);
      expect(notices()).toEqual([]);
      expect(router.push).toHaveBeenCalledOnce();
    },
  );

  it.each(KINDS)(
    "asks nothing more once it has deleted the %s",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection, async (serve) => {
        await wait(5000);

        return serve();
      });
      await closeDeleteWindow();
      expect(asksBeforeUnload()).toBe(true);
      await pass(5000);
      expect(router.push).toHaveBeenCalledExactlyOnceWith(
        `/web-studio/collections/${collection}`,
      );
      expect(asksBeforeUnload()).toBe(false);
      await pass(LIMIT_MS);
      expect(saves(collection)).toEqual([]);
      expect(asksBeforeUnload()).toBe(false);
    },
  );
});

describe("a document that somebody else deleted", () => {
  it.each(KINDS)("names it when I delete the %s too", async (collection) => {
    await typeWords(collection);
    editing.remove(collection, DOC);
    await askToDelete();
    await confirmDelete();
    await pass(1000);
    expect(toasts()).toEqual([isGone(collection)]);
    expect(noticeText()).toContain(isGone(collection));
    expect(asksBeforeUnload()).toBe(true);
  });

  it.each(KINDS)(
    "says so as soon as a save finds no %s",
    async (collection) => {
      const { text } = KIND[collection];
      await typeWords(collection);
      await pass(3000);
      type(text, "My words go on");
      editing.remove(collection, DOC);
      const asked = looks().length;
      const before = saves(collection).length;
      await save(collection);
      expect(saves(collection)).toHaveLength(before + 1);
      expect(noticeText()).toBe(
        `${isGone(collection)} Copy anything you want to keep, then reload.Reload`,
      );
      expect(looks()).toHaveLength(asked + 1);
      expect(field(text).value).toBe("My words go on");
      expect(state().badge).toBe("Not saved");

      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
    },
  );

  it.each(KINDS)("stops my takeover of the %s", async (collection) => {
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1000);
    editing.remove(collection, DOC);
    await press(button("Take over editing"));
    await pass(1500);
    expect(noticeText()).toBe(
      `${isGone(collection)} Reload to continue.Reload`,
    );
  });
});

describe("a Delete that is slow to fail", () => {
  const failsAfter = (ms: number, answer: () => Response) => async () => {
    await wait(ms);

    return answer();
  };

  const expectSaved = (collection: EditedCollection) => {
    expect(stored(collection)).toBe(field(KIND[collection].text).value);
    expect(state().badge).not.toBe("Unsaved changes");
    expect(asksBeforeUnload()).toBe(false);
  };

  it.each(KINDS)(
    "never calls my words in the %s unsaved when a save was under way",
    async (collection) => {
      await typeWords(collection);
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        const answer = serve();
        await wait(2000);

        return answer;
      });

      await (collection === "pages" ? pass(2000) : press(saveButton()));
      expect(saves(collection)).toHaveLength(1);
      await deleteUnanswered(collection, failsAfter(5000, serverError));
      await pass(3000);
      expectSaved(collection);
      await pass(2000);
      expectSaved(collection);
    },
  );

  it.each(KINDS)(
    "never calls words in the %s unsaved that I saved while it ran",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(collection, failsAfter(9000, serverError));
      await closeDeleteWindow();
      type(KIND[collection].text, "My words go on");
      await pass(500);
      await save(collection);
      expectSaved(collection);
      await pass(6000);
      expect(field(KIND[collection].text).value).toBe("My words go on");
      expectSaved(collection);
    },
  );

  it.each(KINDS)(
    "leaves me the %s that I took back before it was refused",
    async (collection) => {
      await typeWords(collection);
      await deleteUnanswered(
        collection,
        failsAfter(6000, () =>
          Response.json({ errors: [{ message: "Held" }] }, { status: 423 }),
        ),
      );
      river(collection).takesOver();
      comeBackToTab();
      await pass(1000);
      await press(button("Take over editing"));
      await pass(2000);
      expect(notices()).toEqual([]);
      await pass(4000);
      expect(toasts()).toEqual(["Held"]);
      expect(notices()).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      expect(field(KIND[collection].text).value).toBe("My words");
      await save(collection);
      expect(stored(collection)).toBe("My words");
    },
  );
});
