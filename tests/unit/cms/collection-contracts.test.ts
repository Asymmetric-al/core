import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { isString } from "../../../apps/admin/lib/value-guards";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import type { Field } from "../../../apps/admin/node_modules/payload/dist/index.js";

async function loadCollections() {
  const [
    sites,
    pages,
    pageOrders,
    navigation,
    media,
    links,
    forms,
    folders,
    placements,
  ] = await Promise.all([
    import("../../../apps/admin/src/cms/collections/site-presentations"),
    import("../../../apps/admin/src/cms/collections/pages"),
    import("../../../apps/admin/src/cms/collections/page-orders"),
    import("../../../apps/admin/src/cms/collections/navigation"),
    import("../../../apps/admin/src/cms/collections/media"),
    import("../../../apps/admin/src/cms/collections/principal-links"),
    import("../../../apps/admin/src/cms/collections/forms"),
    import("../../../apps/admin/src/cms/collections/library-folders"),
    import("../../../apps/admin/src/cms/collections/library-placements"),
  ]);

  return {
    "site-presentations": sites.SitePresentations,
    pages: pages.Pages,
    "page-orders": pageOrders.PageOrders,
    navigation: navigation.Navigation,
    forms: forms.Forms,
    media: media.Media,
    "library-folders": folders.LibraryFolders,
    "library-placements": placements.LibraryPlacements,
    "principal-links": links.PrincipalLinks,
  };
}

let collections: Awaited<ReturnType<typeof loadCollections>>;

beforeAll(async () => {
  collections = await loadCollections();
}, 60_000);

function named(fields: Field[]) {
  const byName = new Map<string, Field>();

  for (const field of fields) {
    if ("name" in field) {
      byName.set(field.name, field);
    }
  }

  return byName;
}

describe("CMS collection contracts", () => {
  it("defines exactly the nine target collections", () => {
    expect(Object.values(collections).map((config) => config.slug)).toEqual([
      "site-presentations",
      "pages",
      "page-orders",
      "navigation",
      "forms",
      "media",
      "library-folders",
      "library-placements",
      "principal-links",
    ]);
  });

  it("labels the hero and call-to-action button fields in plain words", () => {
    const { blocks } = z
      .object({
        blocks: z.array(
          z.object({
            slug: z.string(),
            fields: z.array(
              z.object({
                name: z.string().optional(),
                label: z.unknown().optional(),
              }),
            ),
          }),
        ),
      })
      .parse(named(collections.pages.fields).get("layout"));

    const labels = (slug: string, names: string[]) =>
      names.map(
        (name) =>
          blocks
            .find((block) => block.slug === slug)
            ?.fields.find((field) => field.name === name)?.label,
      );

    expect(labels("hero", ["primaryCtaLabel", "primaryCtaHref"])).toEqual([
      "Button text",
      "Button link",
    ]);
    expect(labels("call-to-action", ["buttonLabel", "buttonHref"])).toEqual([
      "Button text",
      "Button link",
    ]);
  });

  it("gives pages no field without data, which the list would offer as an empty column", () => {
    expect(
      collections.pages.fields.filter(({ type }) => type === "ui"),
    ).toEqual([]);
  });

  it("keeps versions on pages only, with drafts validated, autosave every two seconds and pruning by checkpoint protection", () => {
    expect(collections.pages.versions).toEqual({
      maxPerDoc: 0,
      drafts: {
        autosave: { interval: 2000, showSaveDraftButton: true },
        validate: true,
      },
    });

    for (const slug of [
      "site-presentations",
      "page-orders",
      "navigation",
      "forms",
      "media",
      "library-folders",
      "library-placements",
      "principal-links",
    ] satisfies (keyof typeof collections)[]) {
      expect(collections[slug].versions, slug).toBe(false);
    }
  });

  it("records authorship on the six tenant collections and not on folder collections or principal-links", () => {
    for (const slug of [
      "site-presentations",
      "pages",
      "page-orders",
      "navigation",
      "forms",
      "media",
    ] satisfies (keyof typeof collections)[]) {
      expect(collections[slug].authorship, slug).toBe(true);
    }

    for (const slug of [
      "library-folders",
      "library-placements",
      "principal-links",
    ] satisfies (keyof typeof collections)[]) {
      expect(collections[slug].authorship, slug).toBe(false);
    }
  });

  it("gives every tenant-scoped collection a required, indexed tenant text field and principal-links none", () => {
    for (const slug of [
      "site-presentations",
      "pages",
      "page-orders",
      "navigation",
      "forms",
      "media",
      "library-folders",
      "library-placements",
    ] satisfies (keyof typeof collections)[]) {
      expect(named(collections[slug].fields).get("tenant"), slug).toMatchObject(
        {
          type: "text",
          required: true,
          index: true,
        },
      );
    }

    expect(
      named(collections["principal-links"].fields).get("tenant"),
    ).toBeUndefined();
    expect(
      named(collections["principal-links"].fields).get("role"),
    ).toBeUndefined();
  });

  it("gives pages its Site, family, references and indexed fields", () => {
    const fields = named(collections.pages.fields);
    expect(fields.get("site")).toMatchObject({
      type: "relationship",
      relationTo: "site-presentations",
      required: true,
    });
    expect(fields.get("family")).toMatchObject({
      type: "select",
      defaultValue: "standard",
    });
    const family = fields.get("family");

    if (family?.type !== "select") {
      throw new Error("Missing family select field");
    }

    expect(
      family.options.map((option) => {
        if (isString(option)) {
          throw new Error("Page family options must have explicit values");
        }

        return option.value;
      }),
    ).toEqual(["standard", "article", "missionary", "project"]);
    expect(fields.get("articleDate")).toMatchObject({ type: "text" });

    for (const name of [
      "family",
      "templateKey",
      "templateVersion",
      "templateDigest",
    ]) {
      expect(fields.get(name), name).toMatchObject({
        admin: { readOnly: true },
      });
    }

    expect(fields.get("title")).toMatchObject({ required: true });
    expect(fields.get("slug")).toMatchObject({ required: true, index: true });
    expect(fields.get("slug")?.admin?.position).toBeUndefined();
    const fieldOrder = [...fields.keys()];
    expect(fieldOrder.indexOf("slug")).toBeGreaterThan(
      fieldOrder.indexOf("title"),
    );
    expect(fieldOrder.indexOf("slug")).toBeLessThan(
      fieldOrder.indexOf("summary"),
    );

    for (const name of ["templateKey", "missionaryId", "fundId"]) {
      expect(fields.get(name), name).toMatchObject({
        type: "text",
        index: true,
      });
    }

    expect(fields.get("layout")).toMatchObject({ type: "blocks" });
    expect(fields.get("content")).toMatchObject({ type: "richText" });
    const content = fields.get("content");

    if (content?.type !== "richText") {
      throw new Error("Missing content richText field");
    }

    expect(content.required).toBeUndefined();
    expect(fields.get("legacyContentFallback")).toMatchObject({
      type: "checkbox",
    });
    expect(collections.pages.admin?.useAsTitle).toBe("title");
  });

  it("keeps menu groups one level deep and media to its three editorial fields", () => {
    const items = named(collections.navigation.fields).get("items");

    if (items?.type !== "array") {
      throw new Error("Missing items array field");
    }

    expect(items).toMatchObject({ type: "array", required: true });
    expect(named(collections.navigation.fields).get("purpose")).toMatchObject({
      type: "select",
      required: true,
      defaultValue: "primary",
      options: [
        { value: "primary", label: "Main menu" },
        { value: "footer", label: "Footer menu" },
      ],
    });

    const links = named(items.fields).get("links");

    if (links?.type !== "array") {
      throw new Error("Missing group links array field");
    }

    const linkFields = ["label", "page", "sitePath", "href", "openInNewTab"];

    expect([...named(items.fields).keys()]).toEqual([
      "kind",
      ...linkFields,
      "prominent",
      "links",
    ]);
    expect([...named(links.fields).keys()]).toEqual(linkFields);

    for (const row of [items, links]) {
      expect(named(row.fields).get("page")).toMatchObject({
        type: "relationship",
        relationTo: "pages",
      });
    }

    expect(collections.media.upload).toBeUndefined();
    expect([...named(collections.media.fields).keys()]).toEqual([
      "tenant",
      "alt",
      "credit",
      "folder",
    ]);
    expect(collections.media.admin?.useAsTitle).toBe("alt");
  });

  it("keeps principal-links an auth collection with no local strategy, an optional email and no list", () => {
    const links = collections["principal-links"];
    expect(links.auth).toMatchObject({ disableLocalStrategy: true });
    const email = named(links.fields).get("email");
    expect(email).toMatchObject({ type: "text" });

    if (email?.type !== "text") {
      throw new Error("Missing email text field");
    }

    expect(email.required).toBeUndefined();
    expect(email.unique).toBeUndefined();
    expect(links.admin?.hidden).toBe(true);
    expect(links.admin?.components).toBeUndefined();
  });

  it("offers rich-text relationships to media only and internal links to pages only (note 2)", () => {
    for (const slug of [
      "pages",
      "page-orders",
      "navigation",
      "forms",
      "site-presentations",
      "library-folders",
      "library-placements",
      "principal-links",
    ] satisfies (keyof typeof collections)[]) {
      expect(collections[slug].admin?.enableRichTextRelationship, slug).toBe(
        false,
      );
    }

    expect(collections.media.admin?.enableRichTextRelationship).toBeUndefined();

    for (const slug of [
      "media",
      "page-orders",
      "navigation",
      "forms",
      "site-presentations",
      "library-folders",
      "library-placements",
      "principal-links",
    ] satisfies (keyof typeof collections)[]) {
      expect(collections[slug].admin?.enableRichTextLink, slug).toBe(false);
    }

    expect(collections.pages.admin?.enableRichTextLink).toBeUndefined();
  });

  it("registers native Mission Control list and edit views for pages, forms, navigation and media", () => {
    for (const slug of [
      "pages",
      "navigation",
      "forms",
      "media",
    ] satisfies (keyof typeof collections)[]) {
      const views = collections[slug].admin?.components?.views;

      expect(views?.list, slug).toBeDefined();
      expect(views?.edit, slug).toBeDefined();
    }
  });

  it("refuses direct actor create, update, and delete on page-orders so only the dedicated endpoint writes them", async () => {
    vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
    vi.stubEnv("RESEND_API_KEY", undefined);

    const { default: configured } =
      await import("../../../apps/admin/payload.config");

    const access = collections["page-orders"].access;
    const payload = new BasePayload();
    payload.config = await configured;

    const req = await createPayloadRequest({
      payload,
      user: {
        id: "11111111-1111-4111-8111-111111111111",
        collection: "principal-links",
      },
      req: new Request("https://admin.local/web-studio/api/page-orders"),
    });

    await expect(
      Promise.resolve(access?.create?.({ req, slug: "page-orders" })),
    ).resolves.toBe(false);
    await expect(
      Promise.resolve(access?.update?.({ req, slug: "page-orders" })),
    ).resolves.toBe(false);
    await expect(
      Promise.resolve(access?.delete?.({ req, slug: "page-orders" })),
    ).resolves.toBe(false);
  });
});

afterAll(() => vi.unstubAllEnvs());
