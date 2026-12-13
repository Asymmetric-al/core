import { APIError } from "payload";

import { hasLiveSiteHead, openCoreSession } from "./core-session";
import {
  CANONICAL_UUID,
  checkReferences,
  collectReferences,
  idOf,
} from "./reference-guard";
import { refuse } from "./refusal";
import type { FieldRefusal } from "./refusal";
import { readEditingActor } from "../access/tenant-context";
import { logCmsChangeAudit, logCmsDeleteAudit } from "../hooks/audit";
import { isServicePortRequest } from "../ports/service-port";

import type {
  Access,
  CollectionAfterDeleteHook,
  CollectionAfterOperationHook,
  CollectionBeforeChangeHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
  Field,
  PayloadRequest,
} from "payload";

export type DocumentRule = (args: {
  req: PayloadRequest;
  operation: "create" | "update";
  data: Record<string, unknown>;
  merged: Record<string, unknown>;
  originalDoc: Record<string, unknown> | undefined;
  tenant: string;
  asActor: boolean;
}) => Promise<FieldRefusal[]> | FieldRefusal[];

export type TenantScopedOptions = {
  actorCreate: boolean;
  actorUpdate: boolean;
  actorDelete: boolean;
  keepsServiceId: boolean;
  rules?: DocumentRule[];
};

const NO_ACTOR = "Web Studio could not tell who is making this change.";
const FOREIGN_TENANT = "A document stays in the organization it belongs to.";

export function tenantField(): Field {
  return {
    name: "tenant",
    label: "Organization",
    type: "text",
    required: true,
    index: true,
    admin: { hidden: true, readOnly: true },
  };
}

export const tenantScopedAccess: Access = ({ req }) => {
  const actor = readEditingActor(req);

  return actor ? { tenant: { equals: actor.tenantId } } : false;
};

const actorMayCreate: Access = ({ req }) => readEditingActor(req) !== null;
const nobody: Access = () => false;

export function discardSuppliedId(
  keepsServiceId: boolean,
): CollectionBeforeOperationHook {
  return ({ args, operation, req }) => {
    if (operation !== "create") {
      return args;
    }

    const data = (args as { data?: Record<string, unknown> }).data;

    if (
      data &&
      "id" in data &&
      !(keepsServiceId && isServicePortRequest(req))
    ) {
      delete data.id;
    }

    return args;
  };
}

export const keepTenant: CollectionBeforeValidateHook = ({
  collection,
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (!data) {
    return data;
  }

  const actor = readEditingActor(req);
  const service = isServicePortRequest(req);

  if (operation === "create") {
    if (actor) {
      if (data.tenant !== undefined && data.tenant !== actor.tenantId) {
        refuse(req, collection.slug, [
          { path: "tenant", message: FOREIGN_TENANT },
        ]);
      }

      return { ...data, tenant: actor.tenantId };
    }

    if (!service) {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    if (typeof data.tenant !== "string" || !CANONICAL_UUID.test(data.tenant)) {
      refuse(req, collection.slug, [
        { path: "tenant", message: "The organization ID is not valid." },
      ]);
    }

    return data;
  }

  if (data.tenant !== undefined && data.tenant !== originalDoc?.tenant) {
    refuse(req, collection.slug, [{ path: "tenant", message: FOREIGN_TENANT }]);
  }

  return data;
};

export function guardReferences(
  rules: DocumentRule[] = [],
): CollectionBeforeChangeHook {
  return async ({ collection, data, operation, originalDoc, req }) => {
    const actor = readEditingActor(req);
    const service = isServicePortRequest(req);

    if (!actor && !service) {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    const original = originalDoc as Record<string, unknown> | undefined;
    const incoming = data as Record<string, unknown>;
    const merged = { ...(original ?? {}), ...incoming };

    const tenantValue =
      operation === "create" ? incoming.tenant : original?.tenant;

    if (typeof tenantValue !== "string") {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    const tenant = tenantValue;

    const { references, refusals } = collectReferences(
      collection.fields,
      merged,
      (req.payload.config.blocks ?? []) as never,
    );

    refusals.push(
      ...(await checkReferences(req, references, {
        tenant,
        site: idOf(merged.site),
        asActor: actor !== null,
      })),
    );

    for (const rule of rules) {
      refusals.push(
        ...(await rule({
          req,
          operation: operation as "create" | "update",
          data: incoming,
          merged,
          originalDoc: original,
          tenant,
          asActor: actor !== null,
        })),
      );
    }

    if (refusals.length > 0) {
      refuse(req, collection.slug, firstRefusalPerPath(refusals));
    }

    return data;
  };
}

function firstRefusalPerPath(refusals: FieldRefusal[]): FieldRefusal[] {
  const seen = new Set<string>();

  return refusals.filter((refusal) => {
    if (seen.has(refusal.path)) {
      return false;
    }

    seen.add(refusal.path);

    return true;
  });
}

async function assertDeleteAllowed(
  docKind: "page" | "navigation",
  id: string | number,
  req: PayloadRequest,
): Promise<void> {
  if (isServicePortRequest(req)) {
    return;
  }

  if (!readEditingActor(req)) {
    throw new APIError(NO_ACTOR, 403);
  }

  const session = await openCoreSession(req);

  if (!session) {
    throw new APIError(
      "Web Studio needs your signed-in session to check whether this document is published.",
      403,
    );
  }

  const state = await hasLiveSiteHead(session, docKind, String(id));

  if (state === "live") {
    throw new APIError(
      "Withdraw the live published version before deleting this document.",
      409,
    );
  }

  if (state === "publishing") {
    throw new APIError(
      "A publish is in progress for this document. Wait for it to finish before deleting.",
      409,
    );
  }

  if (state === "unreadable") {
    throw new APIError(
      "Could not verify whether this document is published. Try again.",
      503,
    );
  }
}

function guardLiveSiteHeadDelete(
  docKind: "page" | "navigation",
): CollectionBeforeDeleteHook {
  return async ({ id, req }) => {
    await assertDeleteAllowed(docKind, id, req);
  };
}

const liveHeadDeleteAborts = new WeakMap<PayloadRequest, unknown>();

const clearLiveHeadDeleteAbort: CollectionBeforeOperationHook = ({
  args,
  operation,
  req,
}) => {
  if (operation === "delete") {
    liveHeadDeleteAborts.delete(req);
  }

  return args;
};

function guardLiveSiteHeadAfterDelete(
  docKind: "page" | "navigation",
): CollectionAfterDeleteHook {
  return async ({ id, doc, req }) => {
    try {
      await assertDeleteAllowed(docKind, id, req);
    } catch (error) {
      liveHeadDeleteAborts.set(req, error);
      throw error;
    }

    return doc;
  };
}

const guardLiveSiteHeadAfterDeleteOperation: CollectionAfterOperationHook = ({
  operation,
  req,
  result,
}) => {
  if (operation === "delete" && liveHeadDeleteAborts.has(req)) {
    const error = liveHeadDeleteAborts.get(req);
    liveHeadDeleteAborts.delete(req);
    throw error;
  }

  return result;
};

export function tenantScoped(
  config: CollectionConfig,
  options: TenantScopedOptions,
): CollectionConfig {
  const liveHeadBeforeGuard =
    config.slug === "pages"
      ? [guardLiveSiteHeadDelete("page")]
      : config.slug === "navigation"
        ? [guardLiveSiteHeadDelete("navigation")]
        : [];

  const hasLiveHeadGuard =
    config.slug === "pages" || config.slug === "navigation";

  const liveHeadAfterGuard =
    config.slug === "pages"
      ? [guardLiveSiteHeadAfterDelete("page")]
      : config.slug === "navigation"
        ? [guardLiveSiteHeadAfterDelete("navigation")]
        : [];

  return {
    ...config,
    access: {
      ...config.access,
      read: tenantScopedAccess,
      create: options.actorCreate ? actorMayCreate : nobody,
      update: options.actorUpdate ? tenantScopedAccess : nobody,
      delete: options.actorDelete ? tenantScopedAccess : nobody,
    },
    hooks: {
      ...config.hooks,
      beforeOperation: [
        ...(hasLiveHeadGuard ? [clearLiveHeadDeleteAbort] : []),
        discardSuppliedId(options.keepsServiceId),
        ...(config.hooks?.beforeOperation ?? []),
      ],
      beforeValidate: [keepTenant, ...(config.hooks?.beforeValidate ?? [])],
      beforeChange: [
        guardReferences(options.rules),
        ...(config.hooks?.beforeChange ?? []),
      ],
      beforeDelete: [
        ...liveHeadBeforeGuard,
        ...(config.hooks?.beforeDelete ?? []),
      ],
      afterChange: [...(config.hooks?.afterChange ?? []), logCmsChangeAudit],
      afterDelete: [
        ...liveHeadAfterGuard,
        ...(config.hooks?.afterDelete ?? []),
        logCmsDeleteAudit,
      ],
      afterOperation: [
        ...(config.hooks?.afterOperation ?? []),
        ...(hasLiveHeadGuard ? [guardLiveSiteHeadAfterDeleteOperation] : []),
      ],
    },
    fields: [tenantField(), ...config.fields],
  };
}
