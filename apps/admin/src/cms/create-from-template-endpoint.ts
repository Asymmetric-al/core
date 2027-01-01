import { ApiHttpError } from "@asym/api/shared/http-errors";
import { defaultRichTextValue } from "@payloadcms/richtext-lexical";
import {
  APIError,
  ValidationError,
  commitTransaction,
  initTransaction,
  killTransaction,
} from "payload";
import { z } from "zod";

import { isJsonBodyArray, isJsonBodyRecord } from "../../lib/value-guards";
import {
  isWebStudioUnavailable,
  webStudioUnavailableResponse,
} from "./auth/web-studio-refusal";
import { cmsRichTextDocumentSchema } from "./create-from-template-payload-shapes";
import { FolderWriteConflictError } from "./folders/command-outcome";
import { placeCreatedPageInFolder } from "./folders/service";
import { PAGE_FAMILIES, omittedSections } from "./page-family";
import type { PageFamily } from "./page-family";
import { parsePayloadJsonBody } from "./payload-request-json";
import {
  actorCreate,
  actorFind,
  actorFindOne,
  requireEditingActor,
} from "./ports/actor-port";
import {
  availableStarterFamilies,
  findPageStarter,
  startingTemplateByRequest,
} from "./starters";
import {
  TEMPLATE_UNAVAILABLE,
  openCoreSession,
  readFund,
  readMissionary,
} from "./tenancy/core-session";
import { WEB_STUDIO_SAVE_KEY_HEADER } from "./save-key";
import { createWithReceipt } from "./tenancy/save-receipt";
import { CANONICAL_UUID } from "./tenancy/reference-guard";
import { idOf } from "./tenancy/reference-id";
import { normalizeWebAddressSegment as slugifySegment } from "./web-address";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import type {
  CmsRichTextValue,
  PageCreateFields,
} from "./create-from-template-payload-shapes";
import type { Endpoint, PayloadRequest } from "payload";

const bodySchema = z.object({
  layout: z.never().optional(),
  starterKey: z.string().min(1),
  family: z.enum(PAGE_FAMILIES).optional(),
  articleDate: z.string().nullish(),
  source: z
    .object({
      id: z.string().regex(CANONICAL_UUID),
      updatedAt: z.iso.datetime({ offset: true }),
    })
    .optional(),
  parentPage: z.string().regex(CANONICAL_UUID).nullish(),
  folderId: z.string().regex(CANONICAL_UUID).nullish(),
  expectedGeneration: z.guid().optional(),
  site: z.string().regex(CANONICAL_UUID).optional(),
  title: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  missionaryId: z.string().regex(CANONICAL_UUID).optional(),
  fundId: z.string().regex(CANONICAL_UUID).optional(),
});

type ParsedBody = z.infer<typeof bodySchema>;

export const NO_PRESENTATION_MESSAGE =
  "This organization has no website in Web Studio yet, so pages cannot be created.";

const NO_SESSION_MESSAGE =
  "Web Studio needs your signed-in session to check this reference. Sign in again and retry.";

function jsonResponse(body: JsonBodyValue, status = 200) {
  return Response.json(body, { status });
}

function createDefaultRichTextValue(): CmsRichTextValue {
  return cmsRichTextDocumentSchema.parse(structuredClone(defaultRichTextValue));
}

async function chooseSite(
  req: PayloadRequest,
  requested: string | undefined,
): Promise<{ ok: true; site: string } | { ok: false; response: Response }> {
  const presentations = await actorFind(req, {
    collection: "site-presentations",
  });

  if (presentations.length === 0) {
    return {
      ok: false,
      response: jsonResponse({ error: NO_PRESENTATION_MESSAGE }, 409),
    };
  }

  if (!requested) {
    const [firstPresentation] = presentations;

    if (presentations.length === 1 && firstPresentation) {
      return { ok: true, site: firstPresentation.id };
    }

    return {
      ok: false,
      response: jsonResponse({ error: "Choose a website for this page." }, 400),
    };
  }

  if (!presentations.some((presentation) => presentation.id === requested)) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: "website_unavailable",
          error: "This website is unavailable. Choose another website.",
        },
        403,
      ),
    };
  }

  return { ok: true, site: requested };
}

async function existingPage(
  req: PayloadRequest,
  field: "missionaryId" | "fundId",
  value: string,
) {
  return await actorFindOne(req, {
    collection: "pages",
    draft: true,
    where: { [field]: { equals: value } },
  });
}

type Target =
  | {
      ok: true;
      fields: Pick<
        PageCreateFields,
        "title" | "slug" | "summary" | "missionaryId" | "fundId"
      >;
    }
  | { ok: false; response: Response };

async function resolveTarget(
  req: PayloadRequest,
  family: PageFamily,
  parsed: ParsedBody,
): Promise<Target> {
  if (family === "standard" || family === "article") {
    if (!parsed.title || !parsed.slug) {
      return {
        ok: false,
        response: jsonResponse({ error: "Enter a title and an address." }, 400),
      };
    }

    return {
      ok: true,
      fields: {
        title: parsed.title,
        slug: slugifySegment(parsed.slug),
      },
    };
  }

  if (parsed.parentPage) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Keep worker and fund pages at the top level." },
        400,
      ),
    };
  }

  const reference =
    family === "missionary" ? parsed.missionaryId : parsed.fundId;

  if (!reference) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error:
            family === "missionary"
              ? "Choose a missionary for this page."
              : "Choose a fund for this page.",
        },
        400,
      ),
    };
  }

  const session = await openCoreSession(req);

  if (!session) {
    return {
      ok: false,
      response: isWebStudioUnavailable(req)
        ? webStudioUnavailableResponse()
        : jsonResponse({ error: NO_SESSION_MESSAGE }, 403),
    };
  }

  if (!(await availableStarterFamilies(req.payload)).includes(family)) {
    return {
      ok: false,
      response: jsonResponse({ error: TEMPLATE_UNAVAILABLE }, 409),
    };
  }

  const field = family === "missionary" ? "missionaryId" : "fundId";

  if (family === "missionary") {
    const missionary = await readMissionary(session, reference);

    if (!missionary) {
      return {
        ok: false,
        response: jsonResponse(
          { error: "Missionary not found for tenant" },
          404,
        ),
      };
    }

    const duplicate = await existingPage(req, field, reference);

    if (duplicate) {
      return {
        ok: false,
        response: jsonResponse(
          {
            error: "This missionary already has a page on this website.",
            existingId: duplicate.id,
          },
          409,
        ),
      };
    }

    return {
      ok: true,
      fields: {
        title: `${missionary.name} — Give`,
        slug:
          slugifySegment(`${missionary.name}-${reference.slice(0, 8)}`) ||
          slugifySegment(`give-${reference}`),
        missionaryId: reference,
      },
    };
  }

  const fund = await readFund(session, reference);

  if (!fund) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "This fund is closed or not available." },
        404,
      ),
    };
  }

  const duplicate = await existingPage(req, field, reference);

  if (duplicate) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "This fund already has a page on this website.",
          existingId: duplicate.id,
        },
        409,
      ),
    };
  }

  const title = fund.name?.trim() || "Project page";

  return {
    ok: true,
    fields: {
      title,
      slug:
        slugifySegment(`${title}-${reference.slice(0, 8)}`) ||
        slugifySegment(reference),
      summary: fund.description,
      fundId: reference,
    },
  };
}

const validationErrorDataSchema = z.object({
  errors: z
    .array(
      z.object({
        path: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

type ValidationRefusalPayload = {
  error: string;
  fieldErrors?: { slug?: string[]; parentPage?: string[] };
};

function refusalResponse(cause: unknown): Response | null {
  if (cause instanceof ValidationError) {
    const parsedData = validationErrorDataSchema.safeParse(cause.data);
    const errors = parsedData.success ? (parsedData.data.errors ?? []) : [];

    const slug = errors
      .filter((item) => item.path === "slug")
      .map((item) => item.message ?? "");

    const parentPage = errors
      .filter((item) => item.path === "parentPage")
      .map((item) => item.message ?? "");

    const payload: ValidationRefusalPayload = {
      error: errors[0]?.message ?? cause.message,
    };

    if (slug.length > 0 || parentPage.length > 0) {
      payload.fieldErrors = {
        ...(slug.length > 0 ? { slug } : undefined),
        ...(parentPage.length > 0 ? { parentPage } : undefined),
      };
    }

    return jsonResponse(payload, 400);
  }

  return null;
}

async function saveDraft(
  req: PayloadRequest,
  data: JsonBodyObject,
  folderPlacement?: {
    siteId: string;
    folderId: string;
    expectedGeneration?: string;
  },
) {
  if (!folderPlacement) {
    try {
      const doc = await actorCreate(req, {
        collection: "pages",
        data,
        draft: true,
      });

      return jsonResponse({ id: doc.id, collectionSlug: "pages" });
    } catch (error) {
      const response = refusalResponse(error);

      if (response) {
        return response;
      }

      throw error;
    }
  }

  const ownsTx = await initTransaction(req);

  try {
    const doc = await actorCreate(req, {
      collection: "pages",
      data,
      draft: true,
    });

    await placeCreatedPageInFolder(req, {
      ...folderPlacement,
      pageId: doc.id,
      commandKey: req.headers?.get(WEB_STUDIO_SAVE_KEY_HEADER),
    });

    if (ownsTx) {
      await commitTransaction(req);
    }

    return jsonResponse({ id: doc.id, collectionSlug: "pages" });
  } catch (error) {
    if (ownsTx) {
      await killTransaction(req);
    }

    const response = refusalResponse(error);

    if (response) {
      return response;
    }

    if (error instanceof FolderWriteConflictError) {
      return jsonResponse(error.response.body, error.response.status);
    }

    if (error instanceof APIError && error.status === 404) {
      return jsonResponse({ error: error.message }, 404);
    }

    throw error;
  }
}

async function copyDraft(
  req: PayloadRequest,
  parsed: ParsedBody,
  site: string,
  family: PageFamily,
) {
  const slug = slugifySegment(parsed.slug ?? "");

  if (
    !parsed.source ||
    !slug ||
    (family !== "standard" && family !== "article")
  ) {
    return jsonResponse({ error: "Choose a new address for the copy." }, 400);
  }

  const original = await actorFindOne(req, {
    collection: "pages",
    draft: true,
    where: {
      and: [{ id: { equals: parsed.source.id } }, { site: { equals: site } }],
    },
  });

  if (!original) {
    return jsonResponse({ error: "This document is unavailable." }, 404);
  }

  if (
    original.family !== (family === "article" ? "standard" : "article") ||
    original.slug === slug
  ) {
    return jsonResponse(
      { error: "Use a different address and the other kind of document." },
      400,
    );
  }

  if (parsed.source.updatedAt !== original.updatedAt) {
    return jsonResponse(
      {
        error:
          "The original changed. Close this window and review the latest save.",
      },
      409,
    );
  }

  const omitted = new Set(
    omittedSections(original.layout, family).map(({ index }) => index),
  );

  const layout = isJsonBodyArray(original.layout)
    ? original.layout.flatMap((block, index) => {
        if (omitted.has(index) || !isJsonBodyRecord(block)) {
          return [];
        }

        const { id: _id, ...section } = block;

        if (
          section.blockType === "gallery" &&
          isJsonBodyArray(section.images)
        ) {
          const images = section.images.map((row) =>
            isJsonBodyRecord(row) ? { media: row.media } : row,
          );

          return [{ ...section, images }];
        }

        return [section];
      })
    : [];

  const parentPage = idOf(original.parentPage);

  return await saveDraft(req, {
    site,
    ...(parentPage ? { parentPage } : undefined),
    family,
    slug,
    articleDate: parsed.articleDate,
    title: original.title,
    summary: original.summary,
    seoDescription: original.seoDescription,
    layout,
    content: original.content,
    legacyContentFallback: original.legacyContentFallback,
  });
}

async function createFromTemplate(
  req: PayloadRequest,
  parsed: ParsedBody,
): Promise<Response> {
  if (parsed.slug && /[\\/]/.test(parsed.slug)) {
    const message = "Enter only this page’s part of the address.";

    return jsonResponse(
      { error: message, fieldErrors: { slug: [message] } },
      400,
    );
  }

  if (parsed.slug !== undefined && !slugifySegment(parsed.slug)) {
    const message = "Enter an address with at least one letter or number.";

    return jsonResponse(
      { error: message, fieldErrors: { slug: [message] } },
      400,
    );
  }

  const starter = findPageStarter(parsed.starterKey);

  if (!starter) {
    return jsonResponse({ error: "Starter not found" }, 404);
  }

  if (parsed.family !== undefined && parsed.family !== starter.family) {
    return jsonResponse(
      { error: "Choose a template for this kind of document." },
      400,
    );
  }

  const site = await chooseSite(req, parsed.site);

  if (!site.ok) {
    return site.response;
  }

  if (parsed.source) {
    return await copyDraft(req, parsed, site.site, starter.family);
  }

  const target = await resolveTarget(req, starter.family, parsed);

  if (!target.ok) {
    return target.response;
  }

  const data: PageCreateFields = {
    site: site.site,
    ...(parsed.parentPage ? { parentPage: parsed.parentPage } : undefined),
    family: starter.family,
    summary: starter.summary || null,
    articleDate: parsed.articleDate,
    ...target.fields,
    templateKey: starter.key,
    templateVersion: starter.version,
    templateDigest: starter.digest,
    layout: starter.layout(),
    content: createDefaultRichTextValue(),
    legacyContentFallback: true,
  };

  const folderPlacement =
    parsed.folderId &&
    (starter.family === "standard" || starter.family === "article")
      ? {
          siteId: site.site,
          folderId: parsed.folderId,
          expectedGeneration: parsed.expectedGeneration,
        }
      : undefined;

  startingTemplateByRequest.set(req, starter);

  try {
    return await saveDraft(req, data, folderPlacement);
  } finally {
    startingTemplateByRequest.delete(req);
  }
}

export const webStudioCreateFromTemplateEndpoint: Endpoint = {
  method: "post",
  path: "/web-studio/create-from-template",
  handler: async (req): Promise<Response> => {
    requireEditingActor(req);

    let parsed: ParsedBody;

    try {
      parsed = await parsePayloadJsonBody(req, bodySchema);
    } catch (error) {
      if (error instanceof ApiHttpError && error.status === 415) {
        return jsonResponse({ errors: [{ message: error.message }] }, 415);
      }

      return jsonResponse({ error: "Invalid request body" }, 400);
    }

    try {
      return await createWithReceipt(req, parsed, () =>
        createFromTemplate(req, parsed),
      );
    } catch (error) {
      if (error instanceof APIError && error.message === TEMPLATE_UNAVAILABLE) {
        return jsonResponse({ error: TEMPLATE_UNAVAILABLE }, error.status);
      }

      throw error;
    }
  },
};
