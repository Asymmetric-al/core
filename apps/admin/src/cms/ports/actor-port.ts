import { Forbidden } from "payload";

import { isString } from "../../../lib/value-guards";
import { outsideWebsite, readEditingActor } from "../access/tenant-context";
import { idOf } from "../tenancy/reference-id";
import { payloadDocumentSchema } from "./payload-doc-schema";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type { CmsActor } from "../access/tenant-context";
import type { PayloadDocument } from "./payload-doc-schema";
import type {
  CollectionSlug,
  PayloadRequest,
  PopulateType,
  SelectType,
  Where,
} from "payload";

export type ActorDocument = PayloadDocument;

export type RequestedFields = { select?: SelectType; populate?: PopulateType };

const actorDocumentSchema = payloadDocumentSchema;

const PREVIEW_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireEditingActor(req: PayloadRequest): CmsActor {
  const actor = readEditingActor(req);

  if (!actor) {
    throw new Forbidden(req.t);
  }

  return actor;
}

function withTenant(actor: CmsActor, where?: Where): Where {
  const tenant: Where = { tenant: { equals: actor.tenantId } };

  return where ? { and: [where, tenant] } : tenant;
}

type ActorQuery = RequestedFields & {
  collection: CollectionSlug;
  where?: Where;
  limit?: number;
  depth?: number;
  draft?: boolean;
  sort?: string;
  pagination?: boolean;
};

export async function actorFindResult(
  req: PayloadRequest,
  {
    collection,
    where,
    limit,
    depth = 0,
    draft,
    select,
    populate,
    sort,
    pagination = false,
  }: ActorQuery,
) {
  const actor = requireEditingActor(req);

  return await req.payload.find({
    collection,
    depth,
    draft,
    select,
    populate,
    limit,
    sort,
    pagination,
    overrideAccess: false,
    req,
    user: req.user,
    where: withTenant(actor, where),
  });
}

export async function actorFind(
  req: PayloadRequest,
  options: ActorQuery,
): Promise<ActorDocument[]> {
  const { docs } = await actorFindResult(req, { limit: 0, ...options });

  return docs.map((doc) => actorDocumentSchema.parse(doc));
}

export async function actorCount(
  req: PayloadRequest,
  collection: CollectionSlug,
  where?: Where,
) {
  const actor = requireEditingActor(req);

  return await req.payload.count({
    collection,
    overrideAccess: false,
    req,
    user: req.user,
    where: withTenant(actor, where),
  });
}

export async function actorPreviewPage(req: PayloadRequest, id: string) {
  const actor = requireEditingActor(req);

  if (!PREVIEW_ID.test(id)) {
    return null;
  }

  const doc = await req.payload.findByID({
    collection: "pages",
    depth: 2,
    disableErrors: true,
    draft: true,
    id,
    overrideAccess: false,
    req,
    user: req.user,
  });

  if (!doc || !isString(doc.id) || doc.id.toLowerCase() !== id.toLowerCase()) {
    return null;
  }

  return doc.tenant === actor.tenantId ? doc : null;
}

export async function actorPreviewMenu(
  req: PayloadRequest,
  id: string,
): Promise<ActorDocument | null> {
  const actor = requireEditingActor(req);

  const doc = await req.payload.findByID({
    collection: "navigation",
    depth: 0,
    disableErrors: true,
    draft: true,
    id,
    overrideAccess: false,
    req,
    user: req.user,
  });

  const menu = actorDocumentSchema.nullish().parse(doc);

  if (menu?.id !== id || idOf(menu.tenant) !== actor.tenantId) {
    return null;
  }

  const siteId = idOf(menu.site);

  return siteId && outsideWebsite(actor, siteId) ? null : menu;
}

export async function actorPageVersion(req: PayloadRequest, id: string) {
  const actor = requireEditingActor(req);

  const result = await req.payload.findVersionByID({
    collection: "pages",
    context: req.context,
    depth: 0,
    id,
    overrideAccess: false,
    req,
    user: req.user,
  });

  if (result.version.tenant !== actor.tenantId) {
    throw new Forbidden(req.t);
  }

  return result;
}

export async function actorLatestPageVersions(
  req: PayloadRequest,
  input: { ids: readonly string[] } | { id: string; siteId: string },
) {
  const actor = requireEditingActor(req);
  const one = "id" in input;

  return await req.payload.findVersions({
    collection: "pages",
    depth: 0,
    limit: one ? 1 : 0,
    pagination: false,
    overrideAccess: false,
    req,
    user: req.user,
    sort: one ? "-updatedAt" : undefined,
    select: one
      ? undefined
      : { parent: true, updatedAt: true, version: { updatedAt: true } },
    where: {
      and: [
        { parent: one ? { equals: input.id } : { in: [...input.ids] } },
        { latest: { equals: true } },
        { "version.tenant": { equals: actor.tenantId } },
        ...(one ? [{ "version.site": { equals: input.siteId } }] : []),
      ],
    },
  });
}

export async function actorPageLock(req: PayloadRequest, parent: string) {
  requireEditingActor(req);

  const { docs } = await req.payload.find({
    collection: "payload-locked-documents",
    context: req.context,
    depth: 0,
    limit: 1,
    overrideAccess: false,
    pagination: false,
    req,
    user: req.user,
    sort: "-updatedAt",
    where: {
      and: [
        { "document.relationTo": { equals: "pages" } },
        { "document.value": { equals: parent } },
      ],
    },
  });

  return docs[0];
}

export async function actorFindOne(
  req: PayloadRequest,
  options: RequestedFields & {
    collection: CollectionSlug;
    where: Where;
    draft?: boolean;
    depth?: number;
  },
): Promise<ActorDocument | null> {
  const [doc] = await actorFind(req, { ...options, limit: 1 });

  return doc ?? null;
}

export async function actorCreate(
  req: PayloadRequest,
  {
    collection,
    data,
    draft,
  }: {
    collection: CollectionSlug;
    data: JsonBodyObject;
    draft?: boolean;
  },
): Promise<ActorDocument> {
  requireEditingActor(req);

  const created = await req.payload.create({
    collection,
    data,
    depth: 0,
    draft,
    overrideAccess: false,
    req,
    user: req.user,
  });

  return actorDocumentSchema.parse(created);
}

export async function actorUpdate(
  req: PayloadRequest,
  {
    collection,
    id,
    data,
    draft,
  }: {
    collection: CollectionSlug;
    id: string;
    data: JsonBodyObject;
    draft?: boolean;
  },
): Promise<ActorDocument> {
  const existing = await actorFindOne(req, {
    collection,
    draft,
    where: { id: { equals: id } },
  });

  if (!existing) {
    throw new Forbidden(req.t);
  }

  const updated = await req.payload.update({
    id,
    collection,
    data,
    depth: 0,
    draft,
    overrideAccess: false,
    overrideLock: false,
    req,
    user: req.user,
  });

  return actorDocumentSchema.parse(updated);
}

export async function actorDelete(
  req: PayloadRequest,
  { collection, id }: { collection: CollectionSlug; id: string },
): Promise<void> {
  const existing = await actorFindOne(req, {
    collection,
    where: { id: { equals: id } },
  });

  if (!existing) {
    throw new Forbidden(req.t);
  }

  await req.payload.delete({
    id,
    collection,
    overrideAccess: false,
    overrideLock: false,
    req,
    user: req.user,
  });
}

export async function actorHistoryVersion(
  req: PayloadRequest,
  pageId: string,
  siteId: string,
  versionId: string,
) {
  const actor = requireEditingActor(req);

  const result = await req.payload.findVersions({
    collection: "pages",
    req,
    user: req.user,
    overrideAccess: false,
    depth: 0,
    limit: 1,
    where: {
      and: [
        { id: { equals: versionId } },
        { parent: { equals: pageId } },
        { "version.tenant": { equals: actor.tenantId } },
        { "version.site": { equals: siteId } },
      ],
    },
  });

  return result.docs[0]?.version ?? null;
}
