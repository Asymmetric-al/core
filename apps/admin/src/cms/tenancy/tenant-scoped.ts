import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { APIError } from "payload";
import { z } from "zod";

import { isPlainObject, isString } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import { logCmsChangeAudit, logCmsDeleteAudit } from "../hooks/audit";
import { isServicePortRequest } from "../ports/service-port";
import { isSaveCheckedCollection } from "../stale-document";
import { hasLiveSiteHead, openCoreSession } from "./core-session";
import { isRestoreAsDraft } from "./page-rules";
import {
  CANONICAL_UUID,
  checkReferences,
  collectReferences,
  idOf,
  refusalsAtTextFields,
} from "./reference-guard";
import { refuse } from "./refusal";
import {
  answerSaveReceipt,
  checkSaveReceipt,
  finishSaveReceipt,
  recordSaveReceipt,
  verifySaveTransaction,
} from "./save-receipt";
import { recordLoadedSave, refuseStaleSave } from "./stale-save";

import type { JsonBodyObject, JsonBodyValue } from "../../../lib/value-guards";
import type { FieldRefusal } from "./refusal";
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

export type DocumentData = JsonBodyObject;

type TenantDocument = {
  id: number | string;
  tenant?: JsonBodyValue;
  site?: JsonBodyValue;
  [key: string]: JsonBodyValue;
};

const beforeOperationSchema = z.object({
  operation: z.string(),
});

export type DocumentRule = (args: {
  req: PayloadRequest;
  operation: "create" | "update";
  data: DocumentData;
  merged: DocumentData;
  originalDoc: DocumentData | undefined;
  tenant: string;
  asActor: boolean;
}) => Promise<FieldRefusal[]> | FieldRefusal[];

export type TenantScopedOptions = {
  actorCreate: boolean;
  actorUpdate: boolean;
  actorDelete: boolean;
  keepsServiceId: boolean;
  rules?: DocumentRule[];
  actorGate?: (req: PayloadRequest) => boolean;
  gateRead?: boolean;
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

function belongsToWebsite(slug: string) {
  return [
    "pages",
    "navigation",
    "forms",
    "page-orders",
    "library-folders",
    "library-placements",
  ].includes(slug);
}

const websiteAccess: Access = ({ req }) => {
  const actor = readEditingActor(req);

  if (!actor) {
    return false;
  }

  const tenant = { tenant: { equals: actor.tenantId } };

  if (actor.siteId === null) {
    return { and: [tenant, { site: { exists: false } }] };
  }

  return actor.siteId === undefined
    ? tenant
    : { and: [tenant, { site: { equals: actor.siteId } }] };
};

const actorMayCreate: Access = ({ req }) => readEditingActor(req) !== null;
const nobody: Access = () => false;

export function discardSuppliedId(
  keepsServiceId: boolean,
): CollectionBeforeOperationHook {
  return (hookArg) => {
    const { args, req } = hookArg;
    const parsedOp = beforeOperationSchema.safeParse(hookArg);

    if (!parsedOp.success || parsedOp.data.operation !== "create") {
      return args;
    }

    if (
      isPlainObject(args) &&
      "data" in args &&
      isPlainObject(args.data) &&
      "id" in args.data &&
      !(keepsServiceId && isServicePortRequest(req))
    ) {
      Reflect.deleteProperty(args.data, "id");
    }

    return args;
  };
}

export const keepTenant: CollectionBeforeValidateHook<TenantDocument> = ({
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

      if (belongsToWebsite(collection.slug) && actor.siteId !== undefined) {
        if (
          actor.siteId === null ||
          (data.site !== undefined && idOf(data.site) !== actor.siteId)
        ) {
          refuse(req, collection.slug, [
            {
              path: "site",
              message: "Choose the website for this document in Web Studio.",
            },
          ]);
        }

        return { ...data, tenant: actor.tenantId, site: actor.siteId };
      }

      return { ...data, tenant: actor.tenantId };
    }

    if (!service) {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    if (!isString(data.tenant) || !CANONICAL_UUID.test(data.tenant)) {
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

export function guardReferences(
  rules: DocumentRule[] = [],
): CollectionBeforeChangeHook<TenantDocument> {
  return async ({ collection, data, operation, originalDoc, req }) => {
    const actor = readEditingActor(req);
    const service = isServicePortRequest(req);

    if (!actor && !service) {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    const original: DocumentData | undefined = originalDoc;
    const incoming: DocumentData = data;
    const merged: DocumentData = { ...original, ...incoming };

    const tenantValue =
      operation === "create" ? incoming.tenant : original?.tenant;

    if (!isString(tenantValue)) {
      refuse(req, collection.slug, [{ path: "tenant", message: NO_ACTOR }]);
    }

    const tenant = tenantValue;

    const { references, refusals } = collectReferences(
      collection.fields,
      merged,
      req.payload.config.blocks ?? [],
    );

    const previousPictures =
      collection.slug === "pages" &&
      actor &&
      !isRestoreAsDraft(req) &&
      references.some(({ relationTo }) => relationTo === "media")
        ? collectReferences(
            collection.fields,
            operation === "update" && idOf(original?.site) === idOf(merged.site)
              ? (original ?? {})
              : {},
            req.payload.config.blocks ?? [],
          ).references
        : undefined;

    refusals.push(
      ...(await checkReferences(req, references, {
        tenant,
        site: idOf(merged.site),
        previousPictures,
        asActor: actor !== null,
      })),
    );

    if (operation === "create" || operation === "update") {
      for (const rule of rules) {
        refusals.push(
          ...(await rule({
            req,
            operation,
            data: incoming,
            merged,
            originalDoc: original,
            tenant,
            asActor: actor !== null,
          })),
        );
      }
    }

    if (refusals.length > 0) {
      refuse(
        req,
        collection.slug,
        firstRefusalPerPath(refusalsAtTextFields(refusals)),
        merged.items,
      );
    }

    return data;
  };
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

const clearLiveHeadDeleteAbort: CollectionBeforeOperationHook = (hookArg) => {
  const { args, req } = hookArg;
  const parsedOp = beforeOperationSchema.safeParse(hookArg);

  if (parsedOp.success && parsedOp.data.operation === "delete") {
    liveHeadDeleteAborts.delete(req);
  }

  return args;
};

function guardLiveSiteHeadAfterDelete(
  docKind: "page" | "navigation",
): CollectionAfterDeleteHook<TenantDocument> {
  return async ({ id, doc, req }) => {
    const deadline = new AbortController();

    const timeout = new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new APIError(
              "Could not verify whether this document is published. Try again.",
              503,
              undefined,
              true,
            ),
          ),
        budgetLimit("publish.liveReadTime"),
      );

      deadline.signal.addEventListener("abort", () => clearTimeout(timer), {
        once: true,
      });
    });

    try {
      await Promise.race([assertDeleteAllowed(docKind, id, req), timeout]);
    } catch (error) {
      liveHeadDeleteAborts.set(req, error);
      throw error;
    } finally {
      deadline.abort();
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

function liveHeadDocKind(slug: string): "page" | "navigation" | null {
  if (slug === "pages") {
    return "page";
  }

  if (slug === "navigation") {
    return "navigation";
  }

  return null;
}

export function tenantScoped(
  config: CollectionConfig,
  options: TenantScopedOptions,
): CollectionConfig {
  const docKind = liveHeadDocKind(config.slug);

  const access = belongsToWebsite(config.slug)
    ? websiteAccess
    : tenantScopedAccess;

  const hasLiveHeadGuard = docKind !== null;

  const staleSaveGuard = isSaveCheckedCollection(config.slug)
    ? [refuseStaleSave(config.slug)]
    : [];

  const receiptGuard: CollectionBeforeOperationHook = (hook) =>
    checkSaveReceipt(hook, options.actorCreate);

  const liveHeadBeforeGuard = docKind ? [guardLiveSiteHeadDelete(docKind)] : [];

  const liveHeadAfterGuard = docKind
    ? [guardLiveSiteHeadAfterDelete(docKind)]
    : [];

  const gate = options.actorGate;

  const gatedAccess: Access = gate
    ? (args) => gate(args.req) && access(args)
    : access;

  const gatedCreateAccess: Access = gate
    ? ({ req }) => readEditingActor(req) !== null && gate(req)
    : actorMayCreate;

  return {
    ...config,
    access: {
      ...config.access,
      read: options.gateRead ? gatedAccess : access,
      create: options.actorCreate ? gatedCreateAccess : nobody,
      update: options.actorUpdate ? gatedAccess : nobody,
      delete: options.actorDelete ? gatedAccess : nobody,
    },
    hooks: {
      ...config.hooks,
      beforeOperation: [
        ...(staleSaveGuard.length > 0 ? [receiptGuard] : []),
        ...(hasLiveHeadGuard ? [clearLiveHeadDeleteAbort] : []),
        ...(staleSaveGuard.length > 0 ? [recordLoadedSave] : []),
        discardSuppliedId(options.keepsServiceId),
        ...(config.hooks?.beforeOperation ?? []),
      ],
      beforeValidate: [keepTenant, ...(config.hooks?.beforeValidate ?? [])],
      beforeChange: [
        guardReferences(options.rules),
        ...staleSaveGuard,
        ...(config.hooks?.beforeChange ?? []),
        ...(staleSaveGuard.length > 0 ? [verifySaveTransaction] : []),
      ],
      beforeDelete: [
        ...liveHeadBeforeGuard,
        ...(config.hooks?.beforeDelete ?? []),
      ],
      afterChange: [
        ...(config.hooks?.afterChange ?? []),
        ...(staleSaveGuard.length > 0 ? [recordSaveReceipt] : []),
        logCmsChangeAudit,
      ],
      afterDelete: [
        ...liveHeadAfterGuard,
        ...(config.hooks?.afterDelete ?? []),
        logCmsDeleteAudit,
      ],
      afterError: [
        ...(config.hooks?.afterError ?? []),
        ...(staleSaveGuard.length > 0 ? [answerSaveReceipt] : []),
      ],
      afterOperation: [
        ...(config.hooks?.afterOperation ?? []),
        ...(staleSaveGuard.length > 0 ? [finishSaveReceipt] : []),
        ...(hasLiveHeadGuard ? [guardLiveSiteHeadAfterDeleteOperation] : []),
      ],
    },
    fields: [tenantField(), ...config.fields],
  };
}
