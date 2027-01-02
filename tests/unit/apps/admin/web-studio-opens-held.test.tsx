// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import {
  closeStudio,
  DOC,
  field,
  pass,
  type,
} from "./web-studio-payload-editor";
import {
  button,
  changeLate,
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
  RIVER,
  river,
  save,
  saves,
  sentence,
  spoken,
  takeovers,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

let editing: EditingServer;

beforeEach(() => {
  ({ editing } = connectEditing());
});

afterEach(closeStudio);

function answerLate(
  collection: EditedCollection,
  reads: "at once" | "late",
  { id = DOC, questions = 1 } = {},
) {
  const gate = Promise.withResolvers<undefined>();

  for (let question = 0; question < questions; question += 1) {
    editing.meet(
      "GET",
      `${EDITING_PATH}?collection=${collection}&id=${id}`,
      async (serve) => {
        const answer = reads === "at once" ? serve() : null;
        await gate.promise;

        return answer ?? serve();
      },
    );
  }

  return async () => {
    gate.resolve(undefined);
    await pass(1500);
  };
}

const isReadOnly = ({ disabled, readOnly }: HTMLInputElement) =>
  disabled || readOnly;

const words = (collection: EditedCollection) => KIND[collection].text;

describe("opening what somebody else is editing, before the first answer", () => {
  it.each(KINDS)("shows the %s read-only and says why", async (collection) => {
    const arrive = answerLate(collection, "at once");
    const heard = observeAnnouncements();
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    const opened = `${sentence(collection)}Take over editing`;
    expect(looks()).toHaveLength(1);
    expect(noticeText()).toBe(opened);
    expect(isReadOnly(field(words(collection)))).toBe(true);

    changeLate(words(collection), "Typed too early");
    await save(collection);
    expect(saves(collection)).toEqual([]);

    await arrive();
    heard.disconnect();
    expect(noticeText()).toContain("river@example.org is editing this");
    expect(isReadOnly(field(words(collection)))).toBe(true);
    expect(editing.holder(collection, DOC)).toEqual(RIVER);
    expect(
      heard.messages.filter((message) => message === spoken(collection)),
    ).toHaveLength(1);
  });

  it.each(KINDS)(
    "opens the %s when the answer says that nobody is editing now",
    async (collection) => {
      const arrive = answerLate(collection, "late");
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      expect(isReadOnly(field(words(collection)))).toBe(true);
      const heard = observeAnnouncements();
      river(collection).leaves();
      await arrive();
      heard.disconnect();
      expect(notices()).toEqual([]);
      expect(heard.messages).toEqual([
        `You can edit this ${KIND[collection].name} now.`,
      ]);
      expect(isReadOnly(field(words(collection)))).toBe(false);

      type(words(collection), "My words");
      await save(collection);
      expect(editing.read(collection, DOC).values).toMatchObject({
        [words(collection)]: "My words",
      });
    },
  );

  it("stays read-only when there is no answer", async () => {
    editing.meet("GET", EDITING_PATH, () => {
      throw new TypeError("Failed to fetch");
    });
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    expect(looks()).toHaveLength(1);
    expect(noticeText()).toBe(`${sentence("pages")}Take over editing`);
    expect(isReadOnly(field("title"))).toBe(true);
  });

  it.each(KINDS)("takes the %s over with one press", async (collection) => {
    const arrive = answerLate(collection, "at once");
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await press(button("Take over editing"));
    await pass(500);
    expect(takeovers()).toHaveLength(1);
    expect(notices()).toEqual([]);
    await arrive();
    expect(notices()).toEqual([]);
    expect(isReadOnly(field(words(collection)))).toBe(false);
    expect(editing.holder(collection, DOC)).toEqual(ME);
  });

  it.each(KINDS)(
    "shows the %s read-only in a drawer, not the page below",
    async (collection) => {
      const arrive = answerLate(collection, "at once", { id: OTHER });

      const drawer = await openInside("pages", collection, () =>
        river(collection, OTHER).types(),
      );

      expect(notices()).toHaveLength(1);
      expect(drawer.contains(notices()[0] ?? null)).toBe(true);
      expect(isReadOnly(fieldIn(drawer, words(collection)))).toBe(true);
      expect(field("title").readOnly).toBe(false);
      await arrive();
      expect(notices()).toHaveLength(1);
      expect(isReadOnly(fieldIn(drawer, words(collection)))).toBe(true);
    },
  );
});

describe("coming back to a document, before the first answer", () => {
  it.each(KINDS)(
    "keeps the %s read-only that somebody else had taken over",
    async (collection) => {
      const editor = await openDocument(collection);
      river(collection).types();
      comeBackToTab();
      await pass(500);
      expect(noticeText()).toContain("river@example.org is editing this");

      await editor.leave();
      const arrive = answerLate(collection, "at once", { questions: 2 });
      await editor.returnTo();
      expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
      expect(isReadOnly(field(words(collection)))).toBe(true);
      await arrive();
      expect(isReadOnly(field(words(collection)))).toBe(true);
    },
  );

  it("keeps the page open that I have taken over", async () => {
    const editor = await openDocument("pages", {
      before: () => river("pages").types(),
    });

    await press(button("Take over editing"));
    await pass(500);
    expect(notices()).toEqual([]);

    await editor.leave();
    const arrive = answerLate("pages", "at once", { questions: 2 });
    await editor.returnTo();
    expect(notices()).toEqual([]);
    expect(isReadOnly(field("title"))).toBe(false);
    await arrive();
    expect(notices()).toEqual([]);
  });
});
