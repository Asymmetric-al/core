// @vitest-environment jsdom

import { within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  pass,
  router,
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

  return async (wait = 1500) => {
    gate.resolve(undefined);
    await pass(wait);
  };
}

const isReadOnly = ({ disabled, readOnly }: HTMLInputElement) =>
  disabled || readOnly;

const words = (collection: EditedCollection) => KIND[collection].text;

const canEdit = (collection: EditedCollection) =>
  `You can edit this ${KIND[collection].name} now.`;

const RIVERS = "River wrote this";

function riverSavesAndLeaves(collection: EditedCollection, id = DOC) {
  river(collection, id).saves({ [words(collection)]: RIVERS });
  river(collection, id).leaves();
}

async function textWhenItOpens(collection: EditedCollection) {
  for (let waited = 0; waited < 3000; waited += 50) {
    await pass(50);

    if (!isReadOnly(field(words(collection)))) {
      return field(words(collection)).value;
    }
  }

  return null;
}

async function keepsMyNextWords(collection: EditedCollection) {
  type(words(collection), "And my words");
  await save(collection);
  expect(notices()).toEqual([]);
  expect(asksBeforeUnload()).toBe(false);
  expect(editing.read(collection, DOC).values).toMatchObject({
    [words(collection)]: "And my words",
  });
}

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
      expect(heard.messages).toEqual([canEdit(collection)]);
      expect(isReadOnly(field(words(collection)))).toBe(false);

      type(words(collection), "My words");
      await save(collection);
      expect(editing.read(collection, DOC).values).toMatchObject({
        [words(collection)]: "My words",
      });
    },
  );

  it.each(KINDS)(
    "gives the keyboard from the notice to the %s that opens",
    async (collection) => {
      const arrive = answerLate(collection, "late");
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      button("Take over editing").focus();
      river(collection).leaves();
      await arrive();
      expect(notices()).toEqual([]);
      expect(document.activeElement).toBe(field(words(collection)));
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

  it.each(KINDS)(
    "says who is editing the %s, not that I can edit it",
    async (collection) => {
      const editor = await openDocument(collection, {
        before: () => river(collection).types(),
      });

      await pass(1500);
      await editor.leave();
      await pass(1000);
      const heard = observeAnnouncements();
      await editor.returnTo();
      await pass(2000);
      heard.disconnect();
      expect(heard.messages).toEqual([spoken(collection)]);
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

describe("a newer version that was saved before the first answer", () => {
  it.each(KINDS)("is loaded before the %s opens", async (collection) => {
    const arrive = answerLate(collection, "late");
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    const heard = observeAnnouncements();
    riverSavesAndLeaves(collection);
    await arrive(0);
    await expect(textWhenItOpens(collection)).resolves.toBe(RIVERS);
    await pass(1500);
    heard.disconnect();
    expect(notices()).toEqual([]);
    expect(heard.messages.at(-1)).toBe(canEdit(collection));
    expect(
      heard.messages.filter((message) => message === canEdit(collection)),
    ).toHaveLength(1);

    await keepsMyNextWords(collection);
  });

  it.each(KINDS)(
    "is loaded before the %s opens that I come back to",
    async (collection) => {
      const editor = await openDocument(collection, {
        before: () => river(collection).types(),
      });

      await pass(1500);
      await editor.leave();
      riverSavesAndLeaves(collection);
      await editor.returnTo();
      await expect(textWhenItOpens(collection)).resolves.toBe(RIVERS);
      await keepsMyNextWords(collection);
    },
  );

  it.each(KINDS)(
    "is loaded before the %s opens when the first question had failed",
    async (collection) => {
      editing.meet("GET", EDITING_PATH, () => {
        throw new TypeError("Failed to fetch");
      });
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await pass(1500);
      riverSavesAndLeaves(collection);
      await pass(28_000);
      await expect(textWhenItOpens(collection)).resolves.toBe(RIVERS);
      await keepsMyNextWords(collection);
    },
  );

  it.each(KINDS)("leaves my own words in the %s", async (collection) => {
    const arrive = answerLate(collection, "late");
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    changeLate(words(collection), "Typed too early");
    riverSavesAndLeaves(collection);
    await arrive();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(field(words(collection)).value).toBe("Typed too early");
    expect(isReadOnly(field(words(collection)))).toBe(true);
    expect(noticeText()).toContain(
      "A newer version was saved. Compare or copy your changes, then reload.",
    );
    expect(button("Compare changes")).toBeTruthy();
    expect(asksBeforeUnload()).toBe(true);
  });

  it.each(KINDS)("is left to Reload in a drawer: %s", async (collection) => {
    const arrive = answerLate(collection, "late", { id: OTHER });

    const drawer = await openInside("pages", collection, () =>
      river(collection, OTHER).types(),
    );

    riverSavesAndLeaves(collection, OTHER);
    await arrive();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(isReadOnly(fieldIn(drawer, words(collection)))).toBe(true);
    expect(noticeText()).toContain(
      "A newer version was saved. Reload to edit it.",
    );
    expect(within(drawer).getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it.each(KINDS)(
    "waits for Continue editing while the %s doesn’t arrive",
    async (collection) => {
      const arrive = answerLate(collection, "late");
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      router.refresh.mockReturnValueOnce(undefined);
      riverSavesAndLeaves(collection);
      await arrive();
      expect(router.refresh).toHaveBeenCalledOnce();
      expect(noticeText()).toContain("Nobody else is editing this");
      expect(isReadOnly(field(words(collection)))).toBe(true);

      await press(button("Continue editing"));
      await pass(1500);
      expect(field(words(collection)).value).toBe(RIVERS);
      await keepsMyNextWords(collection);
    },
  );

  it.each(KINDS)(
    "stays read-only when somebody begins on the %s while it loads",
    async (collection) => {
      const arrive = answerLate(collection, "late");
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      riverSavesAndLeaves(collection);
      const refresh = router.refresh.getMockImplementation();

      router.refresh.mockImplementationOnce(() => {
        river(collection).types();
        refresh?.();
      });
      await arrive();
      expect(field(words(collection)).value).toBe(RIVERS);
      expect(isReadOnly(field(words(collection)))).toBe(true);
      expect(noticeText()).toContain("river@example.org is editing this");
    },
  );
});
