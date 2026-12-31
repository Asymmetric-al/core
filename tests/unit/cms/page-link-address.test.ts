import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { beforeChange } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeChange/index.js";
import { beforeValidate } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeValidate/index.js";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { serializePageForPublish } from "../../../apps/admin/src/cms/publish-serializer";
import { prose } from "../../fixtures/existing-page-text";

const PAGE = "00000000-0000-4000-8000-00000000f001";

const wireSchema = z.record(z.string(), z.json());

let payload: BasePayload;
let req: Awaited<ReturnType<typeof createPayloadRequest>>;

beforeAll(async () => {
  payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  payload.logger = getLogger();
  req = await createPayloadRequest({ payload });
}, 30_000);

type Page = z.infer<typeof wireSchema>;

const linkTo = (url: string) =>
  prose({
    type: "paragraph",
    version: 1,
    children: [
      {
        type: "link",
        id: "6b34e18f2cb9234508229cba",
        version: 3,
        fields: { linkType: "custom", newTab: false, url },
        children: [{ type: "text", version: 1, text: "Read more" }],
      },
    ],
  });

const pageWith = (url: string) =>
  wireSchema.parse({
    title: "About us",
    slug: "about-us",
    content: linkTo(url),
    layout: [{ id: "s1", blockType: "rich-text", body: linkTo(url) }],
  });

async function save(page: Page) {
  const collection = payload.config.collections.find(
    ({ slug }) => slug === "pages",
  );

  if (!collection) {
    throw new Error("Missing pages collection");
  }

  const write = {
    id: PAGE,
    collection,
    context: {},
    doc: {},
    global: null,
    operation: "update",
    overrideAccess: true,
    req,
  } as const;

  const stored = await beforeChange({
    ...write,
    data: await beforeValidate({ ...write, data: page }),
    docWithLocales: {},
    skipValidation: true,
  });

  return wireSchema.parse(await Response.json(stored).json());
}

const addressesIn = (value: unknown) =>
  [...JSON.stringify(value).matchAll(/"url":"([^"]*)"/g)].map(
    ([, address]) => address,
  );

const publish = (page: Page) =>
  serializePageForPublish(
    { ...page, legacyContentFallback: true },
    { mediaAltById: new Map(), sitePagePaths: new Map() },
  ).body;

describe("the address of a link in a page's text", () => {
  it.each([
    "/about",
    "/about?next=/give",
    "/about?next=%2Fgive",
    "/news#year.2026",
    "/news?from=nov.20",
    "/history?author=Ana+Brown",
    "https://example.org/story?next=/give",
    "mailto:team@example.org",
    "#ways-to-give",
  ])("stays %s through two saves and on the website", async (url) => {
    const first = await save(pageWith(url));
    expect(addressesIn(first)).toEqual([url, url]);

    const second = await save(first);
    expect(addressesIn(second)).toEqual([url, url]);
    expect(addressesIn(publish(second))).toContain(url);
  });

  it("still gives no visitor a link that would leave the site unseen", async () => {
    const page = await save(pageWith("//elsewhere.example?next=/give"));

    expect(addressesIn(page)).toEqual([
      "%2F%2Felsewhere.example%3Fnext%3D%2Fgive",
      "%2F%2Felsewhere.example%3Fnext%3D%2Fgive",
    ]);
    expect(addressesIn(publish(page))).toEqual([]);
    expect(JSON.stringify(publish(page))).toContain("Read more");
  });
});
