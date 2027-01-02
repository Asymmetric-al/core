import { getTenantContext, readEditingActor } from "./access/tenant-context";
import {
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  readEditorCall,
} from "./editor-calls";
import { takeSavePlace } from "./payload-save-queue";
import {
  hasEditorLeftSince,
  lockEditorDeparture,
  readEditing,
} from "./ports/service-port";
import {
  DOCUMENT_NAMES,
  heldByAnother,
  isSaveCheckedCollection,
  noLongerHere,
} from "./stale-document";
import { idOf } from "./tenancy/reference-id";

import { handleFormStateLocking } from "@payloadcms/ui/utilities/handleFormStateLocking";
import { Forbidden, Locked, NotFound } from "payload";

import { isJsonBodyRecord, isNumber, isString } from "../../lib/value-guards";
import type { JsonBodyValue } from "../../lib/value-guards";
import type { EditedDocument } from "./ports/service-port";
import type {
  Access,
  AfterErrorHook,
  Collection,
  CollectionBeforeOperationHook,
  CollectionSlug,
  PayloadRequest,
  SanitizedConfig,
  Where,
} from "payload";

export const LOCKED_DOCUMENTS_SLUG = "payload-locked-documents";

type Id = number | string;

function documentKey({ id }: { readonly id: Id }): string {
  return String(id);
}

/** The field that names a document's organization, or `null` for a collection with none. */
function organizationCollection(
  req: PayloadRequest,
  collectionSlug: string,
): { slug: CollectionSlug; field: string } | null {
  const collections: Record<string, Collection | undefined> =
    req.payload.collections;

  const collection = Object.hasOwn(collections, collectionSlug)
    ? collections[collectionSlug]
    : undefined;

  if (!collection) {
    return null;
  }

  const names = new Set(
    collection.config.flattenedFields.map((field) => field.name),
  );

  return names.has("tenant")
    ? { slug: collection.config.slug, field: "tenant" }
    : null;
}

/**
 * Of `ids`, the documents of `collectionSlug` the person can read, under
 * their own access, in the organization they selected.
 */
async function documentsInOrganization(
  req: PayloadRequest,
  collectionSlug: string,
  ids: Id[],
): Promise<Set<string>> {
  const tenantId = getTenantContext(req).tenantId;
  const target = organizationCollection(req, collectionSlug);

  if (!req.user || !tenantId || !target || ids.length === 0) {
    return new Set();
  }

  const where: Where = {
    and: [{ id: { in: ids } }, { [target.field]: { equals: tenantId } }],
  };

  const { docs } = await req.payload.find({
    collection: target.slug,
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: false,
    req,
    where,
  });

  return new Set(docs.map(documentKey));
}

/** Whether the person may hold a lock on this document. */
export async function canLockDocument(
  req: PayloadRequest,
  collectionSlug: string,
  id: Id,
): Promise<boolean> {
  return (await documentsInOrganization(req, collectionSlug, [id])).has(
    String(id),
  );
}

/**
 * The lock collection's read, update and delete access: only lock rows whose
 * document the person can read in the organization they selected. Live
 * locks last five minutes, so the rows are few; they are read directly, as
 * Payload's own lock check reads them.
 *
 * Payload evaluates this access once per operation on the lock collection,
 * so a request that makes several (the edit view's `form-state`, a list with
 * `includeLockStatus`) reads the rows and their documents each time. That is
 * left as it is. If it ever matters, the memo goes here, at the top of this
 * function: keyed on the request (`req.context`, or a `WeakMap` keyed on
 * `req`), holding the resolved constraint for that request only, never across
 * requests or people. It must be dropped when the same request writes a lock
 * row, because `form-state` reads the lock and then creates one with
 * `req.payload.db.create`.
 */
async function readableLocks(req: PayloadRequest): Promise<Where> {
  const { docs } = await req.payload.db.find<unknown>({
    collection: LOCKED_DOCUMENTS_SLUG,
    limit: 0,
    pagination: false,
    req,
    where: {},
  });

  const byCollection = new Map<string, { lock: string; doc: string }[]>();

  for (const row of docs) {
    if (
      !isJsonBodyRecord(row) ||
      (!isString(row.id) && !isNumber(row.id)) ||
      !isJsonBodyRecord(row.document)
    ) {
      continue;
    }

    const slug = row.document.relationTo;
    const doc = idOf(row.document.value);

    if (!isString(slug) || !slug || !doc) {
      continue;
    }

    const entries = byCollection.get(slug) ?? [];
    entries.push({ lock: documentKey({ id: row.id }), doc });
    byCollection.set(slug, entries);
  }

  const allowed: string[] = [];

  for (const [slug, entries] of byCollection) {
    const readable = await documentsInOrganization(
      req,
      slug,
      entries.map((entry) => entry.doc),
    );

    for (const entry of entries) {
      if (readable.has(entry.doc)) {
        allowed.push(entry.lock);
      }
    }
  }

  return allowed.length > 0
    ? { id: { in: allowed } }
    : { id: { exists: false } };
}

export const lockAccessInOrganization: Access = async ({ req }) =>
  req.user ? await readableLocks(req) : false;

export const ownLockInOrganization: Access = async ({ req }) =>
  req.user
    ? {
        and: [
          await readableLocks(req),
          { "user.value": { equals: req.user.id } },
        ],
      }
    : false;

function namedDocument(where: Where | undefined): EditedDocument | null {
  const conditions = [where, ...(where?.and ?? [])];

  const asked = (path: string): JsonBodyValue =>
    conditions.map((group) => group?.[path]).find(isJsonBodyRecord)?.equals;

  const collection = asked("document.relationTo");
  const id = asked("document.value");

  return isString(collection) && (isString(id) || isNumber(id))
    ? { collection, id }
    : null;
}

type LockDelete = Extract<
  Parameters<CollectionBeforeOperationHook>[0],
  { operation: "delete" }
>;

function isLockDelete(hook: { operation: string }): hook is LockDelete {
  return hook.operation === "delete";
}

export const hideFromOpeningEditor: CollectionBeforeOperationHook = (hook) => {
  const { args, req } = hook;

  if (
    !isLockDelete(hook) &&
    "where" in args &&
    req.payloadAPI === "local" &&
    req.headers.has("cookie") &&
    namedDocument(args.where)
  ) {
    args.where = { id: { exists: false } };
  }
};

export const noteLeftEditor: CollectionBeforeOperationHook = async (hook) => {
  if (!isLockDelete(hook)) {
    return;
  }

  const { args, req } = hook;
  const document = namedDocument(args.where);

  if (!document || !req.user) {
    return;
  }

  const left = readEditorCall(req.headers, EDITOR_LEFT_HEADER);
  const call = left ?? readEditorCall(req.headers, EDITOR_CALL_HEADER);

  if (!call) {
    return;
  }

  if (!(await canLockDocument(req, document.collection, document.id))) {
    args.where = { id: { exists: false } };

    return;
  }

  const departure = await lockEditorDeparture(req, document, call, !!left);

  if (
    departure === null ||
    (left ? departure !== left.order : departure <= call.order)
  ) {
    args.where = { id: { exists: false } };
  }
};

async function hasLeftSince(
  req: PayloadRequest,
  document: EditedDocument,
  phase: "start" | "finish",
): Promise<boolean> {
  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);

  return call ? await hasEditorLeftSince(req, document, call, phase) : false;
}

async function releaseOwnLock(
  req: PayloadRequest,
  { collection, id }: EditedDocument,
): Promise<void> {
  await req.payload.delete({
    collection: LOCKED_DOCUMENTS_SLUG,
    depth: 0,
    overrideAccess: false,
    req,
    where: {
      "document.relationTo": { equals: collection },
      "document.value": { equals: id },
    },
  });
}

export const answerHeldDocument: AfterErrorHook = ({ collection, error }) =>
  error instanceof Locked && isSaveCheckedCollection(collection?.slug)
    ? {
        response: {
          errors: [{ message: heldByAnother(DOCUMENT_NAMES[collection.slug]) }],
        },
      }
    : undefined;

export const answerGoneDocument: AfterErrorHook = async ({
  collection,
  error,
  req,
}) => {
  const slug = collection?.slug;
  const id = req.routeParams?.id;
  const isChange = req.method === "PATCH" || req.method === "DELETE";

  return (error instanceof Forbidden || error instanceof NotFound) &&
    isChange &&
    isSaveCheckedCollection(slug) &&
    isString(id) &&
    readEditingActor(req) !== null &&
    !(await canLockDocument(req, slug, id))
    ? {
        status: 404,
        response: {
          errors: [{ message: noLongerHere(DOCUMENT_NAMES[slug]) }],
        },
      }
    : undefined;
};

const noLockWrite: Access = () => false;

async function mayKeepLock(
  req: PayloadRequest,
  document: EditedDocument,
): Promise<boolean> {
  return (
    (await canLockDocument(req, document.collection, document.id)) &&
    !(await hasLeftSince(req, document, "start"))
  );
}

async function isLockDue(
  req: PayloadRequest,
  { collection, id }: EditedDocument,
  renews: boolean,
): Promise<boolean> {
  if (!isSaveCheckedCollection(collection)) {
    return true;
  }

  const now = await readEditing(req, { collection, id: String(id) });

  if (!now || now.state === "another") {
    return false;
  }

  return renews || now.state === "nobody";
}

async function keepOwnLock(
  req: PayloadRequest,
  document: EditedDocument,
  renews: boolean,
): Promise<void> {
  if (!(await isLockDue(req, document, renews))) {
    return;
  }

  const leavePlace = await takeSavePlace(req.payload.db);
  let hasLeft = false;

  try {
    if (await mayKeepLock(req, document)) {
      await handleFormStateLocking({
        collectionSlug: document.collection,
        id: document.id,
        req,
        updateLastEdited: true,
      });
      hasLeft = await hasLeftSince(req, document, "finish");
    }
  } finally {
    leavePlace();
  }

  if (hasLeft) {
    await releaseOwnLock(req, document);
  }
}

type FormStateLockArgs = {
  checkForStaleData?: boolean;
  req?: PayloadRequest;
  collectionSlug?: string;
  globalSlug?: string;
  id?: Id;
  returnLockStatus?: boolean;
  updateLastEdited?: boolean;
};

/**
 * Wraps Payload's `form-state` server function: it reads, writes or renews
 * a lock only for a document the person can read in the organization they
 * selected. For anything else it runs without lock status, as C3 did.
 */
export function withOrganizationLocks<Args extends FormStateLockArgs, Result>(
  handler: (args: Args) => Promise<Result>,
): (args: Args) => Promise<Result> {
  return async (asked) => {
    const args =
      asked.checkForStaleData && isSaveCheckedCollection(asked.collectionSlug)
        ? { ...asked, checkForStaleData: false }
        : asked;

    if (!args.returnLockStatus) {
      return await handler(args);
    }

    const { collectionSlug, globalSlug, id, req } = args;

    const document =
      !globalSlug && collectionSlug && id !== undefined && id !== null
        ? { collection: collectionSlug, id }
        : null;

    const keepsLock = req && document && (await mayKeepLock(req, document));

    const result = await handler({
      ...args,
      returnLockStatus: false,
      updateLastEdited: false,
    });

    if (keepsLock) {
      try {
        await keepOwnLock(req, document, args.updateLastEdited === true);
      } catch (error) {
        req.payload.logger.error({
          err: error,
          msg: "A typing check could not place or renew an edit lock.",
        });
      }
    }

    return result;
  };
}

/**
 * Sets the lock collection's access and hook on the configuration Payload
 * is built from, so every Payload instance has them, a development server's
 * hot reload included: it rebuilds the collections from a fresh configuration
 * and does not run `onInit` again (round 2, lens 1 I2).
 */
export function keepDocumentLocksInOrganization(
  config: SanitizedConfig,
): SanitizedConfig {
  const locks = config.collections.find(
    (collection) => collection.slug === LOCKED_DOCUMENTS_SLUG,
  );

  if (!locks) {
    return config;
  }

  locks.access = {
    ...locks.access,
    create: noLockWrite,
    read: lockAccessInOrganization,
    update: noLockWrite,
    delete: ownLockInOrganization,
  };
  locks.hooks = {
    ...locks.hooks,
    beforeOperation: [
      ...(locks.hooks?.beforeOperation ?? []),
      hideFromOpeningEditor,
      noteLeftEditor,
    ],
  };

  return config;
}
