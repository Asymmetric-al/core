// @vitest-environment jsdom

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import { releaseOwnLocks } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/use-document-lock-release";
import {
  EDITING_PATH,
  LOCK_GENERATION_HEADER,
} from "../../../../apps/admin/src/cms/editor-calls";
import { observeAnnouncements } from "../../../e2e/helpers/web-studio-announcements";
import { serverError } from "./web-studio-deletion";
import { LOCKS_PATH } from "./web-studio-editing-server";
import {
  asksBeforeUnload,
  closeStudio,
  DOC,
  field,
  pass,
  router,
  state,
  type,
} from "./web-studio-payload-editor";
import {
  button,
  changeLate,
  clockTime,
  comeBackToTab,
  connectEditing,
  fieldIn,
  KEPT,
  KEPT_IN_TURNS,
  KIND,
  KINDS,
  LOCK_MS,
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
  SAM,
  save,
  saveButton,
  saves,
  sent,
  sentence,
  spoken,
  takeovers,
  watchReload,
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

test.each(KINDS)(
  "keeps %s editable for the person who holds its lock",
  async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection);
    type(name, "My words");
    await pass(4000);
    expect(editing.holder(collection, DOC)).toEqual(ME);
    expect(field(name).disabled).toBe(false);
    expect(field(name).value).toBe("My words");
    expect(notices()).toEqual([]);
    expect(editing.read(collection, DOC).values[name]).toBe(
      collection === "pages" ? "My words" : `The ${name}`,
    );
  },
);

describe("opening what somebody else is editing", () => {
  it.each(KINDS)("says who holds the %s and since when", async (collection) => {
    const heard = observeAnnouncements();
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1500);
    heard.disconnect();
    expect(noticeText()).toBe(`${sentence(collection)}Take over editing`);
    expect(
      heard.messages.filter(
        (message) => !/^(Folders|Checking this picture)/.test(message),
      ),
    ).toEqual([spoken(collection)]);
    expect(field(KIND[collection].text).value).toBe(
      `The ${KIND[collection].text}`,
    );
    expect(
      document.querySelector("#document-locked-confirm, #take-over"),
    ).toBeNull();

    changeLate(KIND[collection].text, "Late words");
    await save(collection);
    expect(saves(collection)).toEqual([]);
  });

  it("offers no takeover without permission to save", async () => {
    await openDocument("pages", {
      before: () => river("pages").types(),
      canSave: false,
    });
    expect(noticeText()).toBe(
      `river@example.org is editing this page. Last activity: ${clockTime(Date.now())}. You can read it here.`,
    );
    expect(takeovers()).toEqual([]);
  });

  it("follows the time of the last activity in silence", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    const heard = observeAnnouncements();
    await pass(61_000);
    river("pages").types();
    const seen = Date.now();
    await pass(30_000);
    heard.disconnect();
    expect(noticeText()).toBe(`${sentence("pages", seen)}Take over editing`);
    expect(heard.messages).toEqual([]);
  });
});

describe("somebody takes over while I am typing", () => {
  it.each(KINDS)(
    "interrupts me once and keeps my words in the %s",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      await pass(10_000);
      const heard = observeAnnouncements();
      field(name).focus();
      type(name, "My words go on");
      await pass(3000);

      const before = saves(collection).length;
      expect(noticeText()).toContain(KEPT);
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(document.activeElement).toBe(notices()[0]);
      expect(field(name).value).toBe("My words go on");
      expect(state().badge).toBe("Not saved");

      changeLate(name, "Later still");
      await save(collection);
      await pass(35_000);
      heard.disconnect();
      expect(saves(collection)).toHaveLength(before);
      expect(heard.messages).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);
      expect(editing.read(collection, DOC).values[name]).toBe(
        collection === "pages" ? "My words" : `The ${name}`,
      );
    },
  );

  it("sends nothing more once the save under way was refused", async () => {
    const answer = Promise.withResolvers<undefined>();
    await openDocument("pages");
    editing.meet("PATCH", "/api/pages/", async (serve) => {
      await answer.promise;

      return serve();
    });
    type("title", "My words");
    await pass(2500);
    expect(saves("pages")).toHaveLength(1);
    river("pages").takesOver();
    comeBackToTab();
    await pass(500);
    expect(noticeText()).toContain("river@example.org is editing this page.");
    answer.resolve(undefined);
    await pass(500);
    changeLate("title", "The next letters");
    await pass(20_000);
    fireEvent(window, new Event("online"));
    comeBackToTab();
    await pass(120_000);
    expect(saves("pages")).toHaveLength(1);
    expect(noticeText()).toContain(KEPT);
    expect(state()).toEqual({
      autosave: [
        "Stopped",
        "You can only read this right now. The notice above the form says why.",
      ],
      badge: "Not saved",
    });
    expect(asksBeforeUnload()).toBe(true);
  });

  it("asks for the name when only the refused save tells", async () => {
    await openDocument("pages");
    type("title", "My words");
    await pass(1000);
    editing.meet("PATCH", "/api/pages/", (serve) => {
      river("pages").takesOver();
      editing.meet("GET", EDITING_PATH, () => {
        throw new TypeError("Failed to fetch");
      });

      return serve();
    });
    await pass(2500);
    expect(noticeText()).toBe(
      `Someone else is editing this page. We’ll check who it is again in 30 seconds. You can read it here. If you take over, they can no longer save. ${KEPT}Take over editingCompare changes`,
    );
    await pass(30_000);
    expect(noticeText()).toContain("river@example.org is editing this page.");
  });

  it("gives me the keyboard back when Save had lost it", async () => {
    await openDocument("navigation");
    type("label", "My words");
    await pass(3000);
    river("navigation").takesOver();
    saveButton().focus();
    fireEvent.click(saveButton());
    act(() => {
      saveButton().removeAttribute("disabled");
      saveButton().blur();
      saveButton().setAttribute("disabled", "");
    });
    expect(document.activeElement).toBe(document.body);
    await pass(1500);
    expect(noticeText()).toContain("river@example.org is editing this menu.");
    expect(document.activeElement).toBe(notices()[0]);
  });

  it.each(KEPT_IN_TURNS)(
    "notices that my own other tab took the %s over",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      editing.somebody(ME, collection, DOC, "second-tab").takesOver();
      type(name, "My words go on");
      await save(collection);
      expect(noticeText()).toBe(
        `You’re editing this ${KIND[collection].name} in another tab. If you take over, that tab can no longer save. ${KEPT}Take over editingCompare changes`,
      );
    },
  );
});

describe("taking over", () => {
  it.each(KINDS)("continues in the open %s", async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    await pass(1500);
    const before = field(name);
    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(notices()).toEqual([]);
    expect(field(name)).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(heard.messages).toEqual([
      "Taking over…",
      `You can edit this ${KIND[collection].name} now.`,
    ]);
    expect(router.refresh).not.toHaveBeenCalled();
    expect(saves(collection)).toEqual([]);
    expect(river(collection).saves({ [name]: "River" }).status).toBe(423);

    type(name, "Mine now");
    await save(collection);
    expect(editing.read(collection, DOC).values[name]).toBe("Mine now");
    expect(notices()).toEqual([]);
  });

  async function takeBackMyWords(collection: EditedCollection) {
    const name = KIND[collection].text;
    await openDocument(collection);
    type(name, "My words");
    await pass(3000);
    river(collection).takesOver();
    await pass(10_000);
    type(name, "My words go on");
    await pass(3000);
    const before = saves(collection).length;
    await press(button("Take over editing"));
    await pass(4000);
    expect(notices()).toEqual([]);
    expect(field(name).value).toBe("My words go on");
    expect(document.activeElement).toBe(field(name));

    return { before, name };
  }

  it.each(KINDS)(
    "keeps the %s although the other person was typing at that moment",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await pass(1500);
      const finishTyping = river(collection).startsTyping();
      await press(button("Take over editing"));
      await pass(500);
      finishTyping();
      expect(editing.holder(collection, DOC)).toEqual(ME);
      type(name, "My words");
      await save(collection);
      expect(notices()).toEqual([]);
      expect(editing.read(collection, DOC).values[name]).toBe("My words");
    },
  );

  it.each(KEPT_IN_TURNS)(
    "sends my kept words in the %s once more",
    async (collection) => {
      const { before, name } = await takeBackMyWords(collection);
      expect(saves(collection)).toHaveLength(before + 1);
      expect(
        saves(collection).at(-1)?.headers.get(LOCK_GENERATION_HEADER),
      ).toBe("2");
      expect(editing.read(collection, DOC).values[name]).toBe("My words go on");
      expect(state().badge).not.toBe("Not saved");
    },
  );

  it.each(["media", "forms"] as const)(
    "leaves my kept words in the %s to the Save button",
    async (collection) => {
      const { before, name } = await takeBackMyWords(collection);
      expect(saves(collection)).toHaveLength(before);
      expect(state().badge).toBe("Unsaved changes");
      await save(collection);
      expect(editing.read(collection, DOC).values[name]).toBe("My words go on");
      expect(state().badge).not.toBe("Unsaved changes");
    },
  );

  it.each(KINDS)("loads the newer %s first", async (collection) => {
    const name = KIND[collection].text;
    await openDocument(collection, {
      before: () => river(collection).types(),
    });
    river(collection).saves({ [name]: "River wrote this" });
    river(collection).types();
    await pass(1000);
    await press(button("Take over editing"));
    await pass(2000);
    expect(notices()).toEqual([]);
    expect(field(name).value).toBe("River wrote this");
    expect(document.activeElement).toBe(field(name));
    type(name, "River wrote this, and me");
    await save(collection);
    expect(editing.read(collection, DOC).values[name]).toBe(
      "River wrote this, and me",
    );
  });

  it.each(KINDS)(
    "transfers nothing while a newer %s and my own words meet",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      await pass(10_000);
      type(name, "My words go on");
      await pass(3000);
      river(collection).saves({ [name]: "River wrote this" });
      river(collection).types();
      await press(button("Take over editing"));
      await pass(1000);
      expect(takeovers()).toEqual([]);
      expect(noticeText()).toContain(
        "A newer version was saved. Compare or copy your changes, then reload.",
      );
      expect(button("Compare changes")).toBeTruthy();
      expect(button("Reload")).toBeTruthy();
      expect(field(name).value).toBe("My words go on");
      expect(document.activeElement).toBe(notices()[0]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);

      const reload = watchReload();
      await press(button("Reload"));
      expect(reload).toHaveReturnedWith(true);
    },
  );

  it.each(KINDS)(
    "never drops my words in the %s without asking",
    async (collection) => {
      const name = KIND[collection].text;
      await openDocument(collection);
      type(name, "My words");
      await pass(3000);
      river(collection).takesOver();
      river(collection).saves({ [name]: "River wrote this" });
      river(collection).leaves();
      type(name, "My words go on");
      await save(collection);

      const conflict = screen.getByText("Your changes are not being saved");
      const reload = watchReload();
      fireEvent.click(button("Reload", conflict.parentElement ?? undefined));
      expect(reload).toHaveReturnedWith(true);
      expect(field(name).value).toBe("My words go on");
    },
  );

  it.each([
    ["leaves", () => river("pages").leaves()],
    ["runs out of time", () => editing.runsOut("pages", DOC)],
  ])("goes on by myself once the other person %s", async (_name, ends) => {
    await openDocument("pages");
    type("title", "My words");
    await pass(3000);
    river("pages").takesOver();
    type("title", "My words go on");
    await pass(3000);
    const before = saves("pages").length;
    ends();
    const heard = observeAnnouncements();
    await pass(32_000);
    expect(noticeText()).toBe(
      `Nobody else is editing this page now. ${KEPT}Continue editingCompare changes`,
    );
    expect(heard.messages).toEqual([
      `Nobody else is editing this page now. ${KEPT}`,
    ]);
    expect(saves("pages")).toHaveLength(before);
    await press(button("Continue editing"));
    await pass(4000);
    heard.disconnect();
    expect(takeovers()).toEqual([]);
    expect(notices()).toEqual([]);
    expect(editing.read("pages", DOC).values.title).toBe("My words go on");
  });

  it("doesn’t displace somebody who came while nobody was shown", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    river("pages").leaves();
    await pass(31_000);
    const again = button("Continue editing");
    editing.somebody(SAM, "pages", DOC).types();
    await press(again);
    await pass(1500);
    expect(takeovers()).toEqual([]);
    expect(noticeText()).toContain("sam@example.org is editing this page.");
    expect(button("Take over editing")).toBeTruthy();
  });

  const lost = (): Response => {
    throw new TypeError("Failed to fetch");
  };

  it("goes on when only the answer to the transfer was lost", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("POST", EDITING_PATH, (serve) => {
      serve();

      return lost();
    });
    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(heard.messages).toEqual([
      "Taking over…",
      "You can edit this page now.",
    ]);
    expect(takeovers()).toHaveLength(1);
    type("title", "Mine now");
    await pass(4000);
    expect(editing.read("pages", DOC).values.title).toBe("Mine now");
    expect(saves("pages").at(-1)?.headers.get(LOCK_GENERATION_HEADER)).toBe(
      "1",
    );
  });

  it.each([
    ["pages", "a server error", () => new Response(null, { status: 500 })],
    ["navigation", "unreadable", () => new Response("<html>")],
    ["media", "lost", lost],
    ["forms", "a refusal", () => new Response(null, { status: 404 })],
  ] as const)(
    "changes nothing in the %s while each answer to a takeover is %s",
    async (collection, _name, answers) => {
      const name = KIND[collection].text;
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await pass(1500);

      for (const answer of [answers, answers, answers]) {
        editing.meet("POST", EDITING_PATH, answer);
      }

      const heard = observeAnnouncements();
      await press(button("Take over editing"));
      await pass(2500);
      heard.disconnect();
      expect(heard.messages).toEqual([
        "Taking over…",
        "We couldn’t confirm the change. Try again.",
      ]);
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(document.activeElement).toBe(button("Take over editing"));
      changeLate(name, "Not sent");
      await pass(4000);
      expect(saves(collection)).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(RIVER);

      await press(button("Take over editing"));
      await pass(4000);
      expect(notices()).toEqual([]);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      expect(field(name).value).toBe("Not sent");
    },
  );

  const lostWithTheNext = () => {
    editing.meet("GET", EDITING_PATH, lost);

    return lost();
  };

  it.each([
    ["lost", lostWithTheNext],
    ["late", () => Promise.withResolvers<Response>().promise],
  ])(
    "finds out at the second try whether a %s answer had worked",
    async (_name, ends) => {
      await openDocument("pages");
      type("title", "My words");
      await pass(3000);
      river("pages").takesOver();
      type("title", "My words go on");
      await pass(3000);
      editing.meet("POST", EDITING_PATH, (serve) => {
        serve();

        return ends();
      });
      const heard = observeAnnouncements();
      await press(button("Take over editing"));
      await pass(31_000);
      heard.disconnect();
      expect(heard.messages.slice(0, 2)).toEqual([
        "Taking over…",
        "We couldn’t confirm the change. Try again.",
      ]);
      expect(takeovers()).toHaveLength(1);
      expect(button("Compare changes")).toBeTruthy();
      expect(asksBeforeUnload()).toBe(true);
      expect(within(document.body).queryByText("Reload")).toBeNull();
      await press(document.activeElement ?? document.body);
      await pass(4000);
      expect(takeovers()).toHaveLength(1);
      expect(notices()).toEqual([]);
      expect(editing.read("pages", DOC).values.title).toBe("My words go on");
      expect(saves("pages").at(-1)?.headers.get(LOCK_GENERATION_HEADER)).toBe(
        "2",
      );
    },
  );

  it("is busy from the first moment and keeps the keyboard", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("GET", EDITING_PATH, async (serve) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 5000);
      });

      return serve();
    });
    await press(button("Take over editing"));
    const busy = button("Taking over…");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    await pass(6000);
    expect(takeovers()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it("asks again before it takes over", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.somebody(RIVER, "pages", DOC, "river-second-tab").takesOver();
    await press(button("Take over editing"));
    await pass(1500);
    expect(takeovers().map(({ body }) => body.generation)).toEqual([1]);
    expect(notices()).toEqual([]);
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });

  it("starts again when the other person saves in between", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);

    for (const title of ["One", "Two"]) {
      editing.meet("POST", EDITING_PATH, (serve) => {
        river("pages").saves({ title });

        return serve();
      });
    }

    await press(button("Take over editing"));
    await pass(2500);
    expect(takeovers()).toHaveLength(3);
    expect(notices()).toEqual([]);
    expect(field("title").value).toBe("Two");
    expect(editing.holder("pages", DOC)).toEqual(ME);
  });

  it("says so when the other person is saving all the time", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);

    for (const title of ["One", "Two", "Three"]) {
      editing.meet("POST", EDITING_PATH, (serve) => {
        river("pages").saves({ title });

        return serve();
      });
    }

    const heard = observeAnnouncements();
    await press(button("Take over editing"));
    await pass(2500);
    heard.disconnect();
    expect(heard.messages).toEqual([
      "Taking over…",
      "river@example.org is saving right now. Try again in a moment.",
    ]);
    expect(editing.holder("pages", DOC)).toEqual(RIVER);
    expect(field("title").value).toBe("The title");
    await press(button("Take over editing"));
    await pass(2500);
    expect(editing.holder("pages", DOC)).toEqual(ME);
    expect(field("title").value).toBe("Three");
  });

  it.each(KEPT_IN_TURNS)(
    "takes the %s back from my own other tab",
    async (collection) => {
      const name = KIND[collection].text;
      const secondTab = editing.somebody(ME, collection, DOC, "second-tab");
      await openDocument(collection, { before: () => secondTab.types() });
      await pass(1500);
      expect(noticeText()).toBe(
        `You’re editing this ${KIND[collection].name} in another tab. If you take over, that tab can no longer save.Take over editing`,
      );
      expect(state().badge).toBe("Read only");
      await press(button("Take over editing"));
      await pass(1500);
      type(name, "From this tab");
      await save(collection);
      expect(editing.read(collection, DOC).values[name]).toBe("From this tab");
      expect(secondTab.saves({ [name]: "From there" }).status).toBe(409);
    },
  );

  it.each(["media", "forms"] as const)(
    "counts both of my tabs as mine in a %s, and leaves it to the one that types",
    async (collection) => {
      const editor = await openDocument(collection, {
        before: () =>
          editing.somebody(ME, collection, DOC, "second-tab").types(),
      });

      await pass(1500);
      expect(notices()).toEqual([]);
      expect(field(KIND[collection].text).disabled).toBe(false);
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      await editor.leaveForGood();
      expect(editing.holder(collection, DOC)).toEqual(ME);
    },
  );

  it.each(["media", "forms"] as const)(
    "leaves the %s to my other tab once my own release has failed",
    async (collection) => {
      const editor = await openDocument(collection);
      const address = window.location.pathname;
      type(KIND[collection].text, "My words");
      await pass(1500);
      editing.meet("DELETE", LOCKS_PATH, serverError);
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      await editor.leaveForGood();
      expect(editing.holder(collection, DOC)).toEqual(ME);
      editing.somebody(ME, collection, DOC, "second-tab").types();
      window.history.replaceState(null, "", address);
      await editor.returnTo();
      await pass(1500);
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      await editor.leaveForGood();
      expect(editing.holder(collection, DOC)).toEqual(ME);
    },
  );

  it.each(KINDS)(
    "gives the %s back when I leave long after a log-out that failed",
    async (collection) => {
      const editor = await openDocument(collection);
      type(KIND[collection].text, "My words");
      await pass(1500);
      releaseOwnLocks(ME.id);
      await pass(500);
      expect(editing.holder(collection, DOC)).toBeUndefined();

      type(KIND[collection].text, "My words again");
      await pass(1500);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      await editor.leaveForGood();
      expect(editing.holder(collection, DOC)).toBeUndefined();
    },
  );

  it.each(KINDS)(
    "gives the %s back when I leave after taking over",
    async (collection) => {
      const editor = await openDocument(collection, {
        before: () => river(collection).types(),
      });

      await press(button("Take over editing"));
      await pass(1500);
      expect(editing.holder(collection, DOC)).toEqual(ME);
      window.history.replaceState(null, "", "/web-studio/collections/pages");
      await editor.leaveForGood();
      expect(editing.holder(collection, DOC)).toBeUndefined();
    },
  );
});

describe("asking who is editing", () => {
  it("looks at opening, at the first change and after a pause", async () => {
    await openDocument("pages");
    await pass(5000);
    expect(looks()).toHaveLength(1);
    type("title", "One");
    await pass(1000);
    expect(looks()).toHaveLength(2);
    await pass(1500);
    expect(looks()).toHaveLength(3);
    type("title", "One two");
    await pass(20_000);
    type("title", "One two three");
    await pass(20_000);
    expect(looks()).toHaveLength(3);
    await pass(45_000);
    type("title", "One two three four");
    await pass(3000);
    expect(looks()).toHaveLength(5);
    comeBackToTab();
    await pass(500);
    expect(looks()).toHaveLength(6);
  });

  it("looks every ten seconds of typing where nothing saves by itself", async () => {
    await openDocument("forms");
    type("title", "0");
    await pass(3000);
    const before = looks().length;

    for (let second = 1; second <= 20; second += 1) {
      type("title", String(second));
      await pass(1000);
    }

    expect(looks()).toHaveLength(before + 2);
  });

  it("gives up no hold because the answer is missing", async () => {
    await openDocument("pages", { before: () => river("pages").types() });
    await pass(1500);
    editing.meet("GET", EDITING_PATH, () => {
      throw new TypeError("Failed to fetch");
    });
    await pass(31_000);
    expect(noticeText()).toContain("river@example.org is editing this page.");
    await pass(LOCK_MS);
    expect(noticeText()).toBe(
      "Nobody else is editing this page now.Continue editing",
    );
  });
});

describe("one document over another", () => {
  it.each(["pages", "media"] as const)(
    "takes over the %s above, not the page below",
    async (above) => {
      const drawer = await openInside("pages", above, () =>
        river(above, OTHER).types(),
      );

      const [notice, ...more] = notices();
      expect(more).toEqual([]);
      expect(drawer.contains(notice ?? null)).toBe(true);
      await press(button("Take over editing", notice));
      await pass(1500);
      expect(takeovers().map(({ body }) => body.id)).toEqual([OTHER]);
      expect(editing.holder(above, OTHER)).toEqual(ME);
      expect(editing.holder("pages", DOC)).toBeUndefined();
      expect(notices()).toEqual([]);
      expect(document.activeElement).toBe(fieldIn(drawer, KIND[above].text));
    },
  );

  it("offers only Reload for a newer version in a drawer", async () => {
    const drawer = await openInside("pages", "pages", () =>
      river("pages", OTHER).types(),
    );

    river("pages", OTHER).saves({ title: "River wrote this" });
    river("pages", OTHER).types();
    await press(button("Take over editing"));
    await pass(1000);
    expect(takeovers()).toEqual([]);
    expect(noticeText()).toBe(
      `river@example.org is editing this page. Last activity: ${clockTime(Date.now())}. You can read it here. A newer version was saved. Reload to edit it.Reload`,
    );
    expect(drawer.contains(notices()[0] ?? null)).toBe(true);
  });

  it.each(["pages", "media"] as const)(
    "keeps the %s above editable over a held page",
    async (above) => {
      const drawer = await openInside("pages", above, () =>
        river("pages").types(),
      );

      const name = KIND[above].text;
      expect(notices()).toHaveLength(1);
      expect(drawer.contains(notices()[0] ?? null)).toBe(false);
      expect(fieldIn(drawer, name).disabled).toBe(false);
      fireEvent.change(fieldIn(drawer, name), { target: { value: "Above" } });
      expect(fieldIn(drawer, name).value).toBe("Above");

      if (above === "media") {
        fireEvent.click(
          within(drawer).getByRole("button", { hidden: true, name: "Save" }),
        );
      }

      await pass(4000);
      expect(editing.read(above, OTHER).values[name]).toBe("Above");
      expect(saves("pages")).toEqual([]);
    },
  );

  it("sends a new page that is made above a held page", async () => {
    const drawer = await openInside(
      "pages",
      "pages",
      () => river("pages").types(),
      true,
    );

    fireEvent.change(fieldIn(drawer, "title"), { target: { value: "Above" } });
    await pass(500);
    fireEvent.click(
      within(drawer).getByRole("button", { hidden: true, name: "Save Draft" }),
    );
    await pass(1500);
    expect(sent("POST", "/api/pages").map(({ body }) => body.title)).toEqual([
      "Above",
    ]);
    expect(saves("pages")).toEqual([]);
  });
});
