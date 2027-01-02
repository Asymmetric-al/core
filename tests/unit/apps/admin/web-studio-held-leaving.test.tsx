// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { standBetween, traverse } from "./web-studio-browser-back";
import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  LEAVE_LINK,
  pass,
  router,
  type,
} from "./web-studio-payload-editor";
import {
  button,
  comeBackToTab,
  connectEditing,
  fieldIn,
  KEPT,
  KIND,
  KINDS,
  ME,
  notices,
  noticeText,
  openDocument,
  openInside,
  OTHER,
  press,
  river,
  save,
  saves,
  sentence,
  watchReload,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

const NEWER =
  "A newer version was saved. Compare or copy your changes, then reload.";

let editing: EditingServer;

beforeEach(() => {
  ({ editing } = connectEditing());
  router.push.mockClear();
});

afterEach(closeStudio);

const leaveButtons = () =>
  screen.queryAllByRole("button", { hidden: true, name: "Leave anyway" });

const stored = (collection: EditedCollection) =>
  editing.read(collection, DOC).values[KIND[collection].text];

const pushed = () => router.push.mock.calls.map(([href]) => String(href));

async function followLink() {
  const link = screen.getByText("Another page");
  link.focus();
  const wentOn = fireEvent.click(link);
  await pass(300);

  return wentOn;
}

async function answer(name: "Leave anyway" | "Stay on this page") {
  fireEvent.click(screen.getByRole("button", { hidden: true, name }));
  await pass(300);
}

async function lookAgain() {
  comeBackToTab();
  await pass(1000);
}

async function loseTurn(collection: EditedCollection) {
  type(KIND[collection].text, "My words");
  await pass(700);
  river(collection).takesOver();
  await lookAgain();
  await pass(3000);
  expect(noticeText()).toContain(KEPT);
}

const STATES = [
  {
    reach: () => lookAgain(),
    says: "river@example.org is editing this",
    state: "while somebody else edits it",
  },
  {
    reach: (collection: EditedCollection) => {
      river(collection).leaves();

      return lookAgain();
    },
    says: "Nobody else is editing this",
    state: "when nobody edits it any more",
  },
  {
    reach: (collection: EditedCollection) => {
      river(collection).saves({ [KIND[collection].text]: "River wrote this" });

      return lookAgain();
    },
    says: NEWER,
    state: "when a newer version was saved",
  },
  {
    reach: async () => {
      for (let tries = 0; tries < 3; tries += 1) {
        editing.meet(
          "POST",
          EDITING_PATH,
          () => new Response(null, { status: 503 }),
        );
      }

      await press(button("Take over editing"));
      await pass(3000);
    },
    says: "We couldn’t confirm the change. Try again.",
    state: "when my takeover failed",
  },
];

describe("leaving a document that somebody else edits", () => {
  it.each(
    KINDS.flatMap((collection) =>
      STATES.map((state) => ({ collection, ...state })),
    ),
  )(
    "asks before my words in the $collection are gone $state",
    async ({ collection, reach, says }) => {
      await openDocument(collection);
      const here = window.location.pathname;
      await standBetween("/web-studio");
      await loseTurn(collection);
      await reach(collection);
      expect(noticeText()).toContain(says);
      const sent = saves(collection).length;
      expect(asksBeforeUnload()).toBe(true);

      await followLink();
      expect(leaveButtons()).toHaveLength(1);
      await answer("Stay on this page");
      expect(leaveButtons()).toEqual([]);
      expect(pushed()).toEqual([]);

      await traverse(-1);
      expect(leaveButtons()).toHaveLength(1);
      await answer("Stay on this page");
      await traverse(0);
      expect(window.location.pathname).toBe(here);
      expect(field(KIND[collection].text).value).toBe("My words");
      expect(noticeText()).toContain(says);

      await followLink();
      await answer("Leave anyway");
      expect(pushed()).toEqual([expect.stringContaining(LEAVE_LINK)]);
      expect(saves(collection)).toHaveLength(sent);
    },
  );

  it.each(KINDS)(
    "asks before Reload drops my words in the %s",
    async (collection) => {
      await openDocument(collection);
      await loseTurn(collection);
      river(collection).saves({ [KIND[collection].text]: "River wrote this" });
      await lookAgain();
      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
      expect(field(KIND[collection].text).value).toBe("My words");
    },
  );

  it.each(KINDS)(
    "asks nothing when the held %s has no words of mine",
    async (collection) => {
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await standBetween("/web-studio");
      await pass(1000);
      expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
      expect(asksBeforeUnload()).toBe(false);
      await expect(followLink()).resolves.toBe(true);
      await traverse(-1);
      expect(leaveButtons()).toEqual([]);
      expect(window.location.pathname).toBe("/web-studio");
    },
  );

  it.each([
    ["pages", false],
    ["navigation", false],
    ["media", true],
    ["forms", true],
  ] as const)(
    "asks in the %s I took back only while my words wait for Save: %s",
    async (collection, waits) => {
      await openDocument(collection);
      await loseTurn(collection);
      await press(button("Take over editing"));
      await pass(4000);
      expect(notices()).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      expect(asksBeforeUnload()).toBe(waits);
      await save(collection);
      expect(asksBeforeUnload()).toBe(false);
      expect(editing.read(collection, DOC).values[KIND[collection].text]).toBe(
        "My words",
      );
    },
  );
});

describe("coming back to a document", () => {
  it.each(KINDS)(
    "says nothing about words of mine in the %s that are gone",
    async (collection) => {
      const { text } = KIND[collection];
      const editor = await openDocument(collection);
      await loseTurn(collection);
      await editor.leave();
      await editor.returnTo();
      await pass(1500);
      expect(field(text).value).toBe(`The ${text}`);
      expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each(KINDS)(
    "finds the %s free when the other person left meanwhile",
    async (collection) => {
      const editor = await openDocument(collection, {
        before: () => river(collection).types(),
      });

      await pass(1000);
      expect(notices()).toHaveLength(1);
      await editor.leave();
      river(collection).leaves();
      await editor.returnTo();
      await pass(1500);
      expect(notices()).toEqual([]);
      type(KIND[collection].text, "Mine now");
      await save(collection);
      expect(stored(collection)).toBe("Mine now");
    },
  );

  it.each(KINDS)(
    "says who began with the %s while I was away",
    async (collection) => {
      const editor = await openDocument(collection);
      await editor.leave();
      river(collection).types();
      await editor.returnTo();
      await pass(1500);
      expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
    },
  );
});

describe("my words in a drawer over another page", () => {
  async function loseTurnInside(collection: EditedCollection) {
    const drawer = await openInside("pages", collection);

    fireEvent.change(fieldIn(drawer, KIND[collection].text), {
      target: { value: "My words" },
    });
    await pass(700);
    river(collection, OTHER).takesOver();
    await lookAgain();
    await pass(3000);
    expect(noticeText()).toContain(KEPT);

    return drawer;
  }

  const escape = async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await pass(500);
  };

  it.each(KINDS)(
    "asks before the drawer with the held %s closes",
    async (collection) => {
      const drawer = await loseTurnInside(collection);
      const words = fieldIn(drawer, KIND[collection].text);
      words.focus();
      await escape();
      expect(leaveButtons()).toHaveLength(1);
      await answer("Stay on this page");
      expect(words.isConnected).toBe(true);
      expect(words.value).toBe("My words");
      await escape();
      await answer("Leave anyway");
      await pass(500);
      expect(words.isConnected).toBe(false);
      expect(field("title").value).toBe("The title");
      expect(saves("pages")).toEqual([]);
    },
  );

  it.each(KINDS)(
    "opens the comparison of the held %s with the keyboard in it",
    async (collection) => {
      const drawer = await loseTurnInside(collection);
      const compare = button("Compare changes");
      await press(compare);
      await pass(1500);

      const comparison = within(drawer).getByRole("dialog", {
        name: "Compare changes",
      });

      expect(comparison.contains(document.activeElement)).toBe(true);
      expect(within(comparison).getByText(/My words/)).toBeTruthy();

      await escape();
      expect(comparison.isConnected).toBe(false);
      expect(leaveButtons()).toEqual([]);
      expect(drawer.isConnected).toBe(true);
      expect(document.activeElement).toBe(compare);
    },
  );

  it.each(["pages", "media"] as const)(
    "reaches the notice about a newer version of the %s in its drawer",
    async (collection) => {
      const drawer = await openInside("pages", collection);
      const { text } = KIND[collection];
      river(collection, OTHER).types();
      river(collection, OTHER).saves({ [text]: "River wrote this" });
      river(collection, OTHER).leaves();

      fireEvent.change(fieldIn(drawer, text), {
        target: { value: "My words" },
      });
      await pass(500);

      if (collection === "media") {
        fireEvent.click(
          within(drawer).getByRole("button", { hidden: true, name: "Save" }),
        );
      }

      await pass(4000);
      expect(
        within(drawer).getByText("Your changes are not being saved"),
      ).toBeTruthy();

      const reload = within(drawer).getByRole("button", { name: "Reload" });
      reload.focus();
      expect(document.activeElement).toBe(reload);

      await press(
        within(drawer).getByRole("button", { name: "Compare changes" }),
      );
      await pass(1500);

      const comparison = within(drawer).getByRole("dialog", {
        name: "Compare changes",
      });

      expect(comparison.contains(document.activeElement)).toBe(true);
    },
  );
});
