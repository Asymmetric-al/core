import { Forbidden } from "payload";

import { readEditingActor } from "../access/tenant-context";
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

export async function actorFind(
  req: PayloadRequest,
  {
    collection,
    where,
    limit = 0,
    depth = 0,
    draft,
    select,
    populate,
  }: RequestedFields & {
    collection: CollectionSlug;
    where?: Where;
    limit?: number;
    depth?: number;
    draft?: boolean;
  },
): Promise<ActorDocument[]> {
  const actor = requireEditingActor(req);

  const { docs } = await req.payload.find({
    collection,
    depth,
    draft,
    select,
    populate,
    limit,
    overrideAccess: false,
    pagination: false,
    req,
    user: req.user,
    where: withTenant(actor, where),
  });

  return docs.map((doc) => actorDocumentSchema.parse(doc));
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
    req,
    user: req.user,
  });
}
