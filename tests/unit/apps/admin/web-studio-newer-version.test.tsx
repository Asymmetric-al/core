// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  pass,
  state,
  type,
} from "./web-studio-payload-editor";
import {
  button,
  comeBackToTab,
  connectEditing,
  fieldIn,
  KIND,
  KINDS,
  looks,
  ME,
  notices,
  noticeText,
  openDocument,
  openInside,
  OTHER,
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

const SAVED_BY_HAND = ["navigation", "media", "forms"] as const;

const NEWER =
  "A newer version was saved. Compare or copy your changes, then reload.";

let editing: EditingServer;

beforeEach(() => {
  ({ editing } = connectEditing());
});

afterEach(closeStudio);

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const payloadWindow = () => screen.queryByText("Document modified");

const conflict = () =>
  screen
    .queryByText("Your changes are not being saved")
    ?.closest<HTMLElement>('[role="alert"]') ?? undefined;

const stored = (collection: EditedCollection) =>
  editing.read(collection, DOC).values[KIND[collection].text];

function riverSaves(collection: EditedCollection, id = DOC) {
  river(collection, id).saves({ [KIND[collection].text]: "River wrote this" });
  river(collection, id).leaves();
}

describe("a newer version behind my open document", () => {
  it.each(SAVED_BY_HAND)(
    "is named beside my words in the %s, in the Studio’s own notice",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      riverSaves(collection);
      await pass(60_000);
      expect(conflict()).toBeUndefined();

      type(text, "My words");
      await pass(1500);
      expect(payloadWindow()).toBeNull();
      expect(button("Compare changes", conflict())).toBeTruthy();
      expect(field(text).value).toBe("My words");
      expect(state().badge).toBe("Not saved");
      expect(asksBeforeUnload()).toBe(true);

      const reload = watchReload();
      await press(button("Reload", conflict()));
      expect(reload).toHaveReturnedWith(true);
      expect(field(text).value).toBe("My words");

      await save(collection);
      expect(stored(collection)).toBe("River wrote this");
      expect(field(text).value).toBe("My words");
      expect(conflict()).toBeDefined();
    },
  );

  it.each(SAVED_BY_HAND)(
    "is found while I go on typing in the %s",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      type(text, "My");
      await pass(5000);
      river(collection).takesOver();
      riverSaves(collection);

      for (const words of ["My w", "My wo", "My wor", "My words"]) {
        type(text, words);
        await pass(3000);
      }

      expect(payloadWindow()).toBeNull();
      expect(button("Compare changes", conflict())).toBeTruthy();
      expect(field(text).value).toBe("My words");
    },
  );

  it.each(SAVED_BY_HAND)(
    "is named beside my words in the %s after my own save",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      type(text, "My first words");
      await save(collection);
      expect(stored(collection)).toBe("My first words");
      river(collection).takesOver();
      riverSaves(collection);

      type(text, "My next words");
      await pass(3000);
      expect(payloadWindow()).toBeNull();
      expect(button("Compare changes", conflict())).toBeTruthy();
      expect(field(text).value).toBe("My next words");
      expect(asksBeforeUnload()).toBe(true);
    },
  );

  it.each(SAVED_BY_HAND)(
    "stays under one notice while somebody is still editing the %s",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      type(text, "My first words");
      await save(collection);
      river(collection).takesOver();
      river(collection).saves({ [text]: "River wrote this" });
      river(collection).types();

      type(text, "My next words");
      await pass(3000);
      expect(payloadWindow()).toBeNull();
      expect(conflict()).toBeUndefined();
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(noticeText()).toContain(NEWER);
      expect(button("Compare changes")).toBeTruthy();
      expect(field(text).value).toBe("My next words");
    },
  );

  it.each(SAVED_BY_HAND)(
    "is named inside the drawer with the %s",
    async (collection) => {
      const { text } = KIND[collection];
      const drawer = await openInside("pages", collection);
      riverSaves(collection, OTHER);
      fireEvent.change(fieldIn(drawer, text), {
        target: { value: "My words" },
      });
      await pass(1500);
      expect(payloadWindow()).toBeNull();
      expect(
        within(drawer).getByText("Your changes are not being saved"),
      ).toBeTruthy();
      expect(fieldIn(drawer, text).value).toBe("My words");
    },
  );
});

describe("my own saves", () => {
  it.each(SAVED_BY_HAND)(
    "are no newer version of the %s",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);

      for (const words of ["One", "One two", "One two three"]) {
        type(text, words);
        await save(collection);
        expect(stored(collection)).toBe(words);
        type(text, `${words} and`);
        await pass(3000);
        expect(payloadWindow()).toBeNull();
        expect(conflict()).toBeUndefined();
        expect(notices()).toEqual([]);
      }
    },
  );

  it.each(SAVED_BY_HAND)(
    "are no newer version of the %s before their answer is here",
    async (collection) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        const answer = serve();
        await wait(5000);

        return answer;
      });
      type(text, "My words");
      await pass(700);
      fireEvent.click(
        screen.getByRole("button", { hidden: true, name: "Save" }),
      );
      await pass(1000);
      expect(stored(collection)).toBe("My words");

      const asked = looks().length;
      comeBackToTab();
      await pass(1000);
      expect(looks().length).toBeGreaterThan(asked);
      expect(conflict()).toBeUndefined();
      await pass(6000);
      expect(conflict()).toBeUndefined();
      expect(saves(collection)).toHaveLength(1);
      expect(asksBeforeUnload()).toBe(false);
    },
  );

  it.each(
    KINDS.flatMap(
      (collection) =>
        [
          [collection, "somebody else"],
          [collection, "my own tab"],
        ] as const,
    ),
  )(
    "are no newer version of the %s when %s takes over before their answer",
    async (collection, who) => {
      const { text } = KIND[collection];
      await openDocument(collection);
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        const answer = serve();
        await wait(8000);

        return answer;
      });
      type(text, "My words");
      await pass(700);

      if (collection !== "pages") {
        fireEvent.click(saveButton());
      }

      await pass(2300);
      expect(stored(collection)).toBe("My words");

      if (who === "somebody else") {
        river(collection).takesOver();
      } else {
        editing.somebody(ME, collection, DOC, "second-tab").takesOver();
      }

      comeBackToTab();
      await pass(1000);
      expect(noticeText() ?? "").not.toContain("A newer version was saved");
      await pass(8000);
      expect(noticeText() ?? "").not.toContain("A newer version was saved");
      expect(asksBeforeUnload()).toBe(false);
      expect(field(text).value).toBe("My words");
    },
  );
});
