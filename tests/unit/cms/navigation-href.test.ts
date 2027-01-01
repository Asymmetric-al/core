import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { FieldErrorsToast } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { fieldReducer } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/forms/Form/fieldReducer.js";
import { buildFormState } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js";
import { getDataFromFormState } from "../../../apps/admin/node_modules/payload/dist/exports/shared.js";
import { beforeValidate } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeValidate/index.js";
import {
  BasePayload,
  createPayloadRequest,
  ValidationError,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { refuse } from "../../../apps/admin/src/cms/tenancy/refusal";

import type { JsonBodyValue } from "../../../apps/admin/lib/value-guards";
import type { FormState } from "../../../apps/admin/node_modules/payload/dist/index.js";
import type { DocumentRule } from "../../../apps/admin/src/cms/tenancy/tenant-scoped";

const MENU = "00000000-0000-0000-0000-000000000003";

const menuSchema = z.object({ items: z.array(z.json()) });

let isSafeExternalHref: (href: string) => boolean;
let navigationItemsRule: DocumentRule;
let req: Awaited<ReturnType<typeof createPayloadRequest>>;

beforeAll(async () => {
  ({ isSafeExternalHref, navigationItemsRule } =
    await import("../../../apps/admin/src/cms/tenancy/navigation-rules"));
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  payload.logger = getLogger();
  req = await createPayloadRequest({ payload });
});

function refusalsOf(items: JsonBodyValue[], previous?: JsonBodyValue[]) {
  const merged = { items };

  const refusals = navigationItemsRule({
    req,
    operation: previous ? "update" : "create",
    data: merged,
    merged,
    originalDoc: previous ? { items: previous } : undefined,
    tenant: "00000000-0000-0000-0000-000000000001",
    asActor: false,
  });

  if (refusals instanceof Promise) {
    throw new TypeError("Expected synchronous navigation validation");
  }

  return refusals;
}

function paths(items: JsonBodyValue[]) {
  return refusalsOf(items).map((item) => item.path);
}

function refusalText(items: JsonBodyValue[]) {
  try {
    refuse(req, "navigation", refusalsOf(items));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  return "";
}

async function storedItems(items: JsonBodyValue[]) {
  const collection = req.payload.config.collections.find(
    ({ slug }) => slug === "navigation",
  );

  if (!collection) {
    throw new Error("Navigation is not configured");
  }

  const data = await beforeValidate({
    collection,
    context: req.context,
    data: {
      tenant: "00000000-0000-0000-0000-000000000001",
      site: "00000000-0000-0000-0000-000000000002",
      label: "Main",
      items,
    },
    doc: {},
    global: null,
    operation: "create",
    overrideAccess: true,
    req,
  });

  return data.items;
}

async function openMenu(items: JsonBodyValue[]): Promise<FormState> {
  const { state } = await buildFormState({
    id: MENU,
    collectionSlug: "navigation",
    data: { id: MENU, label: "Main", items },
    docPermissions: { create: true, fields: true, read: true, update: true },
    docPreferences: { fields: {} },
    mockRSCs: true,
    operation: "update",
    req,
    schemaPath: "navigation",
    skipClientConfigAuth: true,
    skipValidation: true,
  });

  return state;
}

async function overTheWire(menu: { items?: unknown }) {
  const body: unknown = await Response.json(menu).json();

  return menuSchema.parse(body).items;
}

async function save(form: FormState) {
  const sent = await overTheWire(getDataFromFormState(form, true));

  try {
    const stored = await overTheWire({ items: await storedItems(sent) });
    const refusals = refusalsOf(stored, sent);

    if (refusals.length > 0) {
      refuse(req, "navigation", refusals);
    }

    return { form, stored };
  } catch (error) {
    if (!(error instanceof ValidationError)) {
      throw error;
    }

    return {
      form: fieldReducer(form, {
        type: "ADD_SERVER_ERRORS",
        errors: error.data.errors,
      }),
      stored: null,
    };
  }
}

function enter(form: FormState, path: string, value: string | null) {
  return fieldReducer(form, { type: "UPDATE", path, value });
}

describe("test 7: a navigation item is one page of its Site or one absolute https address with a host", () => {
  it.each(["https://x.test/a", "HTTPS://x.test", "HTTPS://x.test/a?b=c#d"])(
    "keeps %s",
    (href) => {
      expect(isSafeExternalHref(href)).toBe(true);
    },
  );

  it.each([
    // oxlint-disable-next-line eslint/no-script-url -- AL-2728: isSafeExternalHref must reject this script URL as a navigation address.
    "javascript:alert(1)",
    "data:text/html,x",
    "//x.test",
    "/a",
    "https:/x",
    "",
    " https://x.test",
    "https://x.test/a b",
    "https:\\\\x.test",
    "mailto:a@x.test",
    "ftp://x.test",
    "http://",
    "http://x.test",
    "HTTP://x.test/a",
  ])("refuses %j", (href) => {
    expect(isSafeExternalHref(href)).toBe(false);
  });

  it("refuses both a page and an address, neither, and an empty address; keeps exactly one", () => {
    expect(paths([{ label: "a", page: "p", href: "https://x.test" }])).toEqual([
      "items.0.href",
    ]);
    expect(paths([{ label: "a" }])).toEqual(["items.0.page"]);
    expect(paths([{ label: "a", href: "" }])).toEqual(["items.0.page"]);
    expect(paths([{ label: "a", href: "  " }])).toEqual(["items.0.page"]);
    expect(paths([{ label: "a", page: "p", href: null }])).toEqual([]);
    expect(paths([{ label: "a", href: "https://x.test" }])).toEqual([]);
  });
});

describe("F6: a row holds exactly one of page and href, and an href is a string that passes the safe-address rule", () => {
  it.each([12_345, true, { url: "https://x.test" }, ["https://x.test"]])(
    "refuses a page beside an href of %j",
    (href) => {
      expect(paths([{ label: "a", page: "p", href }])).toEqual([
        "items.0.href",
      ]);
    },
  );

  it.each([12_345, true, { url: "https://x.test" }, ["https://x.test"]])(
    "refuses an href of %j on its own",
    (href) => {
      expect(paths([{ label: "a", href }])).toEqual(["items.0.href"]);
    },
  );
});

describe("a link switched from a web address to a page keeps a blank address field", () => {
  it.each(["", "  ", "\t\n", "\u00A0"])(
    "accepts a page beside a blank address of %j and stores no address",
    async (href) => {
      expect(paths([{ label: "a", page: "p", href }])).toEqual([]);
      await expect(
        storedItems([{ label: "a", page: "p", href }]),
      ).resolves.toEqual([expect.objectContaining({ page: "p", href: null })]);
    },
  );

  it("stores a written address as typed", async () => {
    await expect(
      storedItems([{ label: "a", href: "https://x.test/a" }]),
    ).resolves.toEqual([expect.objectContaining({ href: "https://x.test/a" })]);
  });
});

describe("a refused menu names the link and the field", () => {
  const home = { label: "Home", page: "p" };

  it("names the second link by position, label and field for a bad address", () => {
    const text = refusalText([home, { label: "Give", href: "http://x.test" }]);
    expect(text).toMatch(/Link 2 \("Give"\) > Web address$/);
    expect(text).not.toContain("items.");
    expect(
      refusalsOf([home, { label: "Give", href: "http://x.test" }]),
    ).toEqual([
      expect.objectContaining({
        path: "items.1.href",
        message: "Enter a full web address starting with https://.",
      }),
    ]);
  });

  it("reads as one line for each refused link in Payload's own message", () => {
    const bad = { href: "http://x.test" };

    const toast = renderToStaticMarkup(
      createElement(FieldErrorsToast, {
        errorMessage: refusalText([
          { ...bad, label: "Give" },
          { ...bad, label: "Give, or pray" },
          { ...bad, label: "" },
        ]),
      }),
    );

    expect(toast).toContain("(3):");
    expect(toast.match(/<li>.*?<\/li>/g)).toEqual([
      "<li>Link 1 (&quot;Give&quot;) → Web address</li>",
      "<li>Link 2 → Web address</li>",
      "<li>Link 3 → Web address</li>",
    ]);
  });

  it("names a link with no destination, and one with no label", () => {
    const labelled = refusalText([home, { label: " Give " }]);
    expect(labelled).toMatch(/Link 2 \("Give"\)$/);

    for (const label of [undefined, null, "", "  "]) {
      expect(refusalText([home, { label }])).toMatch(/Link 2$/);
    }
  });

  it("names a link whose page belongs to another Site", () => {
    let text = "";

    try {
      refuse(req, "navigation", [
        { path: "items.1.page", message: "Choose a page." },
        { path: "label", message: "Name this menu." },
      ]);
    } catch (error) {
      text = error instanceof Error ? error.message : String(error);
    }

    expect(text).toMatch(/Link 2 > Page, label$/);
  });
});

describe("AL-2671 B-1: a link that was refused is still there on the next save", () => {
  const home = { id: "home", label: "Home", page: "p" };

  it("stores a new link once its web address is typed", async () => {
    const opened = await openMenu([home, { id: "new", label: "Prayer" }]);
    const refused = await save(opened);
    expect(refused.stored).toBeNull();

    const second = await save(
      enter(refused.form, "items.1.href", "https://x.test/prayer"),
    );

    expect(second.stored).toEqual([
      expect.objectContaining({ label: "Home", page: "p" }),
      expect.objectContaining({
        id: "new",
        label: "Prayer",
        href: "https://x.test/prayer",
      }),
    ]);
  });

  it.each([
    ["emptied", "items.1.href", "", { page: "q", href: null }],
    [
      "kept and its page cleared",
      "items.1.page",
      null,
      { page: null, href: "https://x.test/a" },
    ],
  ])(
    "stores a link that had both a page and a web address once the address is %s",
    async (_case, path, value, kept) => {
      const opened = await openMenu([
        home,
        { id: "both", label: "Give", href: "https://x.test/a" },
      ]);

      const refused = await save(enter(opened, "items.1.page", "q"));
      expect(refused.stored).toBeNull();

      const second = await save(enter(refused.form, path, value));

      expect(second.stored).toEqual([
        expect.objectContaining({ label: "Home" }),
        expect.objectContaining({ id: "both", label: "Give", ...kept }),
      ]);
    },
  );

  it.each([null, "https://x.test", 7, ["https://x.test"]])(
    "refuses a menu that holds %j in place of a link, and stores nothing",
    async (row) => {
      await expect(storedItems([home, row])).rejects.toMatchObject({
        data: {
          errors: [
            {
              path: "items.1.page",
              label: "Link 2",
              message:
                "This link didn’t arrive complete, so nothing was saved. Reload the page and enter it again.",
            },
          ],
        },
      });
    },
  );

  it.each([
    ["page", { page: "q" }, "items.2.page", "r", { page: "r" }],
    [
      "web address",
      { href: "https://x.test/a" },
      "items.2.href",
      "https://x.test/b",
      { href: "https://x.test/b" },
    ],
  ])(
    "stores a link that repeated a %s once it points somewhere else",
    async (_case, target, path, value, kept) => {
      const opened = await openMenu([
        home,
        { id: "first", label: "Give", ...target },
        { id: "again", label: "Again", ...target },
      ]);

      const refused = await save(opened);
      expect(refused.stored).toBeNull();

      const second = await save(enter(refused.form, path, value));

      expect(second.stored).toEqual([
        expect.objectContaining({ label: "Home" }),
        expect.objectContaining({ id: "first", label: "Give", ...target }),
        expect.objectContaining({ id: "again", label: "Again", ...kept }),
      ]);
    },
  );

  it("keeps the other links of a menu that was too long once one is removed", async () => {
    const opened = await openMenu(
      Array.from({ length: 13 }, (_, index) => ({
        id: `link-${index}`,
        label: `Link ${index}`,
        href: `https://x.test/${index}`,
      })),
    );

    const refused = await save(opened);
    expect(refused.stored).toBeNull();

    const second = await save(
      fieldReducer(refused.form, {
        type: "REMOVE_ROW",
        path: "items",
        rowIndex: 4,
      }),
    );

    expect(second.stored).toHaveLength(12);
    expect(second.stored).not.toContainEqual(
      expect.objectContaining({ id: "link-4" }),
    );
  });
});

describe("AL-3339 ISM-03a: a menu is refused on save when visitors would not see all of it", () => {
  const link = (label: string, path = label) => ({
    label,
    href: `https://x.test/${path}`,
  });

  const links = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      link(`Page ${index}`, `${index}`),
    );

  it("keeps 12 links and refuses 13 at the list", () => {
    expect(refusalsOf(links(12), links(12))).toEqual([]);
    expect(refusalsOf(links(13), links(12))).toEqual([
      expect.objectContaining({
        path: "items",
        message: "A menu shows at most 12 links. Remove some.",
      }),
    ]);
  });

  it("counts characters, so 60 emoji pass and 61 do not", () => {
    expect(paths([link("🌍".repeat(60), "a")])).toEqual([]);
    expect(paths([link("🌍".repeat(61), "a")])).toEqual(["items.0.label"]);
  });

  it.each([
    ["a".repeat(61), "Use 60 characters or fewer."],
    [
      "Give\u2028now",
      "This text has a hidden character, such as a line break. Type it again.",
    ],
    [
      "Give\u202Enow",
      "This text has a hidden character, such as a line break. Type it again.",
    ],
    ["   ", "Write the text visitors see."],
  ])("refuses the label %j with its own cause", (label, message) => {
    expect(refusalsOf([link("Home"), link(label, "b")])).toEqual([
      expect.objectContaining({ path: "items.1.label", message }),
    ]);
  });

  it("names the link and its label field", () => {
    expect(refusalText([link("Home"), link("   ", "b")])).toMatch(
      /Link 2 > Label$/,
    );
  });

  it.each([
    ["page", { page: "p" }, { page: { id: "p" } }],
    ["href", { href: "https://x.test/a" }, { href: "HTTPS://X.test:443/a" }],
  ])("refuses a second link to one %s, naming the first", (field, one, two) => {
    const items = [
      link("Home"),
      { label: "Give", ...one },
      { label: "Again", ...two },
    ];

    expect(refusalsOf(items)).toEqual([
      expect.objectContaining({
        path: `items.2.${field}`,
        message: "Link 2 already points here. Remove one.",
      }),
    ]);
    expect(refusalText(items)).toMatch(/Link 3 \("Again"\)$/);
  });

  it("keeps addresses that differ by query", () => {
    expect(paths([link("A", "a?b=1"), link("B", "a?b=2")])).toEqual([]);
  });

  it("keeps a misplaced button and child links visible until they are cleared", async () => {
    const opened = await openMenu([
      { label: "Group", kind: "group", prominent: true },
      {
        label: "Link",
        kind: "link",
        links: [{ label: "Child", href: "https://example.org" }],
      },
      { label: "Empty group", kind: "group", prominent: false },
      { label: "Plain link", kind: "link", links: [] },
    ]);

    expect(opened["items.0.prominent"]?.value).toBe(true);
    expect(opened["items.0.prominent"]?.passesCondition).not.toBe(false);
    expect(opened["items.1.links.0.label"]?.value).toBe("Child");
    expect(opened["items.1.links"]?.passesCondition).not.toBe(false);
    expect(opened["items.2.prominent"]?.passesCondition).toBe(false);
    expect(opened["items.3.links"]?.passesCondition).toBe(false);
  });

  it("shows both limits in the form before they are reached", () => {
    const items = req.payload.config.collections
      .find(({ slug }) => slug === "navigation")
      ?.fields.find((field) => "name" in field && field.name === "items");

    if (items?.type !== "array") {
      throw new Error("Missing items array field");
    }

    const label = items.fields.find(
      (field) => "name" in field && field.name === "label",
    );

    expect(items.maxRows).toBe(12);
    expect(label).toMatchObject({
      admin: { description: "Up to 60 characters." },
    });
  });
});
