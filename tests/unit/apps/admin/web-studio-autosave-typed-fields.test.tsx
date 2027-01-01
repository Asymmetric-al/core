// @vitest-environment jsdom

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import { lexicalEditor } from "../../../../apps/admin/node_modules/@payloadcms/richtext-lexical/dist/index.js";
import { buildFormState } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { UndoSectionRemoval } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/UndoSectionRemoval";
import { Pages } from "../../../../apps/admin/src/cms/collections/pages";
import {
  keepSavedForm,
  openForm,
  readSavedForm,
  withoutOlderText,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-sent-form";
import {
  asksBeforeUnload,
  closeStudio,
  connectStudio,
  DOC,
  formStatePace,
  formStateServer,
  held,
  OPENED,
  openStudioEditor,
  pass,
  payloadForm,
  saved,
  savedAs,
  state,
} from "./web-studio-payload-editor";

import type {
  FieldState,
  FormState,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";

const labelled = (slug: string) => ({
  slug,
  fields: [{ name: "label", type: "text" as const }],
});

const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "studio-typed-fields-test",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  editor: lexicalEditor(),
  collections: [
    Pages,
    ...["forms", "media", "navigation", "site-presentations", "tenants"].map(
      labelled,
    ),
  ],
});

payload.logger = getLogger();

payload.importMap = {};

for (const config of payload.config.collections) {
  payload.collections[config.slug] = { config, customIDType: undefined };
}

const req = await createPayloadRequest({ payload, user: null });

const requestSchema = z.object({
  data: z.record(z.string(), z.unknown()).optional(),
  formState: z.record(z.string(), z.looseObject({})).optional(),
  skipValidation: z.boolean().optional(),
});

async function answerFormState(args: unknown): Promise<{ state: FormState }> {
  const { data, formState, skipValidation } = requestSchema.parse(
    structuredClone(args),
  );

  return await buildFormState({
    id: DOC,
    collectionSlug: "pages",
    data,
    docPermissions: { create: true, fields: true, read: true, update: true },
    docPreferences: { fields: {} },
    formState,
    mockRSCs: true,
    operation: "update",
    req,
    schemaPath: "pages",
    skipClientConfigAuth: true,
    skipValidation,
  });
}

const richText = (text: string) => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "text",
            detail: 0,
            format: 0,
            mode: "normal",
            style: "",
            text,
            version: 1,
          },
        ],
        direction: null,
        format: "",
        indent: 0,
        version: 1,
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
});

const SITE = "33333333-3333-4333-8333-333333333333";
const OLDER_SITE = "33333333-3333-4333-8333-333333333334";
const NEWER_SITE = "33333333-3333-4333-8333-333333333335";
const OLDER_PHOTO = "22222222-2222-4222-8222-222222222221";
const NEWER_PHOTO = "22222222-2222-4222-8222-222222222222";

const page = {
  id: DOC,
  _status: "draft",
  content: richText("The body"),
  family: "standard",
  layout: [
    { id: "hero", blockType: "hero", headline: "The hero" },
    {
      id: "faq",
      blockType: "faq",
      heading: "The questions",
      items: [
        { id: "first", answer: "Answer one", question: "Question one" },
        { id: "second", answer: "Answer two", question: "Question two" },
      ],
    },
    { id: "body", blockType: "rich-text", body: richText("The section") },
  ],
  legacyContentFallback: true,
  site: SITE,
  slug: "about",
  summary: "The summary",
  title: "The title",
  updatedAt: OPENED,
};

type StoredPage = Partial<Omit<typeof page, "layout">> & {
  layout?: Record<string, FieldState["value"]>[];
  seoDescription?: string;
};

let network: ReturnType<typeof connectStudio>;

beforeEach(() => {
  network = connectStudio();
  formStateServer.answer = answerFormState;
});

afterEach(closeStudio);

async function openPage() {
  const { state: fields } = await answerFormState({ data: page });
  await openStudioEditor({ fields });
}

function edit(path: string, value: FieldState["value"]) {
  fireEvent.keyDown(document.body, { key: "a" });
  act(() => {
    payloadForm().dispatchFields({ type: "UPDATE", path, value });
    payloadForm().setModified(true);
  });
}

function changeRows(change: (form: ReturnType<typeof payloadForm>) => void) {
  fireEvent.keyDown(document.body, { key: "a" });
  act(() => {
    change(payloadForm());
    payloadForm().setModified(true);
  });
}

const valueOf = (path: string): FieldState["value"] =>
  payloadForm().getField(path)?.value;

const rowsOf = (path: string) =>
  payloadForm()
    .getField(path)
    ?.rows?.map(({ id }) => id);

const lastSave = () => network.saves.at(-1)?.body;

async function savingSlowly(change: () => void, answer = saved) {
  const slow = held();
  network.answers.push(slow.answer);
  change();
  await pass(2600);
  expect(network.saves).toHaveLength(1);

  return async () => {
    slow.release(answer);
    await pass(500);
  };
}

async function expectEverythingStored(expected: StoredPage) {
  expect(asksBeforeUnload()).toBe(true);
  expect(state().autosave[0]).not.toBe("Saved");
  await pass(10_000);
  expect(lastSave()).toMatchObject(expected);
  expect(state().autosave[0]).toBe("Saved");
  expect(asksBeforeUnload()).toBe(false);
}

const typed: [
  string,
  string,
  FieldState["value"],
  FieldState["value"],
  StoredPage,
][] = [
  ["text", "title", "Older", "Newer", { title: "Newer" }],
  ["textarea", "seoDescription", "Older", "Newer", { seoDescription: "Newer" }],
  ["emptied textarea", "seoDescription", "Older", "", { seoDescription: "" }],
  ["select", "family", "project", "missionary", { family: "missionary" }],
  [
    "checkbox",
    "legacyContentFallback",
    false,
    true,
    { legacyContentFallback: true },
  ],
  ["relationship", "site", OLDER_SITE, NEWER_SITE, { site: NEWER_SITE }],
  [
    "rich text",
    "content",
    richText("Older"),
    richText("Newer"),
    { content: richText("Newer") },
  ],
  [
    "text in a section",
    "layout.0.headline",
    "Older",
    "Newer",
    { layout: [{ headline: "Newer" }, {}, {}] },
  ],
  [
    "image of a section",
    "layout.0.backgroundImage",
    OLDER_PHOTO,
    NEWER_PHOTO,
    { layout: [{ backgroundImage: NEWER_PHOTO }, {}, {}] },
  ],
  [
    "cleared image of a section",
    "layout.0.backgroundImage",
    OLDER_PHOTO,
    null,
    { layout: [{ backgroundImage: null }, {}, {}] },
  ],
  [
    "text in a row of a section",
    "layout.1.items.1.answer",
    "Older",
    "Newer",
    { layout: [{}, { items: [{}, { answer: "Newer" }] }, {}] },
  ],
  [
    "rich text in a section",
    "layout.2.body",
    richText("Older"),
    richText("Newer"),
    { layout: [{}, {}, { body: richText("Newer") }] },
  ],
];

describe("FR-143: each kind of field a page has", () => {
  it.each(typed)(
    "keeps %s changed while its older value is being saved",
    async (_kind, path, older, newer, expected) => {
      await openPage();
      const release = await savingSlowly(() => edit(path, older));

      edit(path, newer);
      edit("summary", "Typed last");
      await release();

      expect(valueOf(path)).toEqual(newer);
      await expectEverythingStored({ ...expected, summary: "Typed last" });
      expect(valueOf(path)).toEqual(newer);
    },
  );

  it.each(typed)(
    "keeps %s changed after the save was stored and before the form has its answer",
    async (_kind, path, older, newer, expected) => {
      await openPage();
      const release = await savingSlowly(() => edit(path, older));

      formStatePace.ms = 1500;
      await release();
      edit(path, newer);
      edit("summary", "Typed last");
      await pass(1500);

      expect(valueOf(path)).toEqual(newer);
      formStatePace.ms = 0;
      await expectEverythingStored({ ...expected, summary: "Typed last" });
      expect(valueOf(path)).toEqual(newer);
    },
  );
});

type RowChange = [
  string,
  (form: ReturnType<typeof payloadForm>) => void,
  string,
  string[],
  Record<string, FieldState["value"]>,
];

const rowChanges: RowChange[] = [
  [
    "a section removed",
    (form) => form.removeFieldRow({ path: "layout", rowIndex: 0 }),
    "layout",
    ["faq", "body"],
    { "layout.0.heading": "The questions" },
  ],
  [
    "the last section removed",
    (form) => form.removeFieldRow({ path: "layout", rowIndex: 2 }),
    "layout",
    ["hero", "faq"],
    { "layout.2.body": undefined },
  ],
  [
    "a section moved",
    (form) =>
      form.moveFieldRow({
        moveFromIndex: 0,
        moveToIndex: 1,
        path: "layout",
      }),
    "layout",
    ["faq", "hero", "body"],
    { "layout.0.heading": "The questions", "layout.1.headline": "The hero" },
  ],
  [
    "a row of a section removed",
    (form) => form.removeFieldRow({ path: "layout.1.items", rowIndex: 0 }),
    "layout.1.items",
    ["second"],
    { "layout.1.items.0.answer": "Answer two" },
  ],
  [
    "a row of a section moved",
    (form) =>
      form.moveFieldRow({
        moveFromIndex: 0,
        moveToIndex: 1,
        path: "layout.1.items",
      }),
    "layout.1.items",
    ["second", "first"],
    {
      "layout.1.items.0.answer": "Answer two",
      "layout.1.items.1.answer": "Answer one",
    },
  ],
];

describe("FR-143: sections and rows changed while a save was on its way", () => {
  it.each(rowChanges)(
    "keeps %s before the save is stored",
    async (_change, change, path, ids, values) => {
      await openPage();
      const release = await savingSlowly(() => edit("title", "Older"));

      changeRows(change);
      await release();

      expect(rowsOf(path)).toEqual(ids);
      await expectEverythingStored({ title: "Older" });
      expect(rowsOf(path)).toEqual(ids);

      for (const [field, value] of Object.entries(values)) {
        expect([field, valueOf(field)]).toEqual([field, value]);
      }
    },
  );

  it.each(rowChanges)(
    "keeps %s before the form has the answer",
    async (_change, change, path, ids, values) => {
      await openPage();
      const release = await savingSlowly(() => edit("title", "Older"));

      formStatePace.ms = 1500;
      await release();
      changeRows(change);
      await pass(1500);

      expect(rowsOf(path)).toEqual(ids);
      formStatePace.ms = 0;
      await expectEverythingStored({ title: "Older" });
      expect(rowsOf(path)).toEqual(ids);

      for (const [field, value] of Object.entries(values)) {
        expect([field, valueOf(field)]).toEqual([field, value]);
      }
    },
  );

  async function openWithUndo() {
    const { state: fields } = await answerFormState({ data: page });
    await openStudioEditor({
      fields: {
        ...fields,
        summary: {
          ...fields.summary,
          customComponents: { Field: <UndoSectionRemoval /> },
        },
      },
    });
  }

  it("focuses Undo for each consecutive section removal without replacing the live region", async () => {
    await openWithUndo();
    const status = screen.getByRole("status", { name: "Section changes" });

    for (const rowIndex of [1, 0]) {
      changeRows((form) => form.removeFieldRow({ path: "layout", rowIndex }));
      const undo = screen.getByRole("button", { name: "Undo removal" });
      expect(document.activeElement).toBe(undo);
      expect(status.isConnected).toBe(true);
      undo.blur();
    }
  });

  it("ends the undo offer after a reorder", async () => {
    await openWithUndo();
    changeRows((form) => form.removeFieldRow({ path: "layout", rowIndex: 1 }));
    expect(screen.getByRole("button", { name: "Undo removal" })).toBeTruthy();
    changeRows((form) =>
      form.moveFieldRow({ moveFromIndex: 1, moveToIndex: 0, path: "layout" }),
    );
    expect(screen.queryByRole("button", { name: "Undo removal" })).toBeNull();
  });

  it("undoes just the removed section, retaining its row identities and edits made after removal", async () => {
    await openWithUndo();
    const status = screen.getByRole("status", { name: "Section changes" });
    expect(status.textContent).toBe("");
    changeRows((form) => form.removeFieldRow({ path: "layout", rowIndex: 1 }));
    expect(status.textContent).toBe("Section removed.");

    const undo = screen.getByRole("button", {
      name: "Undo removal",
      description: "Section removed.",
    });

    expect(document.activeElement).toBe(undo);
    edit("layout.0.headline", "A new headline");
    fireEvent.click(undo);
    expect(rowsOf("layout")).toEqual(["hero", "faq", "body"]);
    expect(status.textContent).toBe("");
    expect(status.isConnected).toBe(true);
    expect(rowsOf("layout.1.items")).toEqual(["first", "second"]);
    expect(valueOf("layout.1.items.1.answer")).toBe("Answer two");
    expect(valueOf("layout.0.headline")).toBe("A new headline");
    expect(screen.queryByRole("button", { name: "Undo removal" })).toBeNull();
  });

  it("keeps a section added and filled in", async () => {
    await openPage();
    const release = await savingSlowly(() => edit("title", "Older"));

    changeRows((form) =>
      form.addFieldRow({
        blockType: "testimonial",
        path: "layout",
        rowIndex: 1,
        schemaPath: "pages.layout",
      }),
    );
    edit("layout.1.quote", "Said during the save");
    edit("summary", "Typed last");
    await release();

    expect(rowsOf("layout")).toHaveLength(4);
    expect(valueOf("layout.1.quote")).toBe("Said during the save");
    await expectEverythingStored({
      layout: [
        { id: "hero", headline: "The hero" },
        { blockType: "testimonial", quote: "Said during the save" },
        { id: "faq", heading: "The questions" },
        { id: "body" },
      ],
    });
  });
});

describe("FR-143: an answer about rows that moved since it was asked for", () => {
  it("puts a new row's fields nowhere but in that row", async () => {
    await openPage();
    formStatePace.ms = 1500;
    changeRows((form) =>
      form.addFieldRow({ path: "layout.1.items", schemaPath: "pages.layout" }),
    );
    await pass(500);
    changeRows((form) =>
      form.moveFieldRow({ moveFromIndex: 1, moveToIndex: 0, path: "layout" }),
    );
    const paths = Object.keys(payloadForm().getFields());
    await pass(4000);

    expect(rowsOf("layout")).toEqual(["faq", "hero", "body"]);
    expect(rowsOf("layout.0.items")).toHaveLength(3);
    expect(
      Object.keys(payloadForm().getFields()).filter(
        (path) => !paths.includes(path) && !path.startsWith("layout.0.items.2"),
      ),
    ).toEqual([]);
    expect(Object.keys(payloadForm().getFields())).toContain(
      "layout.0.items.2.question",
    );
  });
});

describe("FR-143: text that reaches the form while a Save Draft is on its way", () => {
  it("keeps it and stores it", async () => {
    await openPage();
    const slow = held();
    network.answers.push(slow.answer);
    edit("content", richText("Older"));
    await pass(300);
    fireEvent.click(screen.getByRole("button", { name: "Save Draft" }));
    await pass(300);
    expect(network.saves).toHaveLength(1);

    edit("content", richText("Older and newer"));
    slow.release(saved);
    await pass(500);

    expect(valueOf("content")).toEqual(richText("Older and newer"));
    await pass(10_000);
    expect(lastSave()).toMatchObject({ content: richText("Older and newer") });
    expect(asksBeforeUnload()).toBe(false);
  });
});

describe("FR-143: an answer for the form of a link inside rich text", () => {
  it("keeps its values, although the page has fields of the same name with other text", async () => {
    await openPage();
    const linkFields = { title: { valid: true, value: "The link's title" } };
    formStateServer.answer = async () => ({ state: linkFields });
    const { getFormState } = payloadForm();

    const answerFor = async (schemaPath: string) => {
      const { state: fields } = await getFormState({
        id: DOC,
        collectionSlug: "pages",
        docPermissions: { fields: true },
        docPreferences: { fields: {} },
        formState: linkFields,
        operation: "update",
        schemaPath,
      });

      return fields;
    };

    await expect(
      answerFor("pages.content.lexical_internal_feature.link.fields"),
    ).resolves.toEqual(linkFields);
    await expect(answerFor("pages")).resolves.toEqual({
      title: { valid: true },
    });
  });
});

describe("FR-143: an answer that belongs to another save", () => {
  it("is compared with nothing, so no typed value counts as unchanged", () => {
    const typedFields = { title: { value: "Typed" } };
    const close = openForm("pages/1", () => typedFields);
    keepSavedForm("pages/1", "2026-12-01T09:00:00.000Z", typedFields);

    const kept = (updatedAt: string) =>
      withoutOlderText(
        { title: { valid: true, value: "Older" } },
        readSavedForm("pages/1", { updatedAt }),
        typedFields,
      );

    expect(kept("2026-12-01T08:00:00.000Z")).toEqual({
      title: { valid: true },
    });
    expect(kept("2026-12-01T09:00:00.000Z")).toEqual({
      title: { valid: true, value: "Older" },
    });

    close();
    expect(
      readSavedForm("pages/1", { updatedAt: "2026-12-01T09:00:00.000Z" }),
    ).toEqual({});
  });
});

describe("FR-143: what the server works out still arrives", () => {
  it("takes the server's values where nothing was typed since the save left", async () => {
    await openPage();

    const release = await savingSlowly(
      () => edit("title", "Older"),
      savedAs((body) => ({
        ...body,
        seoDescription: "Filled in by the server",
        slug: "older",
        title: "Older, tidied",
      })),
    );

    edit("title", "Newer");
    edit("summary", "Typed last");
    await release();

    expect(valueOf("slug")).toBe("older");
    expect(valueOf("seoDescription")).toBe("Filled in by the server");
    expect(valueOf("updatedAt")).not.toBe(OPENED);
    expect(valueOf("title")).toBe("Newer");
    await expectEverythingStored({ slug: "older", title: "Newer" });
  });

  it.each([1, 2])(
    "takes them although the check about a new question is lost (%s lost)",
    async (lost) => {
      await openPage();

      const release = await savingSlowly(
        () => edit("title", "Older"),
        savedAs((body) => ({ ...body, slug: "older" })),
      );

      let asked = 0;

      formStateServer.answer = async (args) => {
        asked += 1;

        if (asked > 1 && asked <= lost + 1) {
          throw new TypeError("Failed to fetch");
        }

        return await answerFormState(args);
      };

      changeRows((form) =>
        form.addFieldRow({
          path: "layout.1.items",
          schemaPath: "pages.layout",
        }),
      );
      await release();
      await pass(1000);

      expect(asked).toBeGreaterThan(lost + 1);
      expect(valueOf("slug")).toBe("older");
      await expectEverythingStored({ slug: "older", title: "Older" });
      expect(rowsOf("layout.1.items")).toHaveLength(3);
      expect(Object.keys(payloadForm().getFields())).toContain(
        "layout.1.items.2.question",
      );
    },
  );
});
