import { describe, expect, it } from "vitest";

import { serializeNavigationForPublish } from "../../../apps/admin/src/cms/publish-serializer";
import { navigationItemsRule } from "../../../apps/admin/src/cms/tenancy/navigation-rules";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const page = "12345678-1234-1234-1234-123456789012";
const pages = new Map([[page, "/about"]]);
const link = { label: "About", page };
const give = { label: "Give", sitePath: "/#support-our-ministry" };
const group = { kind: "group", label: "About us", links: [link] };
const menu = { label: "Menu", purpose: "primary", items: [group, give] };

const links = (count: number, prefix = "") =>
  Array.from({ length: count }, (_, i) => ({
    label: "Help",
    href: `https://example.org/${prefix}/${i}`,
  }));

async function save(data: JsonBodyObject, originalDoc?: JsonBodyObject) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  const req = await createPayloadRequest({ payload });

  return await navigationItemsRule({
    data,
    merged: data,
    originalDoc,
    asActor: false,
    tenant: "example",
    req,
    operation: originalDoc ? "update" : "create",
  });
}

describe("Main and footer menus", () => {
  it("keeps managed identity and permits the main action to repeat one ordinary link", async () => {
    const data = {
      ...menu,
      items: [group, give, { ...link, prominent: true }],
    };

    await expect(save(data)).resolves.toEqual([]);
    expect(serializeNavigationForPublish(data, pages).body).toEqual({
      schemaVersion: 2,
      purpose: "primary",
      label: "Menu",
      items: [
        {
          label: "About us",
          items: [
            {
              label: "About",
              pageId: page,
              href: "/about",
              openInNewTab: false,
            },
          ],
        },
        { label: "Give", href: "/#support-our-ministry", openInNewTab: false },
        {
          label: "About",
          href: "/about",
          pageId: page,
          prominent: true,
          openInNewTab: false,
        },
      ],
    });
  });

  it.each(["/", "/privacy", "/terms", "/cookies", "/#support-our-ministry"])(
    "allows the registered destination %s in either menu",
    async (sitePath) => {
      const data = {
        ...menu,
        purpose: "footer",
        items: [{ label: "Open", sitePath }],
      };

      await expect(save(data)).resolves.toEqual([]);
      expect(serializeNavigationForPublish(data, pages).body.items).toEqual([
        { label: "Open", href: sitePath, openInNewTab: false },
      ]);
    },
  );

  it.each([
    [{ label: "Home", sitePath: "/" }, "/"],
    [give, "/#support-our-ministry"],
    [{ label: "Home", href: "https://hope.example/" }, "https://hope.example/"],
  ] as const)(
    "keeps %s at the home address while screening the current page",
    (item, href) => {
      const missionaryId = "31111111-1111-4111-8111-111111111111";
      const fundId = "41111111-1111-4111-8111-111111111111";

      const result = serializeNavigationForPublish(
        { ...menu, items: [item] },
        new Map([[page, "/"]]),
        new Map([[page, { missionaryId, fundId }]]),
        new Set(["hope.example"]),
      );

      expect(result.referencedWorkerIds).toEqual([missionaryId]);
      expect(result.referencedFundIds).toEqual([fundId]);
      expect(result.body.items).toEqual([
        { label: item.label, href, openInNewTab: false },
      ]);
    },
  );

  it("takes a web address with spaces around it and publishes it without them", async () => {
    const data = {
      ...menu,
      items: [{ label: "Partner", href: " https://partner.example/give " }],
    };

    await expect(save(data)).resolves.toEqual([]);
    expect(serializeNavigationForPublish(data, pages).body.items).toEqual([
      {
        label: "Partner",
        href: "https://partner.example/give",
        openInNewTab: false,
      },
    ]);
  });

  it("keeps a typed link with its page when the page becomes Home, and leaves the links to Home alone", () => {
    const home = { label: "Home", href: "https://hope.example/" };
    const camp = { label: "Camp", href: "https://hope.example/camp?from=menu" };

    const result = serializeNavigationForPublish(
      { ...menu, items: [home, camp] },
      new Map([[page, "/"]]),
      undefined,
      new Set(["hope.example"]),
      undefined,
      new Map([[camp.href, "https://hope.example/?from=menu"]]),
    );

    expect(result.body.items).toEqual([
      { ...home, openInNewTab: false },
      {
        label: "Camp",
        href: "https://hope.example/?from=menu",
        openInNewTab: false,
        pageId: page,
      },
    ]);
  });

  it("ignores the hidden new-tab choice after changing to an internal destination", async () => {
    const data = {
      ...menu,
      items: [
        {
          ...group,
          openInNewTab: true,
          links: [{ ...link, openInNewTab: true }],
        },
        { ...give, openInNewTab: true },
      ],
    };

    await expect(save(data, menu)).resolves.toEqual([]);
    expect(serializeNavigationForPublish(data, pages).body).toEqual(
      serializeNavigationForPublish(menu, pages).body,
    );
  });

  const cases: [string, JsonBodyObject, string][] = [
    ["third purpose", { purpose: "extra" }, "purpose"],
    ["unknown kind", { items: [{ ...link, kind: "extra" }] }, "items.0.kind"],
    [
      "group address",
      { items: [{ ...group, href: "https://example.org" }] },
      "items.0.href",
    ],
    ["group page", { items: [{ ...group, page }] }, "items.0.page"],
    ["empty group", { items: [{ ...group, links: [] }] }, "items.0.links"],
    [
      "nested group",
      { items: [{ ...group, links: [group] }] },
      "items.0.links.0.kind",
    ],
    [
      "group too long",
      { items: [{ ...group, links: links(9) }] },
      "items.0.links",
    ],
    [
      "child-bearing link",
      { items: [{ ...link, links: [give] }] },
      "items.0.links",
    ],
    [
      "two destinations",
      { items: [{ ...link, sitePath: "/" }] },
      "items.0.sitePath",
    ],
    [
      "free relative address",
      { items: [{ ...give, sitePath: "/help" }] },
      "items.0.sitePath",
    ],
    [
      "group button",
      { items: [{ ...group, prominent: true }] },
      "items.0.prominent",
    ],
    [
      "child button",
      { items: [{ ...group, links: [{ ...link, prominent: true }] }] },
      "items.0.links.0.prominent",
    ],
    [
      "footer button",
      { purpose: "footer", items: [{ ...link, prominent: true }] },
      "items.0.prominent",
    ],
    [
      "two buttons",
      {
        items: [
          { ...link, prominent: true },
          { ...give, prominent: true },
        ],
      },
      "items.1.prominent",
    ],
    ["repeated child", { items: [link, group] }, "items.1.links.0.page"],
    [
      "two ordinary links and a button",
      { items: [{ ...link, prominent: true }, link, group] },
      "items.2.links.0.page",
    ],
    ["seven main items", { items: links(7) }, "items"],
    ["five footer items", { purpose: "footer", items: links(5) }, "items"],
    [
      "25 links",
      {
        items: [
          ...["a", "b", "c"].map((prefix) => ({
            ...group,
            links: links(8, prefix),
          })),
          give,
        ],
      },
      "items",
    ],
    [
      "long group label",
      { items: [{ ...group, label: "a".repeat(61) }] },
      "items.0.label",
    ],
    ...[
      "https://user:password@example.org",
      "mailto:hello@example.org",
      "tel:123",
      "/relative",
    ].map((href): [string, JsonBodyObject, string] => [
      href,
      { items: [{ label: "Contact", href }] },
      "items.0.href",
    ]),
  ];

  it.each(cases)(
    "refuses %s on save and publish",
    async (_name, changes, path) => {
      const data = { ...menu, ...changes };
      await expect(save(data)).resolves.toContainEqual(
        expect.objectContaining({ path }),
      );
      expect(() => serializeNavigationForPublish(data, pages)).toThrow(/.+/);
    },
  );

  it("explains how to remove a user name without repeating the address", async () => {
    const data = {
      ...menu,
      items: [{ label: "Contact", href: "https://anna@example.org" }],
    };

    await expect(save(data)).resolves.toEqual([
      expect.objectContaining({
        path: "items.0.href",
        message: "Remove the user name from this address.",
      }),
    ]);
    expect(() => serializeNavigationForPublish(data, pages)).toThrow(
      'Link 1 ("Contact") > Web address: Remove the user name from this address.',
    );
  });

  it.each([link, give, { label: "Address", href: "https://example.org" }])(
    "asks for a new destination after clearing %j",
    async (item) => {
      const old = { ...menu, items: [{ ...item, id: "saved" }] };

      const data = {
        ...menu,
        items: [{ label: "Changed", id: "saved", page: null }],
      };

      await expect(save(data, old)).resolves.toEqual([
        expect.objectContaining({
          path: "items.0.page",
          message: "Choose one page, website destination or web address.",
        }),
      ]);
    },
  );

  it("names the broken child and the group and explains a deleted page", async () => {
    const data = {
      ...menu,
      items: [
        {
          ...group,
          links: [give, { id: "saved", label: "Deleted", page: null }],
        },
      ],
    };

    await expect(save(data, data)).resolves.toContainEqual(
      expect.objectContaining({
        path: "items.0.links.1.page",
        label: 'Link 2 in “About us” ("Deleted")',
        message:
          "This page was deleted. Choose another one or remove this link.",
      }),
    );
    await expect(save(data)).resolves.toContainEqual(
      expect.objectContaining({
        message: "Choose one page, website destination or web address.",
      }),
    );
    expect(() =>
      serializeNavigationForPublish({ ...data, id: "saved-menu" }, pages),
    ).toThrow("This page was deleted. Choose another one or remove this link.");
  });

  it("allows an older menu to shrink but refuses regrowth or a change of site or purpose", async () => {
    const old = { ...menu, site: "original", items: links(9) };
    const shorter = { ...old, items: links(8) };
    await expect(save(shorter, old)).resolves.toEqual([]);
    await expect(save(old, shorter)).resolves.toContainEqual(
      expect.objectContaining({ path: "items" }),
    );
    await expect(
      save({ ...old, site: "other", purpose: "footer" }, old),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "purpose",
          message: "A menu keeps its purpose. Create a new menu instead.",
        }),
        expect.objectContaining({ path: "site" }),
      ]),
    );
  });
});
