// @vitest-environment jsdom

import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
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
  comeBackToTab,
  connectEditing,
  DOCUMENTS,
  KEPT_IN_TURNS,
  KIND,
  KINDS,
  ME,
  notices,
  noticeText,
  openDocument,
  press,
  river,
  save,
  saveButton,
  saves,
} from "./web-studio-takeover";

import type {
  EditedCollection,
  EditingServer,
} from "./web-studio-editing-server";

const NEWER =
  "A newer version was saved. Compare or copy your changes, then reload.";

const ELSEWHERE = /somebody else saved|saved somewhere else/;

let editing: EditingServer;
let network: ReturnType<typeof connectEditing>["network"];

beforeEach(() => {
  ({ editing, network } = connectEditing());
});

afterEach(closeStudio);

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const stored = (collection: EditedCollection) =>
  editing.read(collection, DOC).values[KIND[collection].text];

async function loseTurn(collection: EditedCollection, words: string) {
  type(KIND[collection].text, words);
  await pass(700);
  river(collection).takesOver();
  comeBackToTab();
  await pass(4000);
  expect(noticeText()).toContain("river@example.org is editing this");
  expect(stored(collection)).not.toBe(words);
}

async function takeOver(collection: EditedCollection) {
  await press(button("Take over editing"));
  await pass(4000);
  expect(notices()).toEqual([]);
  expect(editing.holder(collection, DOC)).toEqual(ME);
}

describe("newer data that arrives while I can only read", () => {
  async function getNewerData(collection: EditedCollection) {
    river(collection).saves({ [KIND[collection].text]: "River wrote this" });
    river(collection).types();
    router.refresh();
    comeBackToTab();
    await pass(2000);
    expect(field(KIND[collection].text).value).toBe("My own words");
    expect(noticeText()).toContain(NEWER);
  }

  const showCurrentDraft = (collection: EditedCollection) => {
    network.session = (pathname) =>
      /\/(?:menu|page)-history$/.test(pathname)
        ? Response.json({ current: editing.read(collection, DOC).values })
        : null;
  };

  async function compare() {
    fireEvent.click(button("Compare changes"));
    await pass(300);
    const dialog = screen.getByRole("dialog", { name: "Compare changes" });

    const column = (name: string) =>
      within(dialog).getByRole("heading", { name }).closest("section")
        ?.textContent;

    return { ...within(dialog), column };
  }

  it.each([
    ["pages", "as I opened it", "The title"],
    ["pages", "as I saved it last", "My first words"],
    ["navigation", "as I opened it", "The label"],
    ["navigation", "as I saved it last", "My first words"],
  ] as const)(
    "compares my words in the %s with it %s",
    async (collection, when, started) => {
      showCurrentDraft(collection);
      await openDocument(collection);

      if (when === "as I saved it last") {
        type(KIND[collection].text, started);
        await save(collection);
      }

      await loseTurn(collection, "My own words");
      await getNewerData(collection);
      const { column } = await compare();
      expect(column("Started from")).toContain(started);
      expect(column("Started from")).not.toContain("River wrote this");
      expect(column("Current draft")).toContain("River wrote this");
      expect(column("Your unsaved work")).toContain("My own words");
    },
  );

  it.each(KEPT_IN_TURNS)(
    "compares my words in the %s with it as I opened it, when I was away",
    async (collection) => {
      const { text } = KIND[collection];
      showCurrentDraft(collection);
      const editor = await openDocument(collection);
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        await wait(3000);

        return serve();
      });
      type(text, "My own words");
      await pass(700);

      if (collection === "navigation") {
        fireEvent.click(saveButton());
      }

      await pass(2000);
      expect(saves(collection)).toHaveLength(1);
      await editor.leave();
      river(collection).takesOver();
      river(collection).saves({ [text]: "River wrote this" });
      river(collection).types();
      editor.arrives({ ...(await editor.load()), isLeft: false });
      await pass(5000);
      expect(field(text).value).toBe("My own words");
      const { column } = await compare();
      expect(column("Started from")).toContain(DOCUMENTS[collection][text]);
      expect(column("Started from")).not.toContain("River wrote this");
    },
  );

  it.each(KINDS)("lets me copy my words in the %s", async (collection) => {
    await openDocument(collection);
    await loseTurn(collection, "My own words");
    await getNewerData(collection);
    const dialog = await compare();
    const copy = { name: "Copy Your unsaved work" };
    fireEvent.click(dialog.getByRole("button", copy));
    await pass(100);

    expect(
      dialog.getByRole("textbox", { name: "Your unsaved work" }),
    ).toHaveProperty("value", expect.stringContaining("My own words"));
  });
});

describe("page data that arrives after a takeover", () => {
  it.each(KINDS)(
    "never brings older text back in the %s",
    async (collection) => {
      const { text } = KIND[collection];

      const editor = await openDocument(collection, {
        before: () => river(collection).types(),
      });

      await pass(1000);
      const older = await editor.load();
      await takeOver(collection);
      type(text, "My words");
      await save(collection);
      expect(stored(collection)).toBe("My words");
      editor.arrives(older);
      await pass(1000);
      expect(field(text).value).toBe("My words");
      type(text, "My words go on");
      await save(collection);
      expect(stored(collection)).toBe("My words go on");
      expect(screen.queryByText(ELSEWHERE)).toBeNull();
    },
  );

  it.each([
    ["pages", "before"],
    ["pages", "after"],
    ["navigation", "before"],
    ["navigation", "after"],
  ] as const)(
    "counts my save in the %s as mine when the data was read %s it",
    async (collection, read) => {
      const { text } = KIND[collection];
      await openDocument(collection, {
        before: () => river(collection).types(),
      });
      await pass(1000);
      await takeOver(collection);
      editing.meet("PATCH", `/api/${collection}/`, async (serve) => {
        if (read === "before") {
          router.refresh();
          await wait(1000);

          return serve();
        }

        const answer = serve();
        router.refresh();
        await wait(1000);

        return answer;
      });

      type(text, "My words");
      await save(collection);
      await pass(2000);
      expect(field(text).value).toBe("My words");
      type(text, "My words go on");
      await save(collection);
      expect(stored(collection)).toBe("My words go on");
      expect(screen.queryByText(ELSEWHERE)).toBeNull();
    },
  );
});

describe("taking back after my own saves", () => {
  it("sends the words typed during two saves", async () => {
    await openDocument();

    for (const [index, words] of ["One", "One two"].entries()) {
      editing.meet("PATCH", "/api/pages/", async (serve) => {
        const answer = serve();
        await wait(1500);

        return answer;
      });
      type("title", words);

      while (saves("pages").length === index) {
        await pass(250);
      }
    }

    type("title", "One two three");
    await pass(1700);
    expect(saves("pages")).toHaveLength(2);
    expect(stored("pages")).toBe("One two");
    river("pages").takesOver();
    await pass(4000);
    expect(noticeText()).not.toContain(NEWER);
    await takeOver("pages");
    expect(stored("pages")).toBe("One two three");
  });

  it.each(KEPT_IN_TURNS)(
    "recognises my save of the %s whose answer was lost",
    async (collection) => {
      await openDocument(collection);
      editing.meet("PATCH", `/api/${collection}/`, (serve) => {
        serve();

        throw new TypeError("Failed to fetch");
      });
      type(KIND[collection].text, "My words");
      await pass(700);

      if (collection === "navigation") {
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
      }

      await pass(2000);
      expect(stored(collection)).toBe("My words");
      river(collection).takesOver();
      comeBackToTab();
      await pass(1000);
      expect(noticeText()).toContain("river@example.org is editing this");
      expect(noticeText()).not.toContain(NEWER);
      await takeOver(collection);
      type(KIND[collection].text, "My words go on");
      await save(collection);
      expect(stored(collection)).toBe("My words go on");
      expect(screen.queryByText(ELSEWHERE)).toBeNull();
    },
  );

  it.each(KEPT_IN_TURNS)(
    "sends my save of the %s again that never arrived",
    async (collection) => {
      await openDocument(collection);
      editing.meet("PATCH", `/api/${collection}/`, () => {
        throw new TypeError("Failed to fetch");
      });
      type(KIND[collection].text, "My words");
      await pass(700);

      if (collection === "navigation") {
        fireEvent.click(saveButton());
      }

      await pass(2000);
      expect(saves(collection)).toHaveLength(1);
      river(collection).takesOver();
      comeBackToTab();
      await pass(1000);
      expect(noticeText()).toContain("river@example.org is editing this");
      await takeOver(collection);
      expect(stored(collection)).toBe("My words");
    },
  );

  it("says so when somebody saved after my save whose answer was lost", async () => {
    await openDocument();
    editing.meet("PATCH", "/api/pages/", (serve) => {
      serve();

      throw new TypeError("Failed to fetch");
    });
    type("title", "My words");
    await pass(2700);
    river("pages").takesOver();
    comeBackToTab();
    await pass(1000);
    river("pages").saves({ title: "River wrote this" });
    await takeOver("pages");
    expect(
      screen.getByText(/After that, somebody else saved this page/),
    ).toBeTruthy();
    expect(field("title").value).toBe("My words");
    expect(stored("pages")).toBe("River wrote this");
  });

  it("no longer calls the draft autosaved, which the takeover kept as a version", async () => {
    await openDocument();
    type("title", "My words");
    await pass(4000);
    expect(state().badge).toBe("Autosaved draft");
    river("pages").takesOver();
    comeBackToTab();
    await pass(1000);
    await takeOver("pages");
    expect(state().badge).not.toBe("Autosaved draft");
    type("title", "My words go on");
    await pass(4000);
    expect(state().badge).toBe("Autosaved draft");
    expect(saves("pages")).toHaveLength(2);
  });
});
