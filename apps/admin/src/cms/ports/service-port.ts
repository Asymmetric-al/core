import { PRINCIPAL_LINKS_SLUG } from "../access/tenant-context";
import { normalizeSitePagePath } from "../publish-serializer";
import type { SitePageSubject } from "../publish-serializer";
import { idOf } from "../tenancy/reference-id";

import type {
  BasePayload,
  CollectionSlug,
  PayloadRequest,
  RequestContext,
  Where,
} from "payload";

const SERVICE_PORT = Symbol("asym.cms.service-port");

export const SERVICE_PORT_ID_COLLECTIONS: readonly string[] = Object.freeze([
  "site-presentations",
  "media",
  PRINCIPAL_LINKS_SLUG,
]);

type PayloadStore = Pick<
  BasePayload,
  "create" | "delete" | "find" | "findByID" | "update"
>;

type Doc = Record<string, unknown> & { id: string };

export type PrincipalLinkRow = {
  id: string;
  email?: string | null;
  createdAt: string;
  updatedAt: string;
};

function serviceContext(): RequestContext {
  return {
    [SERVICE_PORT]: true,
    _asymServicePort: true,
  } as unknown as RequestContext;
}

export function isServicePortRequest(
  req: Pick<PayloadRequest, "context"> | null | undefined,
): boolean {
  const context = req?.context as Record<PropertyKey, unknown> | undefined;

  return context?.[SERVICE_PORT] === true;
}

function errorText(error: unknown): string {
  if (!error || typeof error !== "object") {
    return String(error ?? "");
  }

  const parts: string[] = [];
  let current: unknown = error;

  for (let depth = 0; current && depth < 5; depth += 1) {
    const value = current as {
      code?: unknown;
      message?: unknown;
      data?: unknown;
      cause?: unknown;
    };

    if (typeof value.code === "string") {
      parts.push(`code:${value.code}`);
    }

    if (typeof value.message === "string") {
      parts.push(value.message);
    }

    if (value.data) {
      parts.push(JSON.stringify(value.data));
    }

    current = value.cause;
  }

  return parts.join(" ");
}

export function isUniqueViolation(error: unknown): boolean {
  const text = errorText(error);

  return text.includes("code:23505") || /must be unique/i.test(text);
}

async function findOne(
  payload: PayloadStore,
  collection: CollectionSlug,
  where: Where,
): Promise<Doc | null> {
  const { docs } = await payload.find({
    collection,
    context: serviceContext(),
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where,
  });

  return (docs[0] as Doc | undefined) ?? null;
}

export async function ensurePrincipalLink(
  payload: PayloadStore,
  login: { userId: string; email: string | null },
): Promise<PrincipalLinkRow> {
  const where: Where = { id: { equals: login.userId } };
  const email = login.email ?? null;

  let row = (await findOne(
    payload,
    PRINCIPAL_LINKS_SLUG,
    where,
  )) as PrincipalLinkRow | null;

  if (!row) {
    try {
      row = (await payload.create({
        collection: PRINCIPAL_LINKS_SLUG,
        context: serviceContext(),
        data: { id: login.userId, email },
        depth: 0,
        overrideAccess: true,
      })) as unknown as PrincipalLinkRow;
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      row = (await findOne(
        payload,
        PRINCIPAL_LINKS_SLUG,
        where,
      )) as PrincipalLinkRow | null;

      if (!row) {
        throw error;
      }
    }
  }

  if ((row.email ?? null) !== email) {
    row = (await payload.update({
      id: row.id,
      collection: PRINCIPAL_LINKS_SLUG,
      context: serviceContext(),
      data: { email },
      depth: 0,
      overrideAccess: true,
    })) as unknown as PrincipalLinkRow;
  }

  return row;
}

async function createOwnedRow(
  payload: PayloadStore,
  collection: CollectionSlug,
  input: Record<string, unknown> & { id: string; tenant: string },
): Promise<Doc> {
  const data = {
    ...input,
    id: input.id.toLowerCase(),
    tenant: input.tenant.toLowerCase(),
  };

  const where: Where = { id: { equals: data.id } };

  const owned = (row: Doc | null): Doc | null => {
    if (row && String(row.tenant).toLowerCase() !== data.tenant) {
      throw new Error(
        `The ${collection} row ${data.id} belongs to another organization.`,
      );
    }

    return row;
  };

  const existing = owned(await findOne(payload, collection, where));

  if (existing) {
    return existing;
  }

  try {
    return (await payload.create({
      collection,
      context: serviceContext(),
      data,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Doc;
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }

    const row = owned(await findOne(payload, collection, where));

    if (!row) {
      throw error;
    }

    return row;
  }
}

export async function createSitePresentation(
  payload: PayloadStore,
  site: { siteId: string; tenantId: string },
): Promise<Doc> {
  return await createOwnedRow(payload, "site-presentations", {
    id: site.siteId,
    tenant: site.tenantId,
  });
}

export type MediaRecordInput = {
  id: string;
  tenantId: string;
  alt: string;
  credit?: string | null;
  folder?: string | null;
};

export async function registerMediaRecord(
  payload: PayloadStore,
  media: MediaRecordInput,
): Promise<Doc> {
  return await createOwnedRow(payload, "media", {
    id: media.id,
    tenant: media.tenantId,
    alt: media.alt,
    credit: media.credit ?? null,
    folder: media.folder ?? null,
  });
}

function isNotFound(error: unknown): boolean {
  const value = error as { status?: unknown; name?: unknown } | null;

  return value?.status === 404 || value?.name === "NotFound";
}

export async function deleteMediaRecord(
  payload: PayloadStore,
  id: string,
  tenantId: string,
): Promise<void> {
  const key = id.toLowerCase();
  const tenant = tenantId.toLowerCase();
  const row = await findOne(payload, "media", { id: { equals: key } });

  if (!row) {
    return;
  }

  if (String(row.tenant).toLowerCase() !== tenant) {
    throw new Error(`The media row ${key} belongs to another organization.`);
  }

  try {
    await payload.delete({
      id: key,
      collection: "media",
      context: serviceContext(),
      overrideAccess: true,
    });
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
}

export type ServiceWrite = {
  collection: CollectionSlug;
  data: Record<string, unknown>;
  draft?: boolean;
};

export async function serviceCreate(
  payload: PayloadStore,
  { collection, data, draft }: ServiceWrite,
): Promise<Doc> {
  return (await payload.create({
    collection,
    context: serviceContext(),
    data,
    depth: 0,
    draft,
    overrideAccess: true,
  })) as unknown as Doc;
}

export async function serviceUpdate(
  payload: PayloadStore,
  { collection, data, draft, id }: ServiceWrite & { id: string },
): Promise<Doc> {
  return (await payload.update({
    id,
    collection,
    context: serviceContext(),
    data,
    depth: 0,
    draft,
    overrideAccess: true,
  })) as unknown as Doc;
}

export async function serviceFind(
  payload: PayloadStore,
  {
    collection,
    where,
    depth = 0,
    draft,
    req,
  }: {
    collection: CollectionSlug;
    where?: Where;
    depth?: number;
    draft?: boolean;
    req?: PayloadRequest;
  },
): Promise<Doc[]> {
  if (req !== undefined && !isServicePortRequest(req)) {
    throw new Error(
      "The service port joins only a request it made; a person's request never becomes a service read.",
    );
  }

  const { docs } = await payload.find({
    collection,
    context: serviceContext(),
    depth,
    draft,
    limit: 0,
    overrideAccess: true,
    pagination: false,
    req,
    where,
  });

  return docs as unknown as Doc[];
}

export async function serviceDelete(
  payload: PayloadStore,
  { collection, id }: { collection: CollectionSlug; id: string },
): Promise<void> {
  await payload.delete({
    id,
    collection,
    context: serviceContext(),
    overrideAccess: true,
  });
}

type PublishPayloadStore = PayloadStore &
  Pick<BasePayload, "findVersionByID" | "findVersions">;

export type ReadPublishDocumentsInput = {
  tenantId: string;
  siteId: string;
  page?: { docId: string; versionId: string } | null;
  navigation?: { docId: string; updatedAt: string } | null;
  verifySourceLock?: boolean;
};

type PgQueryPool = {
  query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
};

function readPayloadPgPool(payload: unknown): PgQueryPool | null {
  const db = (payload as { db?: { pool?: unknown } } | null)?.db;
  const pool = db?.pool as { query?: unknown } | undefined;

  return pool && typeof pool.query === "function"
    ? (pool as PgQueryPool)
    : null;
}

export type PublishPageVersion = {
  id: string;
  parent: string;
  version: Record<string, unknown>;
};

export type ReadPublishDocumentsResult =
  | {
      ok: true;
      pageVersion: PublishPageVersion | null;
      navigationDoc: Doc | null;
      sitePagePaths: Map<string, string>;
      sitePageSubjects: Map<string, SitePageSubject>;
      mediaAltById: Map<string, string>;
    }
  | {
      ok: false;
      reason:
        | "page_not_found"
        | "page_version_moved"
        | "navigation_not_found"
        | "navigation_moved";
    };

export async function readPublishDocuments(
  payload: PublishPayloadStore,
  input: ReadPublishDocumentsInput,
): Promise<ReadPublishDocumentsResult> {
  const tenant = input.tenantId.toLowerCase();
  const site = input.siteId.toLowerCase();

  const pool = input.verifySourceLock ? readPayloadPgPool(payload) : null;

  let pageVersion: PublishPageVersion | null = null;

  if (input.page) {
    const pageDocId = input.page.docId.toLowerCase();
    const pageVersionId = input.page.versionId.toLowerCase();

    if (pool) {
      const locked = await pool.query(
        "select id from cms.pages where id = $1 and lower(tenant) = $2 and site_id = $3 for share",
        [pageDocId, tenant, site],
      );

      if (locked.rows.length === 0) {
        return { ok: false, reason: "page_not_found" };
      }
    }

    let found: {
      id?: unknown;
      parent?: unknown;
      version?: unknown;
    } | null = null;

    try {
      found = (await payload.findVersionByID({
        collection: "pages",
        context: serviceContext(),
        depth: 0,
        id: pageVersionId,
        overrideAccess: true,
      })) as unknown as {
        id?: unknown;
        parent?: unknown;
        version?: unknown;
      } | null;
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }

    const parentId = idOf(found?.parent)?.toLowerCase() ?? null;

    const versionObj =
      found?.version && typeof found.version === "object"
        ? (found.version as Record<string, unknown>)
        : null;

    if (
      !found ||
      !versionObj ||
      parentId !== pageDocId ||
      String(versionObj.tenant ?? "").toLowerCase() !== tenant ||
      idOf(versionObj.site)?.toLowerCase() !== site
    ) {
      return { ok: false, reason: "page_not_found" };
    }

    const latest = await payload.findVersions({
      collection: "pages",
      context: serviceContext(),
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      sort: "-updatedAt",
      where: {
        and: [{ parent: { equals: pageDocId } }, { latest: { equals: true } }],
      },
    });

    const latestId =
      typeof latest.docs[0]?.id === "string"
        ? latest.docs[0].id.toLowerCase()
        : null;

    if (
      latestId !== pageVersionId ||
      (found as { latest?: unknown }).latest !== true
    ) {
      return { ok: false, reason: "page_version_moved" };
    }

    pageVersion = {
      id: pageVersionId,
      parent: pageDocId,
      version: versionObj,
    };
  }

  let navigationDoc: Doc | null = null;

  if (input.navigation) {
    const navDocId = input.navigation.docId.toLowerCase();

    if (pool) {
      const locked = await pool.query(
        "select id from cms.navigation where id = $1 and lower(tenant) = $2 and site_id = $3 for share",
        [navDocId, tenant, site],
      );

      if (locked.rows.length === 0) {
        return { ok: false, reason: "navigation_not_found" };
      }
    }

    const row = await findOne(payload, "navigation", {
      id: { equals: navDocId },
    });

    if (
      !row ||
      String(row.tenant ?? "").toLowerCase() !== tenant ||
      idOf(row.site)?.toLowerCase() !== site
    ) {
      return { ok: false, reason: "navigation_not_found" };
    }

    const actualInstant = Date.parse(String(row.updatedAt ?? ""));
    const expectedInstant = Date.parse(input.navigation.updatedAt);

    if (
      Number.isNaN(actualInstant) ||
      Number.isNaN(expectedInstant) ||
      actualInstant !== expectedInstant
    ) {
      return { ok: false, reason: "navigation_moved" };
    }

    navigationDoc = row;
  }

  const tenantMedia = await serviceFind(payload, {
    collection: "media",
    where: { tenant: { equals: tenant } },
  });

  const sitePagePaths = new Map<string, string>();
  const sitePageSubjects = new Map<string, SitePageSubject>();

  const recordSubject = (pageId: string, source: Record<string, unknown>) => {
    const family = source.family;

    const missionaryId =
      family === "missionary"
        ? (idOf(source.missionaryId)?.toLowerCase() ?? null)
        : null;

    const fundId =
      family === "project"
        ? (idOf(source.fundId)?.toLowerCase() ?? null)
        : null;

    if (missionaryId || fundId) {
      sitePageSubjects.set(pageId, { missionaryId, fundId });
    } else {
      sitePageSubjects.delete(pageId);
    }
  };

  if (pageVersion) {
    try {
      sitePagePaths.set(
        pageVersion.parent,
        normalizeSitePagePath(pageVersion.version.slug),
      );
      recordSubject(pageVersion.parent, pageVersion.version);
    } catch {
      sitePagePaths.delete(pageVersion.parent);
      sitePageSubjects.delete(pageVersion.parent);
    }
  }

  const mediaAltById = new Map<string, string>();

  for (const item of tenantMedia) {
    if (typeof item.alt === "string") {
      mediaAltById.set(String(item.id).toLowerCase(), item.alt);
    }
  }

  return {
    ok: true,
    pageVersion,
    navigationDoc,
    sitePagePaths,
    sitePageSubjects,
    mediaAltById,
  };
}
