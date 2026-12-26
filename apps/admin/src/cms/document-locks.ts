import { getTenantContext } from "./access/tenant-context";
import {
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  readEditorCall,
} from "./editor-calls";
import { idOf } from "./tenancy/reference-id";

import { isJsonBodyRecord, isNumber, isString } from "../../lib/value-guards";
import type { JsonBodyValue } from "../../lib/value-guards";
import type { EditorCall } from "./editor-calls";
import type {
  Access,
  Collection,
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  CollectionSlug,
  PayloadRequest,
  SanitizedConfig,
  Where,
} from "payload";

/**
 * Document locks inside one organization (AL-2675, WP2b slice C; council C3
 * and round 2 CR2).
 *
 * Payload's lock is the only thing that stops two editors overwriting each
 * other: a REST save passes `overrideLock: false`, and a live lock held by
 * someone else refuses it (`payload/dist/utilities/checkDocumentLockStatus.js`,
 * which reads the lock table directly). Collections that autosave never run
 * the stale-data check, and navigation and missionary profiles keep no
 * versions, so without locks the last writer would win silently.
 *
 * In Payload 4.0.0-beta.9 two paths let a staff member of one organization
 * lock another organization's document, and C3 closed both:
 *
 * - the `form-state` server function checks only admin access, then, asked
 *   for a document's lock status, reads the live lock as the person and
 *   writes one with `req.payload.db.create` for any document id
 *   (`@payloadcms/ui/dist/utilities/handleFormStateLocking.js`);
 * - the lock collection grants create, read, update and delete to every
 *   signed-in user (`payload/dist/locked-documents/config.js`), over REST and
 *   GraphQL alike.
 *
 * Round 2 keeps them closed and gives locks back inside the organization:
 *
 * - Web Studio's `form-state` asks for lock status only for a document the
 *   person can read, under their own access, in the organization they
 *   selected (`withOrganizationLocks`);
 * - the lock collection admits no create (Payload writes its locks through
 *   `req.payload.db`), and reads, takes over or releases only lock rows whose
 *   document the person can read in that organization
 *   (`lockAccessInOrganization`). A take-over hands the lock to the person
 *   taking over and never moves it to another document (`lockHeldByCaller`).
 *
 * Every read of a lock goes through that access: Payload's edit view and
 * take-over (REST), `getIsLocked`, `form-state`'s own read and the lock
 * status of a list (`find` with `includeLockStatus`) all read with
 * `overrideAccess: false`. "The organization" is the selected tenant
 * itself, not only what read access admits, so even a super administrator,
 * whom read access lets see every tenant, locks only in the one selected.
 * A `principal-links` row carries no organization at all, so a lock is
 * placed by its document, never by its holder.
 */
export const LOCKED_DOCUMENTS_SLUG = "payload-locked-documents";

type Id = number | string;

type Relation =
  | { relationTo?: string; value?: JsonBodyValue }
  | null
  | undefined;

type LockedDocumentData = {
  id: Id;
  document?: Relation;
  globalSlug?: string;
  user?: { relationTo: string; value: Id };
};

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
export const lockAccessInOrganization: Access = async ({ req }) => {
  if (!req.user) {
    return false;
  }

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
};

type EditedDocument = { readonly collection: string; readonly id: Id };

const LEFT_EDITOR = "left-editor:";
const LEFT_EDITOR_KEPT_MS = 15 * 60_000;

function leftEditorKey(
  user: NonNullable<PayloadRequest["user"]>,
  { collection, id }: EditedDocument,
  { page }: EditorCall,
): string {
  return `${LEFT_EDITOR}${[user.id, collection, id, page].join(":")}`;
}

function releasedDocument(where: Where | undefined): EditedDocument | null {
  const asked = (path: string): JsonBodyValue => {
    const condition: unknown = where?.[path];

    return isJsonBodyRecord(condition) ? condition.equals : undefined;
  };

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

export const noteLeftEditor: CollectionBeforeOperationHook = async (hook) => {
  if (!isLockDelete(hook)) {
    return;
  }

  const { args, req } = hook;
  const document = releasedDocument(args.where);

  if (!document || !req.user) {
    return;
  }

  const left = readEditorCall(req.headers, EDITOR_LEFT_HEADER);

  if (!left) {
    const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);

    if (!call) {
      return;
    }

    const key = leftEditorKey(req.user, document, call);

    const lockedDeparture: unknown = await req.payload.db.updateOne({
      collection: "payload-kv",
      req,
      where: { key: { equals: key } },
      data: { key },
      options: { atomic: true },
    });

    const note = isJsonBodyRecord(lockedDeparture)
      ? lockedDeparture.data
      : null;

    if (
      !isJsonBodyRecord(note) ||
      !isNumber(note.order) ||
      note.order <= call.order
    ) {
      args.where = { id: { exists: false } };
    }

    return;
  }

  const now = Date.now();
  await req.payload.db.pool.query(
    `DELETE FROM cms.payload_kv
      WHERE key LIKE $1 AND data->'at' < to_jsonb($2::bigint)`,
    [`${LEFT_EDITOR}%`, now - LEFT_EDITOR_KEPT_MS],
  );
  await req.payload.kv.set(leftEditorKey(req.user, document, left), {
    at: now,
    order: left.order,
  });
};

async function hasLeftSince(
  req: PayloadRequest,
  document: EditedDocument,
): Promise<boolean> {
  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);

  if (!call || !req.user) {
    return false;
  }

  const key = leftEditorKey(req.user, document, call);
  const note = await req.payload.kv.get(key);

  if (!isJsonBodyRecord(note) || !isNumber(note.order)) {
    return false;
  }

  if (note.order < call.order) {
    await req.payload.db.deleteMany({
      collection: "payload-kv",
      where: { key: { equals: key }, "data.order": { equals: note.order } },
    });
  }

  return note.order > call.order;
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
      "user.value": { equals: req.user?.id },
    },
  });
}

/** No lock is created through the API: Payload writes its locks itself. */
export const noLockCreate: Access = () => false;

/**
 * A lock written through the API (Payload's take-over) is held by the person
 * writing it, and stays on its own document: the body can neither hand it to
 * someone else nor move it to another document.
 */
export const lockHeldByCaller: CollectionBeforeChangeHook<
  LockedDocumentData
> = ({ data, operation, req }) => {
  if (!req.user) {
    return data;
  }

  const next: Partial<LockedDocumentData> = {
    ...data,
    user: { relationTo: req.user.collection, value: req.user.id },
  };

  if (operation === "update") {
    // Payload keeps the stored value of a field the update leaves out.
    delete next.document;
    delete next.globalSlug;
  }

  return next;
};

type FormStateLockArgs = {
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
 *
 * A check of an editor that was left meanwhile holds no lock either (AL-2671,
 * FR-183; docs/guides/architecture/cms-runtime.md, "The edit lock").
 */
export function withOrganizationLocks<Args extends FormStateLockArgs, Result>(
  handler: (args: Args) => Promise<Result>,
): (args: Args) => Promise<Result> {
  return async (args) => {
    if (!args.returnLockStatus && !args.updateLastEdited) {
      return await handler(args);
    }

    const { collectionSlug, globalSlug, id, req } = args;

    const document =
      !globalSlug && collectionSlug && id !== undefined && id !== null
        ? { collection: collectionSlug, id }
        : null;

    if (
      !req ||
      !document ||
      !(await canLockDocument(req, document.collection, document.id)) ||
      (await hasLeftSince(req, document))
    ) {
      return await handler({
        ...args,
        returnLockStatus: false,
        updateLastEdited: false,
      });
    }

    const result = await handler(args);

    if (await hasLeftSince(req, document)) {
      await releaseOwnLock(req, document);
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
    create: noLockCreate,
    read: lockAccessInOrganization,
    update: lockAccessInOrganization,
    delete: lockAccessInOrganization,
  };
  locks.hooks = {
    ...locks.hooks,
    beforeChange: [...(locks.hooks?.beforeChange ?? []), lockHeldByCaller],
    beforeOperation: [...(locks.hooks?.beforeOperation ?? []), noteLeftEditor],
  };

  return config;
}
