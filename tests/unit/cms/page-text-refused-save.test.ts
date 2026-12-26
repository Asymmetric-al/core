import { beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { fieldReducer } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/forms/Form/fieldReducer.js";
import { buildFormState } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/buildFormState.js";
import { getDataFromFormState } from "../../../apps/admin/node_modules/payload/dist/exports/shared.js";
import {
  BasePayload,
  createPayloadRequest,
  ValidationError,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { guardReferences } from "../../../apps/admin/src/cms/tenancy/tenant-scoped";

import type { FormState } from "../../../apps/admin/node_modules/payload/dist/index.js";

const PAGE = "00000000-0000-4000-8000-00000000f001";
const GONE = "00000000-0000-4000-8000-00000000f002";
const ALSO_GONE = "00000000-0000-4000-8000-00000000f003";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-0000000000c1";

const EDITOR = {
  id: "00000000-0000-4000-8000-0000000000b1",
  collection: "principal-links",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000201",
  staffRole: "development",
  isTenantAdmin: false,
};

const GONE_PAGE =
  "A link in this text leads to a page that was deleted or is not on this Site. Change or remove that link.";

const GONE_MEDIA =
  "This text shows media that was deleted or is not in this organization. Remove it or choose other media.";

const wireSchema = z.record(z.string(), z.json());

let payload: BasePayload;
let req: Awaited<ReturnType<typeof createPayloadRequest>>;

beforeAll(async () => {
  payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  payload.logger = getLogger();

  vi.spyOn(payload, "find").mockResolvedValue({
    docs: [{ id: SITE, tenant: TENANT }],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: 1,
    totalPages: 1,
  });

  req = await createPayloadRequest({
    payload,
    user: EDITOR,
  });
});

type Words = { type: string; text: string };

type PageLink = {
  type: string;
  fields: { linkType: string; doc: { relationTo: string; value: string } };
  children: Words[];
};

type TextMedia = { type: string; relationTo: string; value: string };

type TextPart = Words | PageLink | TextMedia;

type PageText = {
  root: { type: string; children: { type: string; children: TextPart[] }[] };
};

type Section = { id: string; blockType: string; body: PageText };

type PageBody = { content: PageText } | { layout: Section[] };

const words = (value: string): Words => ({ type: "text", text: value });

const text = (children: TextPart[]): PageText => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const linkTo = (page: string): PageLink => ({
  type: "link",
  fields: { linkType: "internal", doc: { relationTo: "pages", value: page } },
  children: [words("our work")],
});

const media = (id: string): TextMedia => ({
  type: "relationship",
  relationTo: "media",
  value: id,
});

async function openPage(page: PageBody) {
  const { state } = await buildFormState({
    id: PAGE,
    collectionSlug: "pages",
    data: { id: PAGE, tenant: TENANT, site: SITE, title: "About us", ...page },
    docPermissions: { create: true, fields: true, read: true, update: true },
    docPreferences: { fields: {} },
    mockRSCs: true,
    operation: "update",
    req,
    schemaPath: "pages",
    skipClientConfigAuth: true,
    skipValidation: true,
  });

  return state;
}

type Saved = {
  form: FormState;
  stored: z.infer<typeof wireSchema> | null;
  refused: { path: string; message: string }[];
  toast: string;
};

async function save(form: FormState): Promise<Saved> {
  const collection = payload.config.collections.find(
    ({ slug }) => slug === "pages",
  );

  if (!collection) {
    throw new Error("Missing pages collection");
  }

  const sent = wireSchema.parse(
    await Response.json(getDataFromFormState(form, true)).json(),
  );

  try {
    await guardReferences()({
      collection,
      context: {},
      data: sent,
      operation: "update",
      originalDoc: { id: PAGE, tenant: TENANT, site: SITE },
      req,
    });

    return { form, stored: sent, refused: [], toast: "" };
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
      refused: error.data.errors.map(({ path, message }) => ({
        path,
        message,
      })),
      toast: error.message,
    };
  }
}

function enter(form: FormState, path: string, value: PageText | string) {
  return fieldReducer(form, { type: "UPDATE", path, value });
}

describe("AL-2671: a page whose text was refused keeps what was typed", () => {
  const broken = text([words("See "), linkTo(GONE)]);
  const corrected = text([words("See our work, and how to help.")]);

  it.each<[string, PageBody, string, string, PageBody]>([
    [
      "the body text",
      { content: broken },
      "content",
      "Body text",
      { content: corrected },
    ],
    [
      "a section",
      {
        layout: [
          { id: "s1", blockType: "rich-text", body: corrected },
          { id: "s2", blockType: "rich-text", body: broken },
        ],
      },
      "layout.1.body",
      "Section 2 > Body",
      {
        layout: [
          { id: "s1", blockType: "rich-text", body: corrected },
          { id: "s2", blockType: "rich-text", body: corrected },
        ],
      },
    ],
  ])(
    "stores the title and %s once its broken link is gone",
    async (_where, page, path, name, kept) => {
      const opened = enter(await openPage(page), "title", "Who we are");
      const refused = await save(opened);

      expect(refused.stored).toBeNull();
      expect(refused.refused).toEqual([{ path, message: GONE_PAGE }]);
      expect(refused.toast).toMatch(new RegExp(`: ${name}$`));

      const second = await save(enter(refused.form, path, corrected));

      expect(second.stored).toMatchObject({ title: "Who we are", ...kept });
      expect(new Set(Object.keys(second.form))).toEqual(
        new Set(Object.keys(opened)),
      );
    },
  );

  it("names a text once, and says everything that is wrong with it", async () => {
    const refused = await save(
      await openPage({
        content: text([linkTo(GONE), linkTo(ALSO_GONE), media(GONE)]),
      }),
    );

    expect(refused.refused).toEqual([
      { path: "content", message: `${GONE_PAGE} ${GONE_MEDIA}` },
    ]);
    expect(refused.toast).toBe("The following field is invalid: Body text");
  });
});
