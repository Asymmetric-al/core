import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { describe, expect, it, test, vi } from "vitest";

import type { JsonBodyValue } from "../../../apps/admin/lib/value-guards";
import type { Field } from "../../../apps/admin/node_modules/payload/dist/index.js";
import {
  collectReferences,
  checkReferences,
} from "../../../apps/admin/src/cms/tenancy/reference-guard";
import type { Reference } from "../../../apps/admin/src/cms/tenancy/reference-guard";

const MEDIA = "00000000-0000-4000-8000-00000000e001";
const PAGE = "00000000-0000-4000-8000-00000000e002";

const state = (children: JsonBodyValue[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const fields: Field[] = [
  { name: "site", type: "relationship", relationTo: "site-presentations" },
  { name: "createdBy", type: "relationship", relationTo: ["principal-links"] },
  {
    name: "layout",
    type: "blocks",
    blocks: [
      {
        slug: "rich-text",
        fields: [{ name: "body", type: "richText" }],
      },
      {
        slug: "gallery-note",
        fields: [
          { name: "caption", type: "text" },
          {
            name: "notes",
            type: "array",
            fields: [{ name: "text", type: "richText" }],
          },
        ],
      },
    ],
  },
  { name: "content", type: "richText" },
];

describe("note 2: the reference walker finds every Lexical tree in the saved data and allows two (node, collection) pairs only", () => {
  it("covers a block added later with a rich-text field, with no code change", () => {
    const { references, refusals } = collectReferences(fields, {
      layout: [
        {
          blockType: "gallery-note",
          notes: [
            {
              text: state([
                { type: "relationship", relationTo: "navigation", value: PAGE },
              ]),
            },
            {
              text: state([
                { type: "relationship", relationTo: "media", value: MEDIA },
              ]),
            },
          ],
        },
      ],
    });

    expect(refusals.map((item) => item.path)).toEqual([
      "layout.0.notes.0.text.root.children.0.children.0",
    ]);
    expect(references).toEqual([
      {
        path: "layout.0.notes.1.text.root.children.0.children.0",
        relationTo: "media",
        id: MEDIA,
      },
    ]);
  });

  it.each([
    ["an upload node", { type: "upload", relationTo: "media", value: MEDIA }],
    [
      "a relationship to principal-links",
      { type: "relationship", relationTo: "principal-links", value: PAGE },
    ],
    [
      "a relationship to site-presentations",
      { type: "relationship", relationTo: "site-presentations", value: PAGE },
    ],
    [
      "an internal link to media",
      {
        type: "link",
        fields: {
          linkType: "internal",
          doc: { relationTo: "media", value: MEDIA },
        },
      },
    ],
    [
      "an internal link with no document",
      { type: "link", fields: { linkType: "internal" } },
    ],
    [
      "a custom link that still carries a document",
      {
        type: "link",
        fields: {
          linkType: "custom",
          url: "https://x.test",
          doc: { relationTo: "navigation", value: PAGE },
        },
      },
    ],
    ["a block node", { type: "block", fields: { media: MEDIA } }],
    [
      "an unknown node that names a collection",
      { type: "mystery", relationTo: "pages", value: PAGE },
    ],
  ])("refuses %s, by default", (_label, node) => {
    const { references, refusals } = collectReferences(fields, {
      content: state([node]),
    });

    expect(references).toEqual([]);
    expect(refusals).toHaveLength(1);
  });

  it("collects the two allowed pairs, a relationship to media and an internal link to a page", () => {
    const { references, refusals } = collectReferences(fields, {
      content: state([
        { type: "relationship", relationTo: "media", value: MEDIA },
        {
          type: "link",
          fields: {
            linkType: "internal",
            doc: { relationTo: "pages", value: { id: PAGE } },
          },
          children: [{ type: "text", text: "x" }],
        },
        { type: "link", fields: { linkType: "custom", url: "https://x.test" } },
      ]),
    });

    expect(refusals).toEqual([]);
    expect(references.map((item) => [item.relationTo, item.id])).toEqual([
      ["media", MEDIA],
      ["pages", PAGE],
    ]);
  });

  it("checks declared relationship fields, skips Payload's stamped authorship, and refuses an unknown block type", () => {
    const { references, refusals } = collectReferences(fields, {
      site: PAGE,
      createdBy: { relationTo: "principal-links", value: PAGE },
      layout: [{ blockType: "pasted-unknown", media: MEDIA }],
    });

    expect(references).toEqual([
      { path: "site", relationTo: "site-presentations", id: PAGE },
    ]);
    expect(refusals.map((item) => item.path)).toEqual(["layout.0"]);
    expect(refusals[0]?.message).toMatch(/pasted-unknown.*replace/i);
  });
});

const OTHER_MEDIA = "00000000-0000-4000-8000-00000000e003";

const relationship = (value: string) => ({
  type: "relationship",
  relationTo: "media",
  value,
});

const internalLink = (value: string) => ({
  type: "link",
  fields: { linkType: "internal", doc: { relationTo: "pages", value } },
  children: [{ type: "text", text: "x" }],
});

const blockNode = { type: "block", fields: { blockType: "x" } };
const spoof = { root: { children: [] } };

describe("F1: a rich-text field is read as rich text because its configuration says so, and nothing a client adds stops the walk", () => {
  it.each([
    [
      "a top-level root beside content",
      (node: JsonBodyValue) => ({ ...spoof, content: state([node]) }),
      "content.root.children.0.children.0",
    ],
    [
      "a root beside a block's body",
      (node: JsonBodyValue) => ({
        layout: [{ blockType: "rich-text", ...spoof, body: state([node]) }],
      }),
      "layout.0.body.root.children.0.children.0",
    ],
  ])("%s: the content is still walked", (_label, build, path) => {
    const media = collectReferences(fields, build(relationship(OTHER_MEDIA)));
    expect(media.references).toEqual([
      { path, relationTo: "media", id: OTHER_MEDIA },
    ]);
    const link = collectReferences(fields, build(internalLink(PAGE)));
    expect(link.references).toEqual([{ path, relationTo: "pages", id: PAGE }]);
    const block = collectReferences(fields, build(blockNode));
    expect(block.references).toEqual([]);
    expect(block.refusals.map((item) => item.path)).toEqual([path]);
  });

  it.each([
    ["a string", "text"],
    ["an object with no root", { children: [] }],
    ["a root whose children are not a list", { root: { children: "x" } }],
    ["a list", [state([])]],
  ])(
    "refuses a rich-text value that is %s, not a Lexical state",
    (_l, value) => {
      const top = collectReferences(fields, { content: value });
      expect(top.refusals.map((item) => item.path)).toEqual(["content"]);

      const nested = collectReferences(fields, {
        layout: [{ blockType: "rich-text", body: value }],
      });

      expect(nested.refusals.map((item) => item.path)).toEqual([
        "layout.0.body",
      ]);
    },
  );

  it("lets an empty rich-text value through", () => {
    for (const value of [null, undefined]) {
      const { references, refusals } = collectReferences(fields, {
        content: value,
      });

      expect(references).toEqual([]);
      expect(refusals).toEqual([]);
    }
  });

  it("visits a Lexical state nested in a node's fields", () => {
    const { references } = collectReferences(fields, {
      content: state([
        {
          type: "link",
          fields: {
            linkType: "custom",
            url: "https://x.test",
            note: state([relationship(OTHER_MEDIA)]),
          },
        },
      ]),
    });

    expect(references).toEqual([
      {
        path: "content.root.children.0.children.0.fields.note.root.children.0.children.0",
        relationTo: "media",
        id: OTHER_MEDIA,
      },
    ]);
  });

  it("still walks an unknown key, and reports each node once", () => {
    const { references } = collectReferences(fields, {
      content: state([relationship(MEDIA)]),
      pasted: state([relationship(OTHER_MEDIA)]),
    });

    expect(references).toEqual([
      {
        path: "content.root.children.0.children.0",
        relationTo: "media",
        id: MEDIA,
      },
      {
        path: "pasted.root.children.0.children.0",
        relationTo: "media",
        id: OTHER_MEDIA,
      },
    ]);
  });
});

type GuardDoc = {
  id: string;
  tenant: string;
  alt?: string;
  site?: string | { id: string };
};

const principal = {
  id: "u",
  collection: "principal-links",
  tenantId: "00000000-0000-4000-8000-0000000000a1",
  assignmentId: "a",
  staffRole: "development",
};

async function readingAs(
  docs: GuardDoc[],
  user: { id: string; collection: string } | null = principal,
) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  vi.spyOn(payload, "find").mockResolvedValue({
    docs,
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: docs.length,
    totalPages: 1,
  });

  return await createPayloadRequest({ payload, user });
}

describe("F2: the guard reads as the actor with overrideAccess false, and as the service only through the service port", () => {
  const references: Reference[] = [
    { path: "content", relationTo: "media", id: MEDIA },
  ];

  const tenant = "00000000-0000-4000-8000-0000000000a1";

  it("reads as the actor with overrideAccess: false and the actor as user", async () => {
    const user = principal;
    const req = await readingAs([{ id: MEDIA, tenant }], user);
    const calls = vi.mocked(req.payload.find).mock.calls;

    const refusals = await checkReferences(req, references, {
      tenant,
      site: null,
      asActor: true,
    });

    expect(refusals).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toMatchObject({ overrideAccess: false, user });
  });

  it("refuses to read as the service for a request the service port did not make", async () => {
    const req = await readingAs([{ id: MEDIA, tenant }], null);

    await expect(
      checkReferences(req, references, { tenant, site: null, asActor: false }),
    ).rejects.toThrow(
      "The reference guard reads as the service only for a request the service port made.",
    );
    expect(req.payload.find).not.toHaveBeenCalled();
  });
});

describe("the guard refuses a reference to another organization or another Site", () => {
  const tenant = "00000000-0000-4000-8000-0000000000a1";
  const otherTenant = "00000000-0000-4000-8000-0000000000b2";
  const site = "00000000-0000-4000-8000-0000000000c1";
  const otherSite = "00000000-0000-4000-8000-0000000000d2";

  it.each([
    ["this organization's", tenant, []],
    [
      "another organization's",
      otherTenant,
      [{ path: "content", message: "Choose media of this organization." }],
    ],
  ])("answers media of %s", async (_label, owner, refused) => {
    const refusals = await checkReferences(
      await readingAs([{ id: MEDIA, tenant: owner }]),
      [{ path: "content", relationTo: "media", id: MEDIA }],
      { tenant, site, asActor: true },
    );

    expect(refusals).toEqual(refused);
  });

  it.each([
    ["this Site, given as an id", tenant, site, []],
    ["this Site, given as a populated record", tenant, { id: site }, []],
    ["another Site", tenant, { id: otherSite }, ["content"]],
    ["another organization", otherTenant, { id: site }, ["content"]],
  ])("answers a page of %s", async (_label, owner, pageSite, refusedPaths) => {
    const refusals = await checkReferences(
      await readingAs([{ id: PAGE, tenant: owner, site: pageSite }]),
      [{ path: "content", relationTo: "pages", id: PAGE }],
      { tenant, site, asActor: true },
    );

    expect(refusals).toEqual(
      refusedPaths.map((path) => ({
        path,
        message: "Choose a page of this organization's website.",
      })),
    );
  });

  it.each([
    [
      "pages" as const,
      PAGE,
      "A linked page was deleted or is not on this website. Change the link.",
    ],
    [
      "media" as const,
      MEDIA,
      "Media was deleted or is not in this organization. Remove it.",
    ],
  ])(
    "says what is wrong with a text that names missing %s",
    async (relationTo, id, message) => {
      const path = "layout.0.body.root.children.0.children.1";

      await expect(
        checkReferences(await readingAs([]), [{ path, relationTo, id }], {
          tenant,
          site,
          asActor: true,
        }),
      ).resolves.toEqual([{ path, message }]);
    },
  );
});

test("keeps existing pictures while refusing an additional use by name with a next step, even inside text", async () => {
  const tenant = "00000000-0000-4000-8000-0000000000a1";
  const site = "00000000-0000-4000-8000-0000000000c1";

  const previous: Reference = {
    path: "layout.0.media",
    relationTo: "media",
    id: MEDIA,
  };

  const inserted: Reference = { ...previous, path: "content.root.children.0" };
  const req = await readingAs([{ id: MEDIA, tenant, alt: "Garden, spring" }]);
  const scope = { tenant, site, asActor: true, previousPictures: [previous] };

  const check = vi
    .fn()
    .mockResolvedValue([
      { assetId: MEDIA, state: "blocked", reason: "consent" },
    ]);

  await expect(checkReferences(req, [previous], scope, check)).resolves.toEqual(
    [],
  );
  expect(check).not.toHaveBeenCalled();
  await expect(
    checkReferences(req, [previous, inserted], scope, check),
  ).resolves.toEqual([
    {
      path: inserted.path,
      label:
        "“Garden spring” can’t be used here. We can’t check consent yet. Choose another picture.",
      message:
        "“Garden, spring” can’t be used here. We can’t check consent yet. Choose another picture.",
    },
  ]);
  check.mockRejectedValueOnce(new Error("unavailable"));
  await expect(
    checkReferences(req, [previous, inserted], scope, check),
  ).resolves.toMatchObject([
    {
      path: inserted.path,
      message: "We couldn’t check “Garden, spring”. Try again.",
    },
  ]);
});
