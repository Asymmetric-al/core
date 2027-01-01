import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { sql } from "@payloadcms/db-postgres";
import { APIError, Locked } from "payload";
import { z } from "zod";

import {
  isBoolean,
  isCallable,
  isJsonBodyRecord,
  isNumber,
  isObjectValue,
  isString,
} from "../../../lib/value-guards";
import { MAX_BULK_MOVE_ITEMS, SERVICE_LIMITS } from "./service-commands";
import {
  PRINCIPAL_LINKS_SLUG,
  outsideWebsite,
  readPublishingActor,
  readEditingActor,
} from "../access/tenant-context";
import { normalizeSitePagePath } from "../publish-serializer";
import {
  EDITOR_CALL_HEADER,
  LOCK_GENERATION_HEADER,
  readEditorCall,
} from "../editor-calls";
import {
  readInstant,
  WEB_STUDIO_LOADED_AT_HEADER,
  EDITING_MOVED_CODE,
  EDITING_MOVED_MESSAGE,
  PAGE_OPEN_IN_ANOTHER_TAB,
  pageVersionSave,
  sameInstant,
} from "../stale-document";
import { idOf } from "../tenancy/reference-id";
import {
  markConflict,
  menuHistoryRows,
  pruneMenuHistory,
  saveMenuSnapshot,
  needsPruning,
  pageHistoryKeys,
  pageHistoryRows,
  protectDraft,
  prunePageHistory,
  recordPageSave,
  sealPublishSource,
} from "./page-history-port";
import {
  payloadDocumentSchema,
  payloadFieldValueSchema,
} from "./payload-doc-schema";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type { CmsActor } from "../access/tenant-context";
import type { Editing, EditorCall } from "../editor-calls";
import type { SitePageSubject } from "../publish-serializer";
import type { SaveCheckedCollection } from "../stale-document";
import type {
  HistorySelection,
  MenuScope,
  PageScope,
} from "./page-history-port";
import type { PayloadDocument } from "./payload-doc-schema";
import type {
  BasePayload,
  CollectionSlug,
  PayloadRequest,
  Where,
} from "payload";

import {
  serviceContext,
  isServicePortRequest as hasServiceMarker,
} from "./service-context";

type PublishCapacityEvent = {
  siteId: string;
  attempt: string;
  requestKey: string | null;
  pageId: string | null;
  navigationId: string | null;
  intentId: string | null;
  phase: "started" | "intent" | "published" | "replay" | "refused" | "unknown";
  build: string | null;
  profile: number;
};

export async function recordPublishCapacity(
  req: PayloadRequest,
  event: PublishCapacityEvent,
) {
  const actor = readPublishingActor(req);

  if (!actor || outsideWebsite(actor, event.siteId)) {
    throw new APIError("You no longer have permission to publish here.", 403);
  }

  await req.payload.db.pool.query(
    `INSERT INTO cms.publish_capacity_audit
       (tenant, site_id, actor, attempt, request_key, page_id, navigation_id,
        intent_id, phase, build, app_profile, database_profile)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,(
       SELECT pg_get_expr(d.adbin, d.adrelid)::smallint
         FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
        WHERE d.adrelid='public.site_releases'::regclass AND a.attname='capacity_profile'
     ))`,
    [
      actor.tenantId,
      event.siteId,
      actor.userId,
      event.attempt,
      event.requestKey,
      event.pageId,
      event.navigationId,
      event.intentId,
      event.phase,
      event.build,
      event.profile,
    ],
  );
}

export function isServicePortRequest(
  req: Pick<PayloadRequest, "context"> | null | undefined,
) {
  return hasServiceMarker(req);
}

export { SERVICE_COMMANDS } from "./service-commands";

type PayloadStore = Pick<
  BasePayload,
  "create" | "delete" | "find" | "findByID" | "update"
>;

export type ServiceDocument = PayloadDocument;

export type PrincipalLinkRow = {
  id: string;
  email?: string | null;
  createdAt: string;
  updatedAt: string;
};

const principalLinkRowSchema: z.ZodType<PrincipalLinkRow> = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  email: z.string().nullish(),
  createdAt: z.string().optional().default(""),
  updatedAt: z.string().optional().default(""),
});

const referenceValueSchema = z.union([
  z.string(),
  z.number(),
  z.object({ id: z.union([z.string(), z.number()]) }),
]);

const pageVersionDocSchema = z.object({
  autosave: z.boolean().nullish(),
  id: z.union([z.string(), z.number()]).transform(String).optional(),
  parent: referenceValueSchema.nullish(),
  latest: z.boolean().optional(),
  updatedAt: z.union([z.string(), z.date()]).nullish(),
  version: z.record(z.string(), payloadFieldValueSchema).nullish(),
});

function errorText(cause: unknown): string {
  if (!isObjectValue(cause)) {
    if (isString(cause)) {
      return cause;
    }

    if (isNumber(cause) || isBoolean(cause)) {
      return String(cause);
    }

    return "";
  }

  const parts: string[] = [];
  let current: unknown = cause;

  for (let depth = 0; isObjectValue(current) && depth < 5; depth += 1) {
    if ("code" in current && isString(current.code)) {
      parts.push(`code:${current.code}`);
    }

    if ("message" in current && isString(current.message)) {
      parts.push(current.message);
    }

    if (
      "data" in current &&
      current.data !== undefined &&
      current.data !== null
    ) {
      parts.push(JSON.stringify(current.data));
    }

    current = "cause" in current ? current.cause : null;
  }

  return parts.join(" ");
}

function isUniqueViolation(cause: unknown): boolean {
  const text = errorText(cause);

  return text.includes("code:23505") || /must be unique/i.test(text);
}

function isLockTimeout(cause: unknown): boolean {
  return errorText(cause).includes("code:55P03");
}

const receiptKey = z.guid().length(SERVICE_LIMITS.receiptKey);
const digestText = z.string().regex(/^[a-f0-9]{64}$/);
const editorOrder = z.int().min(0).max(SERVICE_LIMITS.editorOrder);
const editorKey = z.string().max(SERVICE_LIMITS.editorKey);

const pageOrder = z
  .array(
    z.object({
      id: z.guid(),
      position: z.number().nonnegative().nullable(),
    }),
  )
  .min(1)
  .max(SERVICE_LIMITS.orderPages);

const placement = z.array(z.guid()).min(1).max(MAX_BULK_MOVE_ITEMS);
const referenceIds = z.array(z.guid()).max(SERVICE_LIMITS.referenceIds);
const protectionCount = z.int().max(SERVICE_LIMITS.protectedVersions);
const menuPurpose = z.enum(["primary", "footer"]);

export async function writeSitePageOrders(
  req: PayloadRequest,
  input: {
    tenantId: string;
    siteId: string;
    parentPage: string | null;
    pages: readonly { id: string; position: number | null }[];
    locale?: string;
  },
): Promise<
  | { ok: true; positions: Record<string, number> }
  | { ok: false; reason: "level_mismatch" | "busy" }
> {
  pageOrder.parse(input.pages);
  z.literal("en").optional().parse(input.locale);
  const tenantId = input.tenantId.toLowerCase();
  const siteId = input.siteId.toLowerCase();
  const parentPage = input.parentPage ? input.parentPage.toLowerCase() : null;
  const locale = input.locale ?? "en";
  const orderedIds = input.pages.map(({ id }) => id.toLowerCase());
  const lockKey = `page_tree:${siteId}`;

  const client = await req.payload.db.pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [lockKey],
    );

    const level = await client.query<{ id: string; position: number | null }>(
      `SELECT p.id, o.position::float8 AS position
         FROM cms.pages p
         JOIN LATERAL (
           SELECT version_parent_page_id FROM cms._pages_v
            WHERE parent_id=p.id AND latest
              AND version_tenant=p.tenant AND version_site_id=p.site_id
            ORDER BY updated_at DESC, id DESC LIMIT 1
         ) v ON true
         LEFT JOIN cms.page_orders o ON o.page_id=p.id AND o.tenant=p.tenant
           AND o.site_id=p.site_id AND o.locale=$3
        WHERE p.tenant=$1 AND p.site_id=$2::uuid
          AND v.version_parent_page_id IS NOT DISTINCT FROM $4::uuid`,
      [tenantId, siteId, locale, parentPage],
    );

    const stored = new Map(level.rows.map((row) => [row.id, row.position]));

    const changes = orderedIds.flatMap((id, position) =>
      stored.get(id) === position ? [] : [{ id, position }],
    );

    if (
      stored.size !== orderedIds.length ||
      (changes.length > 0 &&
        orderedIds.some(
          (id, index) => stored.get(id) !== input.pages[index]?.position,
        ))
    ) {
      await client.query("ROLLBACK");

      return { ok: false, reason: "level_mismatch" };
    }

    if (changes.length > 0) {
      await client.query(
        `INSERT INTO cms.page_orders (tenant, site_id, locale, page_id, position, updated_at, created_at)
         SELECT $1, $2::uuid, $3, t.page_id, t.position, now(), now()
           FROM unnest($4::uuid[], $5::numeric[]) AS t(page_id, position)
         ON CONFLICT (tenant, site_id, locale, page_id)
         DO UPDATE SET position = EXCLUDED.position, updated_at = now()`,
        [
          tenantId,
          siteId,
          locale,
          changes.map((row) => row.id),
          changes.map((row) => row.position),
        ],
      );
    }

    await client.query("COMMIT");

    const positions: Record<string, number> = {};

    for (const [index, pageId] of orderedIds.entries()) {
      positions[pageId] = index;
    }

    return { ok: true, positions };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);

    if (isLockTimeout(error)) {
      return { ok: false, reason: "busy" };
    }

    throw error;
  } finally {
    client.release();
  }
}

async function findOne(
  payload: PayloadStore,
  collection: CollectionSlug,
  where: Where,
): Promise<ServiceDocument | null> {
  const { docs } = await payload.find({
    collection,
    context: serviceContext(),
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where,
  });

  const [first] = docs;

  return first ? payloadDocumentSchema.parse(first) : null;
}

export type EditedDocument = {
  readonly collection: string;
  readonly id: number | string;
};

const LEFT_EDITOR = "left-editor:";
const LEFT_EDITOR_KEPT_MS = budgetLimit("save.departureMinutes") * 60_000;

function leftEditorKey(
  user: NonNullable<PayloadRequest["user"]>,
  { collection, id }: EditedDocument,
  { page, order }: EditorCall,
): string {
  editorOrder.parse(order);

  return editorKey.parse(
    `${LEFT_EDITOR}${[user.id, collection, id, page].join(":")}`,
  );
}

const departureOrder = z
  .object({ open: z.literal(false).optional(), order: z.number() })
  .transform((note) => note.order);

async function recordEditorCall(
  req: PayloadRequest,
  key: string,
  call: EditorCall,
  open: boolean,
): Promise<number | null> {
  const { rows } = await req.payload.db.pool.query<{ data: unknown }>(
    `INSERT INTO cms.payload_kv AS stored (key, data) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE
       SET data = CASE WHEN stored.data->'order' < EXCLUDED.data->'order'
                       THEN EXCLUDED.data ELSE stored.data END
     RETURNING data`,
    [key, { at: Date.now(), order: call.order, open }],
  );

  return departureOrder.safeParse(rows[0]?.data).data ?? null;
}

export async function ensurePrincipalLink(
  payload: PayloadStore,
  login: { userId: string; email: string | null },
): Promise<PrincipalLinkRow> {
  z.string().max(SERVICE_LIMITS.email).nullish().parse(login.email);
  const where: Where = { id: { equals: login.userId } };
  const email = login.email ?? null;
  const found = await findOne(payload, PRINCIPAL_LINKS_SLUG, where);
  let row = found ? principalLinkRowSchema.parse(found) : null;

  if (!row) {
    try {
      const created = await payload.create({
        collection: PRINCIPAL_LINKS_SLUG,
        context: serviceContext(),
        data: { id: login.userId, email },
        depth: 0,
        overrideAccess: true,
      });

      row = principalLinkRowSchema.parse(created);
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      const retryFound = await findOne(payload, PRINCIPAL_LINKS_SLUG, where);
      row = retryFound ? principalLinkRowSchema.parse(retryFound) : null;

      if (!row) {
        throw error;
      }
    }
  }

  if ((row.email ?? null) !== email) {
    const updated = await payload.update({
      id: row.id,
      collection: PRINCIPAL_LINKS_SLUG,
      context: serviceContext(),
      data: { email },
      depth: 0,
      overrideAccess: true,
    });

    row = principalLinkRowSchema.parse(updated);
  }

  return row;
}

async function createOwnedRow(
  payload: PayloadStore,
  collection: CollectionSlug,
  input: JsonBodyObject & { id: string; tenant: string },
): Promise<ServiceDocument> {
  const data = {
    ...input,
    id: input.id.toLowerCase(),
    tenant: input.tenant.toLowerCase(),
  };

  const where: Where = { id: { equals: data.id } };

  const owned = (row: ServiceDocument | null): ServiceDocument | null => {
    if (
      row &&
      (isString(row.tenant) ? row.tenant.toLowerCase() : "") !== data.tenant
    ) {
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
    const created = await payload.create({
      collection,
      context: serviceContext(),
      data,
      depth: 0,
      overrideAccess: true,
    });

    return payloadDocumentSchema.parse(created);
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
): Promise<ServiceDocument> {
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
): Promise<ServiceDocument> {
  const text = z.string().max(budgetLimit("picture.textCharacters"));
  text.parse(media.alt);
  text.nullish().parse(media.credit);
  text.nullish().parse(media.folder);
  await createOwnedRow(payload, "media", {
    id: media.id,
    tenant: media.tenantId,
    alt: media.alt,
    credit: media.credit ?? null,
    folder: media.folder ?? null,
  });

  const id = media.id.toLowerCase();
  const row = await findOne(payload, "media", { id: { equals: id } });

  if (!row || row.id !== id || row.tenant !== media.tenantId.toLowerCase()) {
    throw new Error("The library could not confirm the image.");
  }

  return row;
}

function isNotFound(cause: unknown): boolean {
  if (!isObjectValue(cause)) {
    return false;
  }

  return (
    ("status" in cause && cause.status === 404) ||
    ("name" in cause && cause.name === "NotFound")
  );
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

  if ((isString(row.tenant) ? row.tenant.toLowerCase() : "") !== tenant) {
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

export async function readSitePresentation(
  payload: PayloadStore,
  siteId: string,
) {
  return await findOne(payload, "site-presentations", {
    id: { equals: siteId },
  });
}

export async function readReferenceTargets(
  req: PayloadRequest,
  tenant: string,
  collection:
    | "site-presentations"
    | "media"
    | "pages"
    | "forms"
    | "library-folders",
  ids: readonly string[],
) {
  if (!isServicePortRequest(req)) {
    throw new Error(
      "The reference guard reads as the service only for a request the service port made.",
    );
  }

  referenceIds.parse(ids);

  const { docs } = await req.payload.find({
    collection,
    context: req.context,
    depth: 0,
    limit: 0,
    pagination: false,
    req,
    overrideAccess: true,
    select:
      collection === "site-presentations" || collection === "media"
        ? { tenant: true }
        : { tenant: true, site: true },
    where: { and: [{ tenant: { equals: tenant } }, { id: { in: [...ids] } }] },
  });

  return docs;
}

async function serviceMatches(
  req: PayloadRequest,
  options: {
    collection: "pages" | "navigation";
    where: Where;
    draft?: boolean;
  },
) {
  if (!isServicePortRequest(req)) {
    throw new Error(
      "The service port reads as the service only for a request it made.",
    );
  }

  const { docs } = await req.payload.find({
    ...options,
    context: req.context,
    depth: 0,
    limit: SERVICE_LIMITS.matches,
    overrideAccess: true,
    pagination: false,
    req,
  });

  return docs.map((doc) => payloadDocumentSchema.parse(doc));
}

export async function readPagesToPlace(
  req: PayloadRequest,
  where: Where,
  draft: boolean,
) {
  z.int()
    .max(SERVICE_LIMITS.filterBytes)
    .parse(Buffer.byteLength(JSON.stringify(where)));

  return await serviceMatches(req, { collection: "pages", where, draft });
}

export async function readMenuForPurpose(
  req: PayloadRequest,
  menu: { tenant: string; site: string; purpose: "primary" | "footer" },
) {
  const { tenant, site, purpose } = menu;
  menuPurpose.parse(purpose);

  return await serviceMatches(req, {
    collection: "navigation",
    where: {
      and: [
        { tenant: { equals: tenant } },
        { site: { equals: site } },
        { purpose: { equals: purpose } },
      ],
    },
  });
}

type PublishPayloadStore = PayloadStore &
  Pick<BasePayload, "findVersionByID" | "findVersions">;

export type ReadPublishDocumentsInput = {
  tenantId: string;
  siteId: string;
  page?: {
    docId: string;
    versionId: string;
    versionUpdatedAt?: string | null;
  } | null;
  navigation?: { docId: string; updatedAt: string } | null;
  verifySourceLock?: boolean;
};

export type PgQueryPool = {
  query: (
    sql: string,
    params: readonly (string | number | boolean | null)[],
  ) => Promise<{ rows: readonly JsonBodyObject[] }>;
};

function isPgQueryPool(value: unknown): value is PgQueryPool {
  return (
    typeof value === "object" &&
    value !== null &&
    "query" in value &&
    typeof value.query === "function"
  );
}

function readPayloadPgPool(payload: PublishPayloadStore): PgQueryPool | null {
  if (!("db" in payload) || !isObjectValue(payload.db)) {
    return null;
  }

  if (!("pool" in payload.db)) {
    return null;
  }

  return isPgQueryPool(payload.db.pool) ? payload.db.pool : null;
}

export async function readStarterContracts(payload: BasePayload) {
  const pool = readPayloadPgPool(payload);

  try {
    const result = await pool?.query(
      `select
         exists (
           select from pg_catalog.pg_proc
           where oid = to_regprocedure('public.web_studio_missionary_subject(uuid,uuid)')
             and has_function_privilege('authenticated', oid, 'EXECUTE')
             and pg_get_function_arguments(oid) = 'p_tenant_id uuid, p_missionary_id uuid'
             and pg_get_function_result(oid) = 'TABLE(id uuid, public_name text, security_level text, security_level_source text)'
         ) as missionary,
         exists (
           select from pg_catalog.pg_proc
           where oid = to_regprocedure('public.web_studio_fund_subject(uuid,uuid)')
             and has_function_privilege('authenticated', oid, 'EXECUTE')
             and pg_get_function_arguments(oid) = 'p_tenant_id uuid, p_fund_id uuid'
             and pg_get_function_result(oid) = 'TABLE(id uuid, public_name text, public_description text, is_active boolean, missionary_id uuid, worker_security_level text, worker_security_level_source text)'
         ) as project`,
      [],
    );

    return z
      .object({ missionary: z.boolean(), project: z.boolean() })
      .parse(result?.rows[0]);
  } catch {
    return { missionary: false, project: false };
  }
}

export type WriteSession = {
  db: {
    execute: (query: ReturnType<typeof sql>) => Promise<{
      rows: readonly JsonBodyObject[];
      rowCount?: number | null;
    }>;
  };
};

function isWriteSession(value: unknown): value is WriteSession {
  return (
    isObjectValue(value) &&
    "db" in value &&
    isObjectValue(value.db) &&
    "execute" in value.db &&
    isCallable(value.db.execute)
  );
}

const NEWEST_SAVE = {
  pages: {
    lock: (id: string, scope: ReturnType<typeof sql>) =>
      sql`select id from cms.pages where id = ${id} and ${scope} for no key update`,
    read: (id: string) => sql`
      select (extract(epoch from coalesce(v.version_updated_at, p.updated_at)) * 1000)::float8 as saved_at
        from cms.pages as p
        left join lateral (
          select version_updated_at
            from cms._pages_v
           where parent_id = p.id and latest = true
           order by updated_at desc
           limit 1
        ) as v on true
       where p.id = ${id}`,
  },
  forms: {
    lock: (id: string, scope: ReturnType<typeof sql>) =>
      sql`select id from cms.forms where id = ${id} and ${scope} for no key update`,
    read: (id: string) => sql`
      select (extract(epoch from updated_at) * 1000)::float8 as saved_at
        from cms.forms
       where id = ${id}`,
  },
  navigation: {
    lock: (id: string, scope: ReturnType<typeof sql>) =>
      sql`select id from cms.navigation where id = ${id} and ${scope} for no key update`,
    read: (id: string) => sql`
      select (extract(epoch from updated_at) * 1000)::float8 as saved_at
        from cms.navigation
       where id = ${id}`,
  },
  media: {
    lock: (id: string, scope: ReturnType<typeof sql>) =>
      sql`select id from cms.media where id = ${id} and ${scope} for no key update`,
    read: (id: string) => sql`
      select (extract(epoch from updated_at) * 1000)::float8 as saved_at
        from cms.media
       where id = ${id}`,
  },
} as const;

async function saveTransaction(req: PayloadRequest): Promise<WriteSession> {
  const transactionId = await req.transactionID;

  const session: unknown =
    transactionId === undefined || transactionId === null
      ? null
      : req.payload.db.sessions?.[String(transactionId)];

  if (!isWriteSession(session)) {
    throw new Error("A document save runs inside its own transaction.");
  }

  return session;
}

export async function lockMenuCreation(
  req: PayloadRequest,
  tenant: string,
  site: string,
  purpose: string,
) {
  menuPurpose.parse(purpose);
  const { db } = await saveTransaction(req);
  const scope = `menu:${tenant}:${site}:en:${purpose}`;
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${scope}::text,0))`,
  );
}

export async function lockWebsiteForm(
  req: PayloadRequest,
  id: string,
  tenant: string,
  site: string,
  placing: boolean,
) {
  const { db } = await saveTransaction(req);

  const { rows } = await db.execute(sql`
    select purpose_locked as locked from cms.forms
      where id=${id} and tenant=${tenant} and site_id=${site} and locale='en'
      for no key update`);

  const state = rows[0];

  if (!state) {
    return null;
  }

  if (placing && state.locked !== true) {
    await db.execute(
      sql`update cms.forms set purpose_locked=true where id=${id} and tenant=${tenant} and site_id=${site}`,
    );
  }

  return { locked: state.locked === true };
}

export type SaveCommand = {
  tenant: string;
  key: string;
  actor: string;
  operation: "create" | "update" | "restore";
  collection: SaveCheckedCollection;
  digest: string;
};

const receiptSchema = z.object({
  actor: z.string(),
  digest: z.string(),
  id: z.string(),
  savedAt: z.coerce.date().transform((date) => date.toISOString()),
});

export async function lockSaveReceipt(
  req: PayloadRequest,
  { tenant, key }: SaveCommand,
) {
  receiptKey.parse(key);
  const { db } = await saveTransaction(req);

  const lock = await db.execute(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`${tenant}:${key}`}, 0)) as acquired`,
  );

  if (lock.rows[0]?.acquired !== true) {
    return "busy";
  }

  const { rows } = await db.execute(sql`
    select actor, content_digest as digest, document_id as id, saved_at as "savedAt"
      from cms.save_receipts
     where tenant = ${tenant} and locale = 'en' and save_key = ${key}`);

  return rows.length ? receiptSchema.parse(rows[0]) : null;
}

export async function insertSaveReceipt(
  req: PayloadRequest,
  command: SaveCommand,
  id: string,
  savedAt: string,
) {
  receiptKey.parse(command.key);
  digestText.parse(command.digest);
  const { db } = await saveTransaction(req);
  const { tenant, key, actor, operation, collection, digest } = command;

  const { rows } = await db.execute(sql`
    insert into cms.save_receipts (tenant, locale, save_key, actor, operation, collection, document_id, content_digest, saved_at)
    values (${tenant}, 'en', ${key}, ${actor}, ${operation}, ${collection}, ${id}, ${digest}, ${savedAt})
    on conflict do nothing returning save_key`);

  if (rows.length !== 1) {
    throw new Error("Could not record the document save.");
  }
}

export type FolderReceiptCommand = {
  tenant: string;
  key: string;
  actor: string;
  operation: "create" | "update";
  collection: "library-folders" | "library-placements";
  documentId: string;
  digest: string;
  savedAt: string;
  result: JsonBodyObject;
};

const folderReceiptSchema = z.object({
  actor: z.string(),
  digest: z.string(),
  id: z.string(),
  savedAt: z.coerce.date().transform((date) => date.toISOString()),
  result: z.json().nullable(),
});

export async function lockFolderReceipt(
  req: PayloadRequest,
  { tenant, key }: { tenant: string; key: string },
) {
  receiptKey.parse(key);
  const { db } = await saveTransaction(req);

  const lock = await db.execute(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`${tenant}:${key}`}, 0)) as acquired`,
  );

  if (lock.rows[0]?.acquired !== true) {
    return "busy" as const;
  }

  const { rows } = await db.execute(sql`
    select actor, content_digest as digest, document_id as id, saved_at as "savedAt", result
      from cms.save_receipts
     where tenant = ${tenant} and locale = 'en' and save_key = ${key}`);

  return rows.length ? folderReceiptSchema.parse(rows[0]) : null;
}

export async function insertFolderReceipt(
  req: PayloadRequest,
  command: FolderReceiptCommand,
) {
  receiptKey.parse(command.key);
  digestText.parse(command.digest);
  const encoded = JSON.stringify(command.result);
  z.int().max(SERVICE_LIMITS.receiptBytes).parse(Buffer.byteLength(encoded));
  const { db } = await saveTransaction(req);

  const {
    tenant,
    key,
    actor,
    operation,
    collection,
    documentId,
    digest,
    savedAt,
  } = command;

  const { rows } = await db.execute(sql`
    insert into cms.save_receipts (tenant, locale, save_key, actor, operation, collection, document_id, content_digest, saved_at, result)
    values (${tenant}, 'en', ${key}, ${actor}, ${operation}, ${collection}, ${documentId}, ${digest}, ${savedAt}, ${encoded}::jsonb)
    on conflict do nothing returning save_key`);

  if (rows.length !== 1) {
    throw new Error("Could not record the folder change receipt.");
  }
}

export async function lockFolderTree(
  req: PayloadRequest,
  scope: { tenant: string; site: string },
  mode: "read" | "write" = "write",
) {
  const { db } = await saveTransaction(req);
  const key = sql`hashtextextended('library_folders:' || ${scope.tenant}::text || ':' || ${scope.site}::text, 0)`;

  await db.execute(
    mode === "read"
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );

  const { rows } = await db.execute(sql`
    select id from cms.library_folder_audit
    where tenant = ${scope.tenant} and site_id = ${scope.site} and locale = 'en' and position is not null
    order by position desc limit 1`);

  return rows.length ? z.guid().parse(rows[0]?.id) : scope.site;
}

export type FolderAuditEntry = {
  tenant: string;
  site: string;
  actor: string;
  commandKey: string;
  action: "create" | "rename" | "move_folder" | "move_items" | "remove";
  folderId: string | null;
  fromParentId: string | null;
  toParentId: string | null;
  itemCount: number;
  childFolderCount: number;
  consequenceDigest: string | null;
  revision: number | null;
};

export async function insertFolderAudit(
  req: PayloadRequest,
  entry: FolderAuditEntry,
) {
  receiptKey.parse(entry.commandKey);
  digestText.nullable().parse(entry.consequenceDigest);
  const { db } = await saveTransaction(req);

  await db.execute(sql`
    insert into cms.library_folder_audit (
      tenant, site_id, locale, actor, command_key, action,
      folder_id, from_parent_id, to_parent_id,
      item_count, child_folder_count, consequence_digest, revision
    ) values (
      ${entry.tenant}, ${entry.site}, 'en', ${entry.actor}, ${entry.commandKey}, ${entry.action},
      ${entry.folderId}, ${entry.fromParentId}, ${entry.toParentId},
      ${entry.itemCount}, ${entry.childFolderCount}, ${entry.consequenceDigest}, ${entry.revision}
    )`);
}

type FolderRowsScope = { tenant: string; site: string };

function isForeignKeyViolation(cause: unknown): boolean {
  return errorText(cause).includes("code:23503");
}

async function countChangedRows(
  req: PayloadRequest,
  statement: ReturnType<typeof sql>,
): Promise<number> {
  const { db } = await saveTransaction(req);

  try {
    const { rowCount } = await db.execute(statement);

    return rowCount ?? 0;
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return 0;
    }

    throw error;
  }
}

export async function placePages(
  req: PayloadRequest,
  {
    tenant,
    site,
    pageIds,
    folderId,
  }: FolderRowsScope & {
    pageIds: readonly string[];
    folderId: string | null;
  },
): Promise<number> {
  placement.parse(pageIds);
  const pages = sql`${sql.param([...pageIds])}::uuid[]`;

  return await countChangedRows(
    req,
    folderId === null
      ? sql`
        delete from cms.library_placements
         where tenant = ${tenant} and site_id = ${site} and locale = 'en'
           and page_id = any(${pages})`
      : sql`
        insert into cms.library_placements as placed (tenant, site_id, locale, page_id, folder_id)
        select ${tenant}, ${site}::uuid, 'en', page_id, ${folderId}::uuid
          from unnest(${pages}) as page_id
        on conflict (page_id) do update
           set folder_id = excluded.folder_id, updated_at = now()
         where placed.tenant = excluded.tenant
           and placed.site_id = excluded.site_id
           and placed.locale = excluded.locale`,
  );
}

type FolderContentsMove = FolderRowsScope & {
  folderId: string;
  destinationId: string | null;
};

export async function moveFolderPages(
  req: PayloadRequest,
  { tenant, site, folderId, destinationId }: FolderContentsMove,
): Promise<number> {
  return await countChangedRows(
    req,
    destinationId === null
      ? sql`
        delete from cms.library_placements
         where tenant = ${tenant} and site_id = ${site} and locale = 'en'
           and folder_id = ${folderId}`
      : sql`
        update cms.library_placements
           set folder_id = ${destinationId}, updated_at = now()
         where tenant = ${tenant} and site_id = ${site} and locale = 'en'
           and folder_id = ${folderId}`,
  );
}

export async function releaseFolderName(
  req: PayloadRequest,
  { tenant, site, folderId }: Omit<FolderContentsMove, "destinationId">,
): Promise<number> {
  return await countChangedRows(
    req,
    sql`
      update cms.library_folders
         set normalized_name = ' ' || id::text
       where tenant = ${tenant} and site_id = ${site} and locale = 'en'
         and id = ${folderId}`,
  );
}

export async function liftSubfolders(
  req: PayloadRequest,
  { tenant, site, folderId, destinationId }: FolderContentsMove,
): Promise<number> {
  return await countChangedRows(
    req,
    sql`
      update cms.library_folders
         set parent_id = ${destinationId}::uuid,
             revision = revision + 1,
             updated_at = now()
       where tenant = ${tenant} and site_id = ${site} and locale = 'en'
         and parent_id = ${folderId}`,
  );
}

const folderLookupRowSchema = z.object({
  id: z.string(),
  site_id: z.string(),
});

const placementPageIdRowSchema = z.object({
  page_id: z.string(),
});

export type FolderPlacementFilterLookup =
  | { kind: "missing" }
  | { kind: "folder"; siteId: string; pageIds: string[] }
  | { kind: "unfiled"; siteId: string | null; filedPageIds: string[] };

export async function readFolderPlacementPageIds(
  req: PayloadRequest,
  input: {
    tenant: string;
    site: string | null;
    folderId: string;
  },
): Promise<FolderPlacementFilterLookup> {
  const pool = readPayloadPgPool(req.payload);

  if (!pool) {
    return { kind: "missing" };
  }

  if (input.site !== null) {
    const siteCheck = await pool.query(
      "select id from cms.site_presentations where id = $1 and tenant = $2 limit 1",
      [input.site, input.tenant],
    );

    if (siteCheck.rows.length === 0) {
      return { kind: "missing" };
    }
  }

  if (input.folderId === "unfiled") {
    const result =
      input.site === null
        ? await pool.query(
            "select page_id from cms.library_placements where tenant = $1 and locale = 'en'",
            [input.tenant],
          )
        : await pool.query(
            "select page_id from cms.library_placements where tenant = $1 and site_id = $2 and locale = 'en'",
            [input.tenant, input.site],
          );

    return {
      kind: "unfiled",
      siteId: input.site,
      filedPageIds: result.rows.map(
        (row) => placementPageIdRowSchema.parse(row).page_id,
      ),
    };
  }

  const folderCheck =
    input.site === null
      ? await pool.query(
          "select id, site_id from cms.library_folders where id = $1 and tenant = $2 and locale = 'en' limit 1",
          [input.folderId, input.tenant],
        )
      : await pool.query(
          "select id, site_id from cms.library_folders where id = $1 and tenant = $2 and site_id = $3 and locale = 'en' limit 1",
          [input.folderId, input.tenant, input.site],
        );

  const folderRow = folderCheck.rows[0];

  if (!folderRow) {
    return { kind: "missing" };
  }

  const { site_id: siteId } = folderLookupRowSchema.parse(folderRow);

  const placements = await pool.query(
    "select page_id from cms.library_placements where tenant = $1 and site_id = $2 and locale = 'en' and folder_id = $3",
    [input.tenant, siteId, input.folderId],
  );

  return {
    kind: "folder",
    siteId,
    pageIds: placements.rows.map(
      (row) => placementPageIdRowSchema.parse(row).page_id,
    ),
  };
}

const placementRows = z.array(
  z.object({
    id: z.string(),
    parent: z.string().nullable(),
    title: z.string(),
    slug: z.string(),
    family: z.string(),
  }),
);

async function lockEditingRows(
  db: WriteSession["db"],
  { collection, id }: EditedDraft,
) {
  await db.execute(sql`
    select l.id from cms.payload_locked_documents l
    join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
    where d.${LOCK_COLUMN[collection]}=${id}
    order by l.id for update of l`);
}

export async function lockPageTree(
  req: PayloadRequest,
  scope:
    | { site: string; tenant: string; parent: string | null; id: string | null }
    | { page: string; tenant: string | null },
) {
  const { db } = await saveTransaction(req);
  let site: string;
  let tenant: string;

  if ("page" in scope) {
    const found = await db.execute(sql`
      select site_id, tenant from cms.pages where id = ${scope.page}
        and (${scope.tenant}::text is null or tenant = ${scope.tenant})`);

    const row = found.rows[0];

    if (!row || !isString(row.site_id) || !isString(row.tenant)) {
      return [];
    }

    site = row.site_id;
    tenant = row.tenant;
    await lockEditingRows(db, { collection: "pages", id: scope.page });
  } else {
    ({ site, tenant } = scope);
  }

  const parent = "parent" in scope ? scope.parent : null;
  const documentId = "page" in scope ? scope.page : scope.id;

  try {
    await db.execute(sql`
      with previous as materialized (select current_setting('lock_timeout') as value),
           bounded as materialized (select value,set_config('lock_timeout','5s',true) from previous),
           locked as materialized (
             select value,pg_advisory_xact_lock(hashtextextended('page_tree:' || ${site}::text,0)) from bounded
           )
      select set_config('lock_timeout',locked.value,true)
        from locked left join lateral (
          select id from cms.pages where tenant=${tenant} and site_id=${site} and id=${documentId}
            and locked.value is not null for no key update
        ) as document on true`);
  } catch (error) {
    const timeout = z.object({ code: z.literal("55P03") });

    if (
      timeout.safeParse(error).success ||
      timeout.safeParse(error instanceof Error ? error.cause : null).success
    ) {
      throw new APIError(
        "Somebody else is changing the page structure. Your text is still here. Try again.",
        503,
        undefined,
        true,
      );
    }

    throw error;
  }

  const result = await db.execute(sql`
    select p.id,p.parent_page_id as parent,coalesce(v.version_title,p.title,'Page') as title,coalesce(p.slug,'') as slug,
           coalesce(case when p.id=${parent} then v.version_family::text end,p.family::text,'standard') as family
      from cms.pages p
      left join lateral (
        select version_title,version_family from cms._pages_v
         where parent_id=p.id and latest and version_tenant=p.tenant and version_site_id=p.site_id
         order by updated_at desc,id desc limit 1
      ) v on true
     where p.site_id = ${site} and p.tenant = ${tenant}`);

  return placementRows.parse(result.rows);
}

async function lockSavedDocument(
  req: PayloadRequest,
  collection: SaveCheckedCollection,
  id: string,
): Promise<WriteSession["db"] | null> {
  const actor = readEditingActor(req);

  if (!actor) {
    return null;
  }

  const { db } = await saveTransaction(req);

  const scope =
    collection === "media" || actor.siteId === undefined
      ? sql`tenant = ${actor.tenantId}`
      : sql`tenant = ${actor.tenantId} and site_id = ${actor.siteId}`;

  const locked = await db.execute(NEWEST_SAVE[collection].lock(id, scope));

  return locked.rows.length === 1 ? db : null;
}

export async function lockNewestSave(
  req: PayloadRequest,
  collection: SaveCheckedCollection,
  id: string,
): Promise<number | null> {
  const db = await lockSavedDocument(req, collection, id);

  if (!db) {
    return null;
  }

  const { rows } = await db.execute(NEWEST_SAVE[collection].read(id));
  const savedAt = rows[0]?.saved_at;

  return isNumber(savedAt) ? savedAt : null;
}

const lockedPageSaveSchema = z.object({
  saved_at: z.number(),
  slug: z.string(),
  parent_page_id: z.string().nullable(),
});

export async function lockNewestPageSave(
  req: PayloadRequest,
  id: string,
): Promise<{
  savedAt: number;
  slug: string;
  parentPage: string | null;
} | null> {
  const db = await lockSavedDocument(req, "pages", id);

  if (!db) {
    return null;
  }

  const { rows } = await db.execute(sql`
    select (extract(epoch from coalesce(v.version_updated_at, p.updated_at)) * 1000)::float8 as saved_at,
           coalesce(p.slug, '') as slug,
           p.parent_page_id
      from cms.pages as p
      left join lateral (
        select version_updated_at
          from cms._pages_v
         where parent_id = p.id and latest = true
         order by updated_at desc
         limit 1
      ) as v on true
     where p.id = ${id}`);

  const parsed = lockedPageSaveSchema.safeParse(rows[0]);

  return parsed.success
    ? {
        savedAt: parsed.data.saved_at,
        slug: parsed.data.slug,
        parentPage: parsed.data.parent_page_id,
      }
    : null;
}

type EditedDraft = { collection: SaveCheckedCollection; id: string };

type LockedDraft = EditedDraft & { collection: "pages" | "navigation" };

const keepsTurns = (document: EditedDraft): document is LockedDraft =>
  document.collection === "pages" || document.collection === "navigation";

const LOCK_COLUMN = {
  forms: sql`forms_id`,
  media: sql`media_id`,
  navigation: sql`navigation_id`,
  pages: sql`pages_id`,
};

const EDITING_SECONDS = budgetLimit("save.editLockSeconds");

const leaseKey = ({ collection, id }: EditedDraft) =>
  `studio-lease:${collection}:${id}`;

const leaseSchema = z.object({
  lock: z.guid(),
  actor: z.guid(),
  session: z.guid().nullable(),
  generation: z.int().nonnegative(),
  until: z.number(),
});

type Lease = z.infer<typeof leaseSchema>;

export async function lockEditorDeparture(
  req: PayloadRequest,
  document: EditedDocument,
  call: EditorCall,
  leaving: boolean,
): Promise<number | null> {
  if (!req.user) {
    return null;
  }

  const key = leftEditorKey(req.user, document, call);

  if (leaving) {
    const now = Date.now();
    await req.payload.db.pool.query(
      `DELETE FROM cms.payload_kv
        WHERE key LIKE $1 AND data->'at' < to_jsonb($2::bigint)`,
      [`${LEFT_EDITOR}%`, now - LEFT_EDITOR_KEPT_MS],
    );
    await recordEditorCall(req, key, call, false);
  }

  const lockedDeparture: unknown = await req.payload.db.updateOne({
    collection: "payload-kv",
    req,
    where: { key: { equals: key } },
    data: { key },
    options: { atomic: true },
  });

  const note = isJsonBodyRecord(lockedDeparture) ? lockedDeparture.data : null;

  const departure = departureOrder.safeParse(note).data ?? null;
  const { collection, id } = document;

  if (
    departure !== null &&
    (collection === "pages" || collection === "navigation")
  ) {
    const { db } = await saveTransaction(req);
    const target = { collection, id: String(id) } as const;
    await lockEditingRows(db, target);
    const lease = leaseKey(target);

    const { rows } = await db.execute(
      sql`select data from cms.payload_kv where key=${lease} for update`,
    );

    const held = leaseSchema.nullish().parse(rows[0]?.data);

    if (held && held.actor !== req.user.id) {
      return departure;
    }

    if (
      held?.session &&
      held.session !== call.page &&
      held.until > Date.now()
    ) {
      return null;
    }

    if (held && (leaving ? departure === call.order : departure > call.order)) {
      await db.execute(sql`delete from cms.payload_kv where key=${lease}`);
    }
  }

  return departure;
}

export async function hasEditorLeftSince(
  req: PayloadRequest,
  document: EditedDocument,
  call: EditorCall,
  phase: "start" | "finish",
): Promise<boolean> {
  if (!req.user) {
    return false;
  }

  const key = leftEditorKey(req.user, document, call);

  const left =
    phase === "start"
      ? await recordEditorCall(req, key, call, true)
      : departureOrder.safeParse(await req.payload.kv.get(key)).data;

  const departed = isNumber(left) && left > call.order;
  const { collection, id } = document;

  if (
    !departed &&
    phase === "finish" &&
    (collection === "pages" || collection === "navigation")
  ) {
    const lease = leaseKey({ collection, id: String(id) });
    await req.payload.db.pool.query(
      `insert into cms.payload_kv as stored(key,data)
       select $1,jsonb_build_object('actor',$2::uuid,'lock',l.id,'session',$3::uuid,'generation',0,'until',$4::bigint)
       from cms.payload_locked_documents l
       join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
       join cms.payload_locked_documents_rels u on u.parent_id=l.id and u.path='user'
       where (case when $5='pages' then d.pages_id else d.navigation_id end)=$6 and u.principal_links_id=$2
       order by l.updated_at desc limit 1
       on conflict(key) do update set data=case
         when stored.data->'until'<to_jsonb($7::bigint)
         then excluded.data
         when stored.data->'session'=excluded.data->'session' and stored.data->'actor'=excluded.data->'actor'
         then stored.data || jsonb_build_object('lock',excluded.data->'lock','until',excluded.data->'until')
         else stored.data end`,
      [
        lease,
        req.user.id,
        call.page,
        Date.now() + EDITING_SECONDS * 1000,
        collection,
        id,
        Date.now(),
      ],
    );
  }

  return departed;
}

export async function readEditorGeneration(
  req: PayloadRequest,
  document: LockedDraft,
  lock: string,
) {
  const lease = leaseSchema
    .nullish()
    .parse(await req.payload.kv.get(leaseKey(document)));

  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);

  return {
    editorGeneration: lease?.lock === lock ? lease.generation : 0,
    anotherTab: Boolean(
      call &&
      lease?.lock === lock &&
      lease.until > Date.now() &&
      lease.actor === req.user?.id &&
      lease.session &&
      lease.session !== call.page,
    ),
  };
}

const editingRow = z.object({
  saved_at: z.number(),
  holder: z.guid().nullable(),
  held_at: z.number().nullable(),
  holder_email: z.string().nullable(),
  lease: leaseSchema.nullable(),
  actor_email: z.string().nullable(),
});

async function editingNow(
  db: WriteSession["db"],
  req: PayloadRequest,
  { collection, id }: EditedDraft,
): Promise<Editing | null> {
  const { rows } = await db.execute(sql`
    select s.saved_at, l.holder, l.held_at, h.email as holder_email, k.data as lease, a.email as actor_email
    from (${NEWEST_SAVE[collection].read(id)}) s
    left join lateral (
      select u.principal_links_id as holder, (extract(epoch from l.updated_at)*1000)::float8 as held_at
      from cms.payload_locked_documents l
      join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
      join cms.payload_locked_documents_rels u on u.parent_id=l.id and u.path='user'
      where d.${LOCK_COLUMN[collection]}=${id}
        and l.updated_at > clock_timestamp()-make_interval(secs=>${EDITING_SECONDS})
      order by l.updated_at desc,l.id limit 1
    ) l on true
    left join cms.principal_links h on h.id=l.holder
    left join cms.payload_kv k on k.key=${leaseKey({ collection, id })}
    left join cms.principal_links a on a.id=(k.data->>'actor')::uuid`);

  if (!rows[0]) {
    return null;
  }

  const { lease, ...row } = editingRow.parse(rows[0]);
  const turn = lease?.session && lease.until > Date.now() ? lease : null;
  const here = readEditorCall(req.headers, EDITOR_CALL_HEADER)?.page;

  const editors = [
    ...(turn
      ? [
          {
            at: turn.until - EDITING_SECONDS * 1000,
            email: row.actor_email,
            id: turn.actor,
          },
        ]
      : []),
    ...(row.holder && row.held_at !== null
      ? [{ at: row.held_at, email: row.holder_email, id: row.holder }]
      : []),
  ];

  const other = editors.find((editor) => editor.id !== req.user?.id);
  const shown = other ?? editors[0];
  let state: Editing["state"] = "nobody";

  if (other) {
    state = "another";
  } else if (shown) {
    state = turn && turn.session !== here ? "another_tab" : "mine";
  }

  return {
    state,
    holder: shown?.id ?? null,
    email: shown?.email ?? null,
    generation: lease?.generation ?? 0,
    lastActivity: shown ? new Date(shown.at).toISOString() : null,
    savedAt: new Date(row.saved_at).toISOString(),
  };
}

export async function readEditing(
  req: PayloadRequest,
  document: EditedDraft,
): Promise<Editing | null> {
  return await editingNow(req.payload.db.drizzle, req, document);
}

async function activeLease(db: WriteSession["db"], document: LockedDraft) {
  const result = await db.execute(sql`
    select l.id, u.principal_links_id as holder, k.data
    from cms.payload_locked_documents l
    join cms.payload_locked_documents_rels d on d.parent_id=l.id and d.path='document'
    join cms.payload_locked_documents_rels u on u.parent_id=l.id and u.path='user'
    left join cms.payload_kv k on k.key=${leaseKey(document)}
    where ${document.collection === "pages" ? sql`d.pages_id` : sql`d.navigation_id`}=${document.id}
      and l.updated_at > clock_timestamp()-make_interval(secs=>${EDITING_SECONDS})
    limit 2`);

  if (result.rows.length > 1) {
    throw new APIError("Editing changed. Reload before continuing.", 409);
  }

  const row = result.rows[0];

  if (!row) {
    return null;
  }

  const previous = leaseSchema.nullish().parse(row.data);

  return {
    lock: row.id,
    holder: row.holder,
    previous,
    lease: previous?.lock === row.id ? previous : null,
  };
}

async function sealDraft(
  db: WriteSession["db"],
  actor: CmsActor,
  { collection, id }: EditedDraft,
  savedAt: string,
) {
  if (collection === "pages") {
    const sealed = await db.execute(sql`
      with current as (
        update cms._pages_v set autosave=false where version_tenant=${actor.tenantId} and parent_id=${id}
        and latest and version_updated_at=${savedAt}
        returning id
      ), checkpoint as (
        insert into cms.page_checkpoints(tenant,page_id,version_id,actor,cause)
        select ${actor.tenantId},${id},id,${actor.userId},'taken_over' from current on conflict do nothing
      )
      select id from current`);

    if (sealed.rows.length !== 1) {
      throw new APIError("The draft changed. Reload before taking over.", 409);
    }
  } else if (collection === "navigation") {
    await saveMenuSnapshot({ db }, actor, id, "taken_over");
  }
}

async function putLock(
  db: WriteSession["db"],
  { collection, id }: EditedDraft,
  { actor, lock, until }: Pick<Lease, "actor" | "lock" | "until">,
) {
  const at = new Date(until - EDITING_SECONDS * 1000).toISOString();
  await db.execute(sql`
    with kept as (
      insert into cms.payload_locked_documents(id,updated_at) values (${lock},${at})
      on conflict do nothing returning id
    ), held as (
      insert into cms.payload_locked_documents_rels(parent_id,path,principal_links_id)
      select id,'user',${actor}::uuid from kept
    )
    insert into cms.payload_locked_documents_rels(parent_id,path,${LOCK_COLUMN[collection]})
    select id,'document',${id}::uuid from kept`);
}

async function putLease(
  db: WriteSession["db"],
  document: LockedDraft,
  lease: Lease,
) {
  await db.execute(sql`
    insert into cms.payload_kv(key,data) values (${leaseKey(document)},${JSON.stringify(lease)}::jsonb)
    on conflict (key) do update set data=excluded.data`);
}

export async function takeOverEditing(
  req: PayloadRequest,
  document: EditedDraft,
  shown: Pick<Editing, "generation" | "holder" | "savedAt">,
): Promise<Editing> {
  const actor = readEditingActor(req);
  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);
  const { db } = await saveTransaction(req);
  await lockEditingRows(db, document);
  const isHere = await lockNewestSave(req, document.collection, document.id);
  const now = isHere === null ? null : await editingNow(db, req, document);

  if (
    !actor ||
    !call ||
    !now ||
    now.state === "mine" ||
    now.state === "nobody" ||
    now.holder !== shown.holder ||
    now.generation !== shown.generation ||
    now.savedAt !== shown.savedAt
  ) {
    throw new APIError("Editing changed. Check who is editing first.", 409);
  }

  await sealDraft(db, actor, document, now.savedAt);
  await db.execute(sql`
    delete from cms.payload_locked_documents where id in (
      select parent_id from cms.payload_locked_documents_rels
      where path='document' and ${LOCK_COLUMN[document.collection]}=${document.id}
    )`);

  const lease = {
    actor: actor.userId,
    generation: now.generation + 1,
    lock: crypto.randomUUID(),
    session: call.page,
    until: Date.now() + EDITING_SECONDS * 1000,
  };

  await putLock(db, document, lease);

  if (keepsTurns(document)) {
    await putLease(db, document, lease);
  }

  const taken = await editingNow(db, req, document);

  if (taken?.state !== "mine") {
    throw new Error("The takeover wasn't stored.");
  }

  return taken;
}

export async function transferEditorLease(
  req: PayloadRequest,
  document: LockedDraft,
  lock: string,
  holder: string,
) {
  const actor = readEditingActor(req);
  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);
  const { db } = await saveTransaction(req);
  await lockEditingRows(db, document);
  const savedAt = await lockNewestSave(req, document.collection, document.id);
  const current = await activeLease(db, document);

  if (
    !actor ||
    savedAt === null ||
    !current ||
    current.lock !== lock ||
    current.holder !== holder ||
    (req.payloadAPI === "REST" &&
      (!call ||
        readInstant(req.headers.get(WEB_STUDIO_LOADED_AT_HEADER)) !== savedAt ||
        req.headers.get(LOCK_GENERATION_HEADER) !==
          String(current.lease?.generation ?? 0))) ||
    (call &&
      current.lease?.session === call.page &&
      current.lease.actor === actor.userId)
  ) {
    throw new APIError("Editing changed. Reload before taking over.", 409);
  }

  await sealDraft(db, actor, document, new Date(savedAt).toISOString());

  const lease = leaseSchema.parse({
    lock,
    actor: actor.userId,
    session: call?.page ?? null,
    until: Date.now() + EDITING_SECONDS * 1000,
    generation: (current.previous?.generation ?? 0) + 1,
  });

  await putLease(db, document, lease);

  return lease.generation;
}

export async function checkEditorLease(
  req: PayloadRequest,
  document: LockedDraft,
  savedAt: number,
) {
  const { db } = await saveTransaction(req);

  const { rows } = await db.execute(
    sql`select data from cms.payload_kv where key=${leaseKey(document)} for update`,
  );

  const lease = leaseSchema.nullish().parse(rows[0]?.data);
  const call = readEditorCall(req.headers, EDITOR_CALL_HEADER);

  if (!lease?.session || lease.until <= Date.now()) {
    return;
  }

  if (lease.actor !== req.user?.id) {
    throw new Locked("Someone else is editing this document.");
  }

  if (
    lease.session !== call?.page ||
    (lease.generation > 0 &&
      req.headers.get(LOCK_GENERATION_HEADER) !== String(lease.generation))
  ) {
    const message =
      document.collection === "pages"
        ? PAGE_OPEN_IN_ANOTHER_TAB
        : EDITING_MOVED_MESSAGE;

    throw new APIError(message, 409, {
      ...document,
      code: EDITING_MOVED_CODE,
      loadedAt: req.headers.get(WEB_STUDIO_LOADED_AT_HEADER),
      savedAt: new Date(savedAt).toISOString(),
    });
  }

  await putLock(db, document, lease);
}

export async function protectPageDraft(
  req: PayloadRequest,
  actor: CmsActor,
  pageId: string,
  restoring: boolean,
) {
  await protectDraft(await saveTransaction(req), actor, pageId, restoring);
}

export async function recordPageCheckpoint(
  req: PayloadRequest,
  actor: CmsActor,
  pageId: string,
  restored: boolean,
) {
  return await recordPageSave(
    await saveTransaction(req),
    actor,
    pageId,
    restored,
  );
}

export async function markMenuConflict(
  payload: PublishPayloadStore,
  actor: CmsActor,
  menuId: string,
  savedAt: string,
) {
  const pool = readPayloadPgPool(payload);

  if (pool) {
    await pool.query(
      `with locked as (
      select id,site_id from cms.navigation where id=$1 and tenant=$2 and ($5::uuid is null or site_id=$5) for no key update
    )
    insert into cms.menu_checkpoints(tenant,site_id,menu_id,saved_at,actor,cause,snapshot)
    select c.tenant,c.site_id,c.menu_id,c.saved_at,$3,'conflict',c.snapshot from cms.menu_checkpoints c
    join locked n on n.id=c.menu_id and n.site_id=c.site_id
    where c.tenant=$2 and c.locale='en' and c.saved_at=$4 limit 1 on conflict do nothing`,
      [menuId, actor.tenantId, actor.userId, savedAt, actor.siteId ?? null],
    );
  }
}

export async function markPageConflict(
  payload: PublishPayloadStore,
  actor: CmsActor,
  pageId: string,
  savedAt: string,
) {
  const pool = readPayloadPgPool(payload);

  if (pool) {
    await markConflict(pool, actor, pageId, savedAt);
  }
}

export async function pageNeedsPruning(
  payload: PublishPayloadStore,
  scope: PageScope,
  protectedVersions?: ReadonlySet<string>,
) {
  protectionCount.parse(protectedVersions?.size ?? 0);
  const pool = readPayloadPgPool(payload);

  return pool ? await needsPruning(pool, scope, protectedVersions) : false;
}

export async function prunePageVersions(
  payload: PublishPayloadStore,
  scope: PageScope,
  protectedVersions: ReadonlySet<string>,
) {
  protectionCount.parse(protectedVersions.size);
  const pool = readPayloadPgPool(payload);

  if (pool) {
    await prunePageHistory(pool, scope, protectedVersions);
  }
}

export async function recordMenuCheckpoint(
  req: PayloadRequest,
  actor: CmsActor,
  menuId: string,
  cause: "saved" | "restored" | "original" | "before_restore",
) {
  return await saveMenuSnapshot(
    await saveTransaction(req),
    actor,
    menuId,
    cause,
  );
}

export async function readMenuHistory(
  payload: PublishPayloadStore,
  scope: MenuScope,
  selection?: HistorySelection,
) {
  const pool = readPayloadPgPool(payload);

  return pool ? await menuHistoryRows(pool, scope, selection) : null;
}

export async function pruneMenuVersions(
  payload: PublishPayloadStore,
  scope: MenuScope,
  protectedSaves: ReadonlySet<string>,
) {
  protectionCount.parse(protectedSaves.size);
  const pool = readPayloadPgPool(payload);

  if (pool) {
    await pruneMenuHistory(pool, scope, protectedSaves);
  }
}

export async function readPageHistoryKeys(
  payload: PublishPayloadStore,
  scope: PageScope,
  selection?: HistorySelection,
) {
  const pool = readPayloadPgPool(payload);

  return pool ? await pageHistoryKeys(pool, scope, selection) : null;
}

export async function readPageHistory(
  payload: PublishPayloadStore,
  scope: PageScope,
  publishedThrough?: ReadonlyMap<string, number>,
  selection?: HistorySelection,
) {
  protectionCount.parse(publishedThrough?.size ?? 0);
  const pool = readPayloadPgPool(payload);

  return pool
    ? await pageHistoryRows(pool, scope, publishedThrough, selection)
    : null;
}

export type PublishPageVersion = {
  id: string;
  parent: string;
  updatedAt: string | null;
  version: JsonBodyObject;
};

export type ReadPublishDocumentsResult =
  | {
      ok: true;
      pageVersion: PublishPageVersion | null;
      navigationDoc: ServiceDocument | null;
      sitePagePaths: Map<string, string>;
      sitePageSubjects: Map<string, SitePageSubject>;
      readMediaAlt: (
        ids: readonly string[],
      ) => Promise<ReadonlyMap<string, string>>;
    }
  | {
      ok: false;
      reason:
        | "page_not_found"
        | "page_version_moved"
        | "navigation_not_found"
        | "navigation_moved";
    };

async function readPagePictureDescriptions(
  payload: PublishPayloadStore,
  tenant: string,
  ids: readonly string[],
) {
  const batchSize = budgetLimit("picture.lookupRows");

  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error("The picture lookup limit is unavailable.");
  }

  const unique = [...new Set(ids)];
  const descriptions = new Map<string, string>();

  for (let start = 0; start < unique.length; start += batchSize) {
    const batch = unique.slice(start, start + batchSize);

    const { docs: pictures } = await payload.find({
      collection: "media",
      context: serviceContext(),
      depth: 0,
      limit: batch.length,
      overrideAccess: true,
      pagination: false,
      select: { alt: true },
      where: { and: [{ tenant: { equals: tenant } }, { id: { in: batch } }] },
    });

    for (const picture of pictures) {
      const id = idOf(picture.id);

      if (id && isString(picture.alt)) {
        descriptions.set(id.toLowerCase(), picture.alt);
      }
    }
  }

  return descriptions;
}

export async function readPublishDocuments(
  payload: PublishPayloadStore,
  input: ReadPublishDocumentsInput,
): Promise<ReadPublishDocumentsResult> {
  const tenant = input.tenantId.toLowerCase();
  const site = input.siteId.toLowerCase();

  const pool = input.verifySourceLock ? readPayloadPgPool(payload) : null;

  let pageVersion: PublishPageVersion | null = null;
  let needsSeal = false;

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

    let found: z.infer<typeof pageVersionDocSchema> | null = null;

    try {
      const rawVersion = await payload.findVersionByID({
        collection: "pages",
        context: serviceContext(),
        depth: 0,
        id: pageVersionId,
        overrideAccess: true,
      });

      const parsedVersion = pageVersionDocSchema.safeParse(rawVersion);
      found = parsedVersion.success ? parsedVersion.data : null;
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }

    const parentId = idOf(found?.parent)?.toLowerCase() ?? null;
    const versionObj = found?.version ?? null;

    const versionTenant =
      versionObj && isString(versionObj.tenant)
        ? versionObj.tenant.toLowerCase()
        : "";

    if (
      !found ||
      !versionObj ||
      parentId !== pageDocId ||
      versionTenant !== tenant ||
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

    const firstLatestId = latest.docs[0]?.id;

    const latestId = isString(firstLatestId)
      ? firstLatestId.toLowerCase()
      : null;

    const savedAt = pageVersionSave.parse(found);
    const { versionUpdatedAt } = input.page;

    const isNamedSave =
      versionUpdatedAt === undefined ||
      versionUpdatedAt === null ||
      sameInstant(savedAt, versionUpdatedAt);

    if (latestId !== pageVersionId || found.latest !== true || !isNamedSave) {
      return { ok: false, reason: "page_version_moved" };
    }

    needsSeal = found.autosave === true;

    pageVersion = {
      id: pageVersionId,
      parent: pageDocId,
      updatedAt: savedAt,
      version: versionObj,
    };
  }

  let navigationDoc: ServiceDocument | null = null;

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

    const rowTenant =
      row && isString(row.tenant) ? row.tenant.toLowerCase() : "";

    if (
      !row ||
      rowTenant !== tenant ||
      idOf(row.site)?.toLowerCase() !== site
    ) {
      return { ok: false, reason: "navigation_not_found" };
    }

    const actualInstant = Date.parse(
      isString(row.updatedAt) ? row.updatedAt : "",
    );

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

  if (needsSeal && pageVersion) {
    const source = readPayloadPgPool(payload);

    if (
      !source ||
      !(await sealPublishSource(
        source,
        {
          tenantId: tenant,
          siteId: site,
          pageId: pageVersion.parent,
        },
        pageVersion.id,
        pageVersion.updatedAt,
      ))
    ) {
      return { ok: false, reason: "page_version_moved" };
    }
  }

  const sitePagePaths = new Map<string, string>();
  const sitePageSubjects = new Map<string, SitePageSubject>();

  const recordSubject = (pageId: string, source: JsonBodyObject) => {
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

  return {
    ok: true,
    pageVersion,
    navigationDoc,
    sitePagePaths,
    sitePageSubjects,
    readMediaAlt: async (ids) =>
      pageVersion
        ? await readPagePictureDescriptions(payload, tenant, ids)
        : new Map<string, string>(),
  };
}
