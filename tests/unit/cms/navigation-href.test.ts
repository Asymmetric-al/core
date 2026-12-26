import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { FieldErrorsToast } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import { beforeValidate } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeValidate/index.js";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { refuse } from "../../../apps/admin/src/cms/tenancy/refusal";

import type { JsonBodyValue } from "../../../apps/admin/lib/value-guards";
import type { DocumentRule } from "../../../apps/admin/src/cms/tenancy/tenant-scoped";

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
  req = await createPayloadRequest({ payload });
});

function refusalsOf(items: JsonBodyValue[]) {
  const merged = { items };

  const refusals = navigationItemsRule({
    req,
    operation: "create",
    data: merged,
    merged,
    originalDoc: undefined,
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
      "items.0",
    ]);
    expect(paths([{ label: "a" }])).toEqual(["items.0"]);
    expect(paths([{ label: "a", href: "" }])).toEqual(["items.0"]);
    expect(paths([{ label: "a", href: "  " }])).toEqual(["items.0"]);
    expect(paths([{ label: "a", page: "p", href: null }])).toEqual([]);
    expect(paths([{ label: "a", href: "https://x.test" }])).toEqual([]);
  });
});

describe("F6: a row holds exactly one of page and href, and an href is a string that passes the safe-address rule", () => {
  it.each([12_345, true, { url: "https://x.test" }, ["https://x.test"]])(
    "refuses a page beside an href of %j",
    (href) => {
      expect(paths([{ label: "a", page: "p", href }])).toEqual(["items.0"]);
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
    expect(refusalsOf(links(12))).toEqual([]);
    expect(refusalsOf(links(13))).toEqual([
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
    ["address", { href: "https://x.test/a" }, { href: "HTTPS://X.test:443/a" }],
  ])("refuses a second link to one %s, naming the first", (_kind, one, two) => {
    const items = [
      link("Home"),
      { label: "Give", ...one },
      { label: "Again", ...two },
    ];

    expect(refusalsOf(items)).toEqual([
      expect.objectContaining({
        path: "items.2",
        message: "Link 2 already points here. Remove one.",
      }),
    ]);
    expect(refusalText(items)).toMatch(/Link 3 \("Again"\)$/);
  });

  it("keeps addresses that differ by query", () => {
    expect(paths([link("A", "a?b=1"), link("B", "a?b=2")])).toEqual([]);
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
