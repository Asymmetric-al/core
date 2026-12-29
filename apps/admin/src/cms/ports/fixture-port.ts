import { payloadDocumentSchema } from "./payload-doc-schema";
import { isServicePortRequest, serviceContext } from "./service-context";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type { PayloadDocument as ServiceDocument } from "./payload-doc-schema";
import type {
  BasePayload,
  CollectionSlug,
  PayloadRequest,
  Where,
} from "payload";

type PayloadStore = Pick<BasePayload, "create" | "delete" | "find" | "update">;

export type ServiceWrite = {
  collection: CollectionSlug;
  data: JsonBodyObject;
  draft?: boolean;
};

export async function serviceCreate(
  payload: PayloadStore,
  { collection, data, draft }: ServiceWrite,
): Promise<ServiceDocument> {
  const created = await payload.create({
    collection,
    context: serviceContext(),
    data,
    depth: 0,
    draft,
    overrideAccess: true,
  });

  return payloadDocumentSchema.parse(created);
}

export async function serviceUpdate(
  payload: PayloadStore,
  { collection, data, draft, id }: ServiceWrite & { id: string },
): Promise<ServiceDocument> {
  const updated = await payload.update({
    id,
    collection,
    context: serviceContext(),
    data,
    depth: 0,
    draft,
    overrideAccess: true,
  });

  return payloadDocumentSchema.parse(updated);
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
): Promise<ServiceDocument[]> {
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

  return docs.map((doc) => payloadDocumentSchema.parse(doc));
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
