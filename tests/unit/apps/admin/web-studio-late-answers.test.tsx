// @vitest-environment jsdom

import { fireEvent } from "@testing-library/react";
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
  comeBackToTab,
  connectEditing,
  KEPT,
  KEPT_IN_TURNS,
  KIND,
  KINDS,
  looks,
  ME,
  notices,
  noticeText,
  openDocument,
  press,
  RIVER,
  river,
  SAM,
  save,
  saveButton,
  saves,
  takeovers,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

const RIVER_EDITS = "river@example.org is editing this";
const SAM_EDITS = "sam@example.org is editing this";

let editing: EditingServer;

beforeEach(() => {
  ({ editing } = connectEditing());
});

afterEach(closeStudio);

const sam = (collection: EditedCollection) =>
  editing.somebody(SAM, collection, DOC, "sam-tab");

function answerLate(method: "GET" | "POST", reads: "at once" | "late") {
  const gate = Promise.withResolvers<undefined>();
  editing.meet(method, EDITING_PATH, async (serve) => {
    const answer = reads === "at once" ? serve() : null;
    await gate.promise;

    return answer ?? serve();
  });

  return async () => {
    gate.resolve(undefined);
    await pass(1500);
  };
}

async function openBehindRiver(collection: EditedCollection = "pages") {
  await openDocument(collection, { before: () => river(collection).types() });
  await pass(1500);
  expect(noticeText()).toContain(RIVER_EDITS);
}

describe("an older answer that arrives late", () => {
  it.each(KINDS)("keeps the newer name in the %s", async (collection) => {
    await openBehindRiver(collection);
    const arrive = answerLate("GET", "at once");
    await pass(31_000);
    sam(collection).takesOver();
    await press(button("Take over editing"));
    await pass(500);
    expect(noticeText()).toContain(SAM_EDITS);
    await arrive();
    expect(noticeText()).toContain(SAM_EDITS);
    expect(takeovers()).toEqual([]);
    expect(editing.holder(collection, DOC)).toEqual(SAM);
  });

  it("isn’t believed when it says that nobody is editing", async () => {
    await openBehindRiver();
    river("pages").leaves();
    const arrive = answerLate("GET", "at once");
    await pass(31_000);
    sam("pages").types();
    await press(button("Take over editing"));
    await pass(500);
    expect(noticeText()).toContain(SAM_EDITS);
    await arrive();
    expect(noticeText()).toContain(SAM_EDITS);
  });

  it("doesn’t give the page back that a refused save has lost", async () => {
    await openDocument();
    type("title", "My words");
    await pass(4000);
    const arrive = answerLate("GET", "at once");
    await pass(61_000);
    type("title", "My words go on");
    await pass(100);
    river("pages").takesOver();
    await pass(4000);
    expect(noticeText()).toContain(RIVER_EDITS);
    await arrive();
    expect(noticeText()).toContain(RIVER_EDITS);
  });

  it("doesn’t take the page away that I have taken over since", async () => {
    await openBehindRiver();
    const arrive = answerLate("GET", "at once");
    await pass(31_000);
    await press(button("Take over editing"));
    await pass(1500);
    expect(notices()).toEqual([]);
    await arrive();
    expect(notices()).toEqual([]);
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });
});

describe("somebody takes the document back at once", () => {
  async function seeWhoHasIt(collection: EditedCollection) {
    const name = KIND[collection].text;
    expect(noticeText()).toContain(RIVER_EDITS);
    expect(button("Take over editing").getAttribute("aria-busy")).toBe("false");
    expect(field(name).readOnly || field(name).disabled).toBe(true);
    expect(editing.holder(collection, DOC)).toEqual(RIVER);
  }

  it.each(KINDS)(
    "says so when the newer %s was still loading",
    async (collection) => {
      const name = KIND[collection].text;
      await openBehindRiver(collection);
      river(collection).saves({ [name]: "River wrote this" });
      river(collection).types();
      const heard = observeAnnouncements();
      await press(button("Take over editing"));
      expect(editing.holder(collection, DOC)).toEqual(ME);
      river(collection).takesOver();
      await pass(2000);
      heard.disconnect();
      expect(field(name).value).toBe("River wrote this");
      await seeWhoHasIt(collection);
      expect(heard.messages).toEqual([
        "Taking over…",
        expect.stringContaining(RIVER_EDITS),
      ]);
    },
  );

  it("says so when I came back to the tab in the meantime", async () => {
    await openBehindRiver();
    river("pages").saves({ title: "River wrote this" });
    river("pages").types();
    await press(button("Take over editing"));
    river("pages").takesOver();
    const before = looks().length;
    comeBackToTab();
    await pass(100);
    expect(looks()).toHaveLength(before + 1);
    expect(noticeText()).toContain(RIVER_EDITS);
    await pass(2000);
    await seeWhoHasIt("pages");
  });

  it("says so when the answer to my takeover came late", async () => {
    await openBehindRiver();
    const arrive = answerLate("POST", "at once");
    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    expect(editing.holder("pages", DOC)).toEqual(ME);
    river("pages").takesOver();
    comeBackToTab();
    await pass(500);
    await arrive();
    heard.disconnect();
    await seeWhoHasIt("pages");
    expect(heard.messages).not.toContain("You can edit this page now.");
  });

  it("loads once more when somebody saved again in the meantime", async () => {
    await openBehindRiver();
    river("pages").saves({ title: "River wrote this" });
    river("pages").types();
    await press(button("Take over editing"));
    river("pages").takesOver();
    river("pages").saves({ title: "River went on" });
    river("pages").leaves();
    await pass(2500);
    expect(notices()).toEqual([]);
    expect(field("title").value).toBe("River went on");
    type("title", "River went on, and me");
    await save("pages");
    expect(editing.read("pages", DOC).values.title).toBe(
      "River went on, and me",
    );
  });
});

describe("coming back to the tab", () => {
  it("asks anew although a slow question is under way", async () => {
    await openBehindRiver();
    const arrive = answerLate("GET", "at once");
    await pass(31_000);
    const before = looks().length;
    sam("pages").takesOver();
    comeBackToTab();
    await pass(500);
    expect(looks()).toHaveLength(before + 1);
    expect(noticeText()).toContain(SAM_EDITS);
    await arrive();
    expect(noticeText()).toContain(SAM_EDITS);
  });

  it("asks anew although the first question is still open", async () => {
    const arrive = answerLate("GET", "at once");
    await openDocument();
    expect(looks()).toHaveLength(1);
    river("pages").types();
    comeBackToTab();
    await pass(500);
    expect(looks()).toHaveLength(2);
    expect(noticeText()).toContain(RIVER_EDITS);
    await arrive();
    expect(noticeText()).toContain(RIVER_EDITS);
  });

  it("keeps my turn when the server answers from before my takeover", async () => {
    await openBehindRiver();
    const arrive = answerLate("POST", "late");
    await press(button("Take over editing"));
    comeBackToTab();
    await pass(500);
    await arrive();
    expect(notices()).toEqual([]);
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });
});

describe("a save refused because my own other tab took over", () => {
  const inMyOtherTab = (collection: EditedCollection) =>
    `You’re editing this ${KIND[collection].name} in another tab. If you take over, that tab can no longer save. ${KEPT}`;

  const secondTab = (collection: EditedCollection) =>
    editing.somebody(ME, collection, DOC, "second-tab");

  function leaveUnanswered(how: "fails" | "waits") {
    const gate = Promise.withResolvers<undefined>();
    const over = new AbortController();

    const answer = async (serve: () => Response) => {
      if (how === "fails" && !over.signal.aborted) {
        return new Response(null, { status: 503 });
      }

      await gate.promise;

      return serve();
    };

    for (let question = 0; question < 6; question += 1) {
      editing.meet("GET", EDITING_PATH, answer);
    }

    return async () => {
      over.abort();
      gate.resolve(undefined);
      await pass(1500);
    };
  }

  async function loseToMyOtherTab(
    collection: EditedCollection,
    how: "fails" | "waits",
  ) {
    const { text } = KIND[collection];
    await openDocument(collection);
    type(text, "My words");
    await save(collection);
    secondTab(collection).takesOver();
    const answer = leaveUnanswered(how);
    type(text, "My words go on");
    await save(collection);

    return answer;
  }

  it.each(
    KEPT_IN_TURNS.flatMap((collection) => [
      [collection, "waits"] as const,
      [collection, "fails"] as const,
    ]),
  )(
    "names that tab in the %s while the question who is editing %s",
    async (collection, how) => {
      const heard = observeAnnouncements();
      const answer = await loseToMyOtherTab(collection, how);
      const notice = `${inMyOtherTab(collection)}Take over editingCompare changes`;
      expect(noticeText()).toBe(notice);
      await answer();
      await pass(31_000);
      heard.disconnect();
      expect(noticeText()).toBe(notice);
      expect(
        heard.messages.filter((message) => message.includes("is editing")),
      ).toEqual([]);
    },
  );

  it.each(KEPT_IN_TURNS)(
    "takes the %s over from it with one press",
    async (collection) => {
      const answer = await loseToMyOtherTab(collection, "fails");
      await answer();
      await press(button("Take over editing"));
      await pass(4000);
      expect(notices()).toEqual([]);
      expect(editing.read(collection, DOC).values[KIND[collection].text]).toBe(
        "My words go on",
      );
    },
  );

  it.each(KEPT_IN_TURNS)(
    "asks me again before it takes the %s from somebody else",
    async (collection) => {
      const answer = await loseToMyOtherTab(collection, "fails");
      river(collection).takesOver();
      await answer();
      await press(button("Take over editing"));
      await pass(1500);
      expect(noticeText()).toContain(RIVER_EDITS);
      expect(takeovers()).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);
    },
  );

  it.each(KEPT_IN_TURNS)(
    "names that tab in the %s when the refusal came while I was away",
    async (collection) => {
      const { text } = KIND[collection];
      const editor = await openDocument(collection);
      const gate = Promise.withResolvers<undefined>();
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        await gate.promise;

        return serve();
      });
      type(text, "My words");
      await pass(700);

      if (collection === "navigation") {
        fireEvent.click(saveButton());
      }

      await pass(2000);
      expect(saves(collection)).toHaveLength(1);
      await editor.leave();
      secondTab(collection).takesOver();
      gate.resolve(undefined);
      await pass(500);
      leaveUnanswered("waits");
      await editor.returnTo();
      await pass(1500);
      expect(field(text).value).toBe("My words");
      expect(noticeText()).toBe(
        `${inMyOtherTab(collection)}Take over editingCompare changes`,
      );
    },
  );
});
