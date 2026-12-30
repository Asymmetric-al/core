// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runDetached } from "../../../../apps/admin/lib/detached";
import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import { buildFormState } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js";
import {
  BasePayload,
  buildConfig,
  createClientConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import {
  closeStudio,
  connectStudio,
  formStateServer,
  held,
  openStudioEditor,
  PageLink,
  pass,
  payloadForm,
  saved,
  savedAs,
  type,
} from "./web-studio-payload-editor";

const text = (name: string) => ({ name, type: "text" as const });
const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "studio-form-rows-test",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  routes: { admin: "/web-studio", api: "/web-studio/api" },
  collections: [
    {
      slug: "navigation",
      admin: { useAsTitle: "label" },
      fields: [
        text("label"),
        {
          name: "items",
          type: "array",
          fields: [
            text("label"),
            text("href"),
            { name: "openInNewTab", type: "checkbox", defaultValue: false },
          ],
        },
      ],
    },
    {
      slug: "pages",
      admin: { useAsTitle: "title" },
      fields: [
        text("title"),
        text("summary"),
        {
          name: "layout",
          type: "blocks",
          blocks: [
            {
              slug: "faq",
              fields: [
                { name: "items", type: "array", fields: [text("question")] },
              ],
            },
          ],
        },
      ],
    },
  ],
});

payload.logger = getLogger();

payload.importMap = {};

for (const config of payload.config.collections) {
  payload.collections[config.slug] = { config, customIDType: undefined };
}

const req = await createPayloadRequest({ payload, user: null });

const config = createClientConfig({
  config: payload.config,
  i18n: req.i18n,
  importMap: {},
  user: true,
});

const request = z.looseObject({
  collectionSlug: z.enum(["navigation", "pages"]),
  checkForStaleData: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  formState: z.record(z.string(), z.looseObject({})).optional(),
  skipValidation: z.boolean().optional(),
});

async function fieldsFor(args: z.infer<typeof request>) {
  const { collectionSlug, data, formState, skipValidation } = args;

  return await buildFormState({
    collectionSlug,
    data,
    docPermissions: { create: true, fields: true, read: true, update: true },
    docPreferences: { fields: {} },
    formState,
    mockRSCs: true,
    operation: args.id === undefined ? "create" : "update",
    req,
    schemaPath: collectionSlug,
    skipClientConfigAuth: true,
    skipValidation,
  });
}

const link = {
  id: "keep",
  label: "Keep",
  href: "https://example.org",
  openInNewTab: true,
};

const checks: z.infer<typeof request>[] = [];
let isStale = false;
let network: ReturnType<typeof connectStudio>;
const gates: PromiseWithResolvers<boolean>[] = [];

beforeEach(() => {
  network = connectStudio();
  checks.length = 0;
  gates.length = 0;
  isStale = false;
  formStateServer.config = config;
  formStateServer.answer = async (args) => {
    const sent = request.parse(structuredClone(args));
    checks.push(sent);
    const gate = gates.shift();

    if (gate && !(await gate.promise)) {
      throw new TypeError("Failed to fetch");
    }

    return {
      ...(await fieldsFor(sent)),
      staleDataState: { isStale: isStale && sent.checkForStaleData === true },
    };
  };
});

afterEach(closeStudio);

function holdCheck() {
  const gate = Promise.withResolvers<boolean>();
  gates.push(gate);

  return async (isAnswered = true) => {
    await act(async () => {
      gate.resolve(isAnswered);
      await gate.promise;
    });
  };
}

function loseChecks(count: number) {
  for (let lost = 0; lost < count; lost += 1) {
    const gate = Promise.withResolvers<boolean>();
    gate.resolve(false);
    gates.push(gate);
  }
}

async function openMenu(isNew = false, items = [link]) {
  const { state: fields } = await fieldsFor({
    collectionSlug: "navigation",
    data: { label: "Menu", items },
  });

  await openStudioEditor({ collection: "navigation", fields, isNew });
}

function add(path = "items") {
  act(() => {
    payloadForm().addFieldRow({
      path,
      schemaPath:
        path === "items" ? "navigation.items" : "pages.layout.faq.items",
    });
    payloadForm().setModified(true);
  });
}

const ids = () =>
  payloadForm()
    .getField("items")
    .rows?.map((row) => row.id) ?? [];

async function startSave() {
  await act(async () => {
    runDetached(payloadForm().submit({ disableFormWhileProcessing: false }));
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function settle(count: number, saves = 0, autosaves = 0) {
  await pass(1000);
  expect(checks).toHaveLength(count);
  expect(network.saves).toHaveLength(saves);
  await pass(60_000);
  expect(network.saves).toHaveLength(saves + autosaves);
  expect(checks).toHaveLength(count + autosaves);
}

describe("Web Studio menu checks", () => {
  it.each([true, false])(
    "loads the first item's fields after checking the name (new %s)",
    async (isNew) => {
      await openMenu(isNew, []);
      const release = holdCheck();
      type("label", "Main");
      await pass(250);
      expect(checks).toHaveLength(1);
      add();
      await release();
      expect(payloadForm().getField("items.0.label")).toBeDefined();
      await settle(2);

      expect(screen.getAllByRole("textbox", { name: /^Label/ })).toHaveLength(
        2,
      );
      expect(payloadForm().getField("items.0.openInNewTab").value).toBe(false);
    },
  );

  it("asks again if another item arrives during the second check", async () => {
    await openMenu(true, []);
    const first = holdCheck();
    const second = holdCheck();
    type("label", "Main");
    await pass(250);
    add();
    await first();
    expect(checks).toHaveLength(2);
    add();
    await second();
    await settle(3);
    expect(screen.getAllByRole("textbox", { name: /^Label/ })).toHaveLength(3);
  });

  it("accepts a replacement ID and a cleaned address for an unchanged list", async () => {
    await openMenu();
    network.answers.push(
      savedAs((body) => ({
        ...body,
        items: [{ ...link, id: "stored", href: "https://example.org/clean" }],
      })),
    );
    type("label", "Main");
    await act(async () => {
      await payloadForm().submit();
    });
    await settle(1, 1);
    expect(ids()).toEqual(["stored"]);
    expect(payloadForm().getData().items).toEqual([
      expect.objectContaining({
        id: "stored",
        href: "https://example.org/clean",
      }),
    ]);
  });

  it("stops when Payload abandons a check", async () => {
    await openMenu(true, []);
    const release = holdCheck();
    const controller = new AbortController();

    const answer = payloadForm().getFormState({
      collectionSlug: "navigation",
      schemaPath: "navigation",
      docPermissions: { fields: true },
      docPreferences: { fields: {} },
      operation: "create",
      formState: payloadForm().getFields(),
      signal: controller.signal,
    });

    add();
    controller.abort();
    await release();
    expect((await answer).state).toBeNull();
    await settle(2);
    expect(payloadForm().getField("items.0.label")).toBeDefined();
  });

  it("checks rows added before the saved document arrives and preserves typing during that check", async () => {
    await openMenu();
    const slow = held();
    network.answers.push(slow.answer);
    const release = holdCheck();
    const finish = holdCheck();
    type("label", "Main");
    await startSave();
    expect(network.saves).toHaveLength(1);
    add();
    slow.release(saved);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(checks[0]?.data).toMatchObject({ items: [link] });
    await release();
    expect(checks).toHaveLength(2);
    type("label", "Changed name");
    type("items.0.label", "Changed link");
    await finish();
    await settle(2, 1);
    expect(payloadForm().getData()).toMatchObject({
      label: "Changed name",
      items: [{ label: "Changed link" }, { openInNewTab: false }],
    });
  });

  it("keeps both fields typed during the save, with no row check needed", async () => {
    await openMenu();
    const slow = held();
    network.answers.push(slow.answer);
    type("label", "Main");
    await startSave();
    expect(network.saves).toHaveLength(1);
    type("label", "New name");
    type("items.0.label", "New link");
    slow.release(saved);
    await pass(250);

    expect(payloadForm().getData()).toMatchObject({
      label: "New name",
      items: [{ label: "New link" }],
    });
    await settle(1, 1);
  });
});

describe.each(["check", "save"])("when the %s answer is on its way", (kind) => {
  it.each(["add", "move up", "remove", "duplicate", "remove then add"])(
    "keeps the current links after %s",
    async (change) => {
      await openMenu();
      const release = holdCheck();

      if (change === "add") {
        type("label", "Main");
      } else {
        add();
      }

      const saving = kind === "save";

      if (saving) {
        network.answers.push(
          savedAs((body) => ({ ...body, label: "Cleaned" })),
        );
        await startSave();
      } else {
        await pass(250);
      }

      expect(checks).toHaveLength(1);
      expect(Boolean(checks[0]?.data)).toBe(saving);

      act(() => {
        const form = payloadForm();

        if (change === "move up") {
          form.moveFieldRow({
            path: "items",
            moveFromIndex: 1,
            moveToIndex: 0,
          });
        } else if (change === "duplicate") {
          form.dispatchFields({
            type: "DUPLICATE_ROW",
            path: "items",
            rowIndex: 1,
          });
        } else if (change.startsWith("remove")) {
          form.removeFieldRow({ path: "items", rowIndex: 1 });
        }

        form.setModified(true);
      });

      if (change.endsWith("add")) {
        add();
      }

      const expected = ids();
      await release();
      await settle(2, saving ? 1 : 0);
      expect(ids()).toEqual(expected);
      const kept = change === "move up" ? 1 : 0;
      expect(payloadForm().getField(`items.${kept}.openInNewTab`).value).toBe(
        true,
      );
      expect(payloadForm().getData().items).toMatchObject(
        expected.map((id) =>
          id === link.id ? link : { id, openInNewTab: false },
        ),
      );
      expect(screen.getAllByRole("textbox", { name: /^Label/ })).toHaveLength(
        expected.length + 1,
      );
      expect(
        payloadForm()
          .getField("items")
          .rows?.some((row) => row.isLoading),
      ).toBe(false);

      const originalName = change === "add" ? "Main" : "Menu";
      expect(payloadForm().getField("label").value).toBe(
        saving ? "Cleaned" : originalName,
      );

      const follow = checks[1];
      expect(follow?.data).toBeUndefined();

      for (const key of [
        "returnLockStatus",
        "updateLastEdited",
        "checkForStaleData",
        "returnLivePreviewURL",
        "returnPreviewURL",
      ]) {
        expect(follow?.[key]).toBeFalsy();
      }
    },
  );
});

describe("page questions", () => {
  it("keeps a saved replacement ID and cleaned question in an unchanged list when another list grows", async () => {
    const first = {
      id: "first",
      blockType: "faq",
      items: [{ id: "one", question: "First" }],
    };

    const second = {
      id: "second",
      blockType: "faq",
      items: [{ id: "two", question: "Second" }],
    };

    const { state: fields } = await fieldsFor({
      collectionSlug: "pages",
      data: { title: "About", layout: [first, second] },
    });

    await openStudioEditor({ fields });
    const release = holdCheck();
    network.answers.push(
      savedAs((body) => ({
        ...body,
        layout: [
          { ...first, items: [{ id: "stored", question: "Cleaned" }] },
          second,
        ],
      })),
    );
    type("title", "FAQ");
    await startSave();
    expect(checks[0]?.data).toBeDefined();
    add("layout.1.items");
    await release();
    expect(payloadForm().getField("layout.1.items.1.question")).toBeDefined();
    await settle(2, 1, 1);
    expect(
      payloadForm()
        .getField("layout.0.items")
        .rows?.map((row) => row.id),
    ).toEqual(["stored"]);
    expect(payloadForm().getField("layout.0.items.0.id").value).toBe("stored");
    expect(payloadForm().getField("layout.0.items.0.question").value).toBe(
      "Cleaned",
    );
  });

  it.each([false, true])(
    "finishes an added question in this editor (drawer %s)",
    async (drawer) => {
      const { state: fields } = await fieldsFor({
        collectionSlug: "pages",
        data: {
          title: "About",
          layout: [
            {
              id: "faq",
              blockType: "faq",
              items: [{ id: "one", question: "First" }],
            },
          ],
        },
      });

      if (drawer) {
        formStateServer.drawerFields = fields;
        await openStudioEditor({ summaryField: <PageLink name="Add page" /> });
        fireEvent.click(screen.getByRole("button", { name: "Add page" }));
        await pass(500);
      } else {
        await openStudioEditor({ fields });
      }

      const here = drawer ? within(screen.getByRole("dialog")) : screen;
      expect(here.getAllByRole("textbox", { name: /Question/ })).toHaveLength(
        1,
      );
      const release = holdCheck();
      fireEvent.change(here.getByRole("textbox", { name: /^Title/ }), {
        target: { value: "FAQ" },
      });
      await pass(250);
      expect(checks).toHaveLength(1);
      add("layout.0.items");
      await release();
      expect(payloadForm().getField("layout.0.items.1.question")).toBeDefined();
      await settle(2, 0, drawer ? 0 : 1);
      expect(here.getAllByRole("textbox", { name: /Question/ })).toHaveLength(
        2,
      );
    },
  );
});

describe("when the check about new rows gets no answer", () => {
  it.each([1, 2])(
    "still says that somebody else changed the menu (%s lost)",
    async (lost) => {
      await openMenu();
      isStale = true;
      const release = holdCheck();
      type("label", "Main");
      await pass(250);
      add();
      loseChecks(lost);
      await release();
      await pass(2000);

      expect(
        screen.getByRole("dialog", { name: "Document modified" }),
      ).toBeDefined();
      expect(checks.map((check) => check.checkForStaleData)).toEqual([
        true,
        false,
        false,
        false,
      ]);
    },
  );

  it.each([1, 2])(
    "loads the new link without another change after %s lost",
    async (lost) => {
      await openMenu(true, []);
      const release = holdCheck();
      type("label", "Main");
      await pass(250);
      add();
      loseChecks(lost);
      await release();
      expect(checks).toHaveLength(2);
      expect(payloadForm().getField("items.0.label")).toBeUndefined();
      await settle(4);
      expect(payloadForm().getField("items.0.label")).toBeDefined();
    },
  );

  it("stops after a third loss and loads the link with the next change", async () => {
    await openMenu(true, []);
    const release = holdCheck();
    type("label", "Main");
    await pass(250);
    add();
    loseChecks(3);
    await release();
    await settle(4);
    expect(payloadForm().getField("items.0.label")).toBeUndefined();
    type("label", "Main menu");
    await settle(5);
    expect(payloadForm().getField("items.0.label")).toBeDefined();
  });

  it("uses the first answer once the list is again as it was", async () => {
    await openMenu(true, []);
    const release = holdCheck();
    add();
    await pass(250);
    add();
    loseChecks(1);
    await release();
    expect(checks).toHaveLength(2);
    act(() => {
      payloadForm().removeFieldRow({ path: "items", rowIndex: 1 });
    });
    await pass(1000);
    expect(checks).toHaveLength(2);
    expect(payloadForm().getField("items.0.label")).toBeDefined();
  });

  it("asks nothing more for a menu that was closed in the meantime", async () => {
    await openMenu(true, []);
    const release = holdCheck();
    type("label", "Main");
    await pass(250);
    add();
    loseChecks(1);
    await release();
    cleanup();
    await pass(60_000);
    expect(checks).toHaveLength(2);
  });
});

describe("a page in a drawer", () => {
  it("keeps an answer about it away from the copy that took its place", async () => {
    const pageId = "22222222-2222-4222-8222-222222222222";
    const copyId = "22222222-2222-4222-8222-222222222223";

    const faq = async (title: string, items: string[]) =>
      (
        await fieldsFor({
          collectionSlug: "pages",
          data: {
            title,
            layout: [
              {
                id: `${title} faq`,
                blockType: "faq",
                items: items.map((question) => ({ id: question, question })),
              },
            ],
          },
        })
      ).state;

    formStateServer.drawerFields = await faq("Original", ["One"]);
    await openStudioEditor({
      summaryField: <PageLink id={pageId} name="Open page" />,
    });
    fireEvent.click(screen.getByRole("button", { name: "Open page" }));
    await pass(500);
    const drawer = within(screen.getByRole("dialog"));
    const release = holdCheck();
    add("layout.0.items");
    await pass(250);
    expect(checks.map(({ id }) => id)).toEqual([pageId]);

    formStateServer.drawerFields = await faq("Copy", ["Two", "Three"]);
    await act(async () => {
      await payloadForm().onDuplicate?.({ doc: { id: copyId } });
    });
    await pass(500);
    expect(drawer.getByRole("textbox", { name: /^Title/ })).toHaveProperty(
      "value",
      "Copy",
    );

    const copy = payloadForm().getFields();
    await release();
    await pass(1000);
    expect(checks.map(({ id }) => id)).toEqual([pageId]);
    expect(payloadForm().getFields()).toEqual(copy);
  });
});
