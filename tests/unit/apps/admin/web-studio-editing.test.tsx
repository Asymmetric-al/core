// @vitest-environment jsdom

import { afterEach, beforeEach, expect, test } from "vitest";

import { startEditingServer } from "./web-studio-editing-server";
import {
  closeStudio,
  connectStudio,
  DOC,
  field,
  formStateServer,
  openStudioEditor,
  OPENED,
  pass,
  PERSON,
  router,
  saved,
  SITE,
  type,
} from "./web-studio-payload-editor";
import {
  answerFormState,
  realConfig,
  realFields,
  richText,
} from "./web-studio-real-fields";

import type { EditedCollection, Values } from "./web-studio-editing-server";

const REFRESH_MS = 300;

const ME = { id: PERSON, email: "editor@example.org" };

const DOCUMENTS: Record<EditedCollection, Values> = {
  forms: { title: "The title", site: SITE },
  media: { alt: "The alt", credit: "The credit", site: SITE },
  navigation: {
    items: [{ id: "link-1", kind: "link", label: "Home", sitePath: "/" }],
    label: "The label",
    purpose: "primary",
    site: SITE,
  },
  pages: {
    content: richText("The body"),
    family: "standard",
    layout: [{ id: "hero-1", blockType: "hero", headline: "The hero" }],
    site: SITE,
    slug: "about",
    title: "The title",
  },
};

let network: ReturnType<typeof connectStudio>;
let editing: ReturnType<typeof startEditingServer>;

beforeEach(() => {
  network = connectStudio();
  editing = startEditingServer(ME);
  network.otherwise = async (save) =>
    (await editing.answer(save)) ?? saved(save);
  formStateServer.answer = answerFormState;
  formStateServer.config = realConfig;
  formStateServer.editing = editing;
  formStateServer.load = async (collection, id) => {
    const { updatedAt, values } = editing.read(collection, id);
    const lock = editing.lockOnOpen(collection, id);

    return {
      fields: await realFields(collection, id, values),
      lockedAt: lock?.lastUpdateTime,
      lockedBy: lock?.currentEditor.id,
      pageData: { updatedAt, values },
    };
  };
});

afterEach(closeStudio);

async function openDocument(collection: EditedCollection = "pages") {
  const load = async () => await formStateServer.load?.(collection, DOC);

  editing.store(collection, DOC, DOCUMENTS[collection], OPENED);

  const editor = await openStudioEditor({
    ...(await load()),
    collection,
    locking: true,
  });

  let asked = 0;

  const refresh = async (order: number) => {
    const next = await load();
    await new Promise((resolve) => {
      setTimeout(resolve, REFRESH_MS);
    });

    if (next && order === asked) {
      editor.arrives(next);
    }
  };

  router.refresh.mockImplementation(() => {
    asked += 1;
    void refresh(asked);
  });

  return editor;
}

test.each([
  ["pages", "title"],
  ["navigation", "label"],
  ["media", "alt"],
  ["forms", "title"],
] as const)(
  "keeps %s editable for the person who holds its lock",
  async (collection, name) => {
    await openDocument(collection);
    type(name, "My words");
    await pass(4000);
    expect(editing.holder(collection, DOC)).toEqual(ME);
    expect(field(name).disabled).toBe(false);
    expect(field(name).value).toBe("My words");
    expect(editing.read(collection, DOC).values[name]).toBe(
      collection === "pages" ? "My words" : `The ${name}`,
    );
  },
);
