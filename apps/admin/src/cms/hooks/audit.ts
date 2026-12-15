import { getTenantContext } from "../access/tenant-context";

import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
} from "payload";

type AuditDocument = {
  id: number | string;
  _status?: string | null;
};

export const logCmsChangeAudit: CollectionAfterChangeHook<AuditDocument> = (
  args,
) => {
  const { collection, doc, operation, previousDoc, req } = args;
  const context = getTenantContext(req);
  const previousStatus = previousDoc?._status;
  const currentStatus = doc?._status;

  const changedPublishState =
    previousStatus !== currentStatus && currentStatus === "published";

  req.payload.logger.info({
    event: "cms.collection.change",
    collection: collection.slug,
    changedPublishState,
    operation,
    staffRole: context.staffRole,
    isTenantAdmin: context.isTenantAdmin,
    tenantId: context.tenantId,
    userId: context.userId,
    docId: doc.id,
  });

  return doc;
};

export const logCmsDeleteAudit: CollectionAfterDeleteHook<AuditDocument> = (
  args,
) => {
  const { collection, doc, req } = args;
  const context = getTenantContext(req);

  req.payload.logger.info({
    event: "cms.collection.delete",
    collection: collection.slug,
    staffRole: context.staffRole,
    isTenantAdmin: context.isTenantAdmin,
    tenantId: context.tenantId,
    userId: context.userId,
    docId: doc.id,
  });

  return doc;
};
