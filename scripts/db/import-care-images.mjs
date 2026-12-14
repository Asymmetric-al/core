import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { Client } from "pg";

import {
  SUPABASE_POOLER_HOST,
  databaseUrlProblem,
  databaseUrlRoutingOverrides,
  isLoopbackDatabaseUrl,
} from "../../packages/env/src/database-url.mjs";

const parents = {
  "care-thread": ["member_care_activities", "description", "care_activity_id"],
  "care-note": ["member_care_private_notes", "content", "care_private_note_id"],
};

const htmlWindow = new JSDOM().window;
const legacy = "/public/document-uploads/";
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

const ALLOWED_FAILURE_REASONS = new Set([
  "parent_unavailable",
  "unverified_source_address",
  "unsupported_legacy_gif",
  "unverified_source_key",
  "storage_ownership_unverified",
  "unsupported_original",
  "original_version_unverified",
  "original_bytes_unverified",
  "care_upload_refused",
  "invalid_custody_response",
  "original_changed_during_import",
  "sanitized_asset_unavailable",
  "attachment_verification_failed",
  "care_image_markup_invalid",
  "care_image_policy_rejected",
  "import_failed",
]);

class CareImportError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = "CareImportError";
    this.reasonCode = reasonCode;
  }
}

export function classifyFailureReason(error) {
  if (
    error instanceof CareImportError &&
    ALLOWED_FAILURE_REASONS.has(error.reasonCode)
  ) {
    return error.reasonCode;
  }

  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "22023") {
      return "care_image_markup_invalid";
    }

    if (error.code === "42501") {
      return "care_image_policy_rejected";
    }
  }

  return "import_failed";
}

export function formatParentFailure({ parentId, purpose, error }) {
  return {
    parentId: String(parentId),
    purpose: Object.hasOwn(parents, purpose) ? purpose : "unknown",
    reason: classifyFailureReason(error),
  };
}

function imageDocument(value) {
  let parsed;

  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }

  if (parsed?.type === "doc") {
    const images = [];

    const visit = (node) => {
      if (!node || typeof node !== "object") {
        return;
      }

      if (node.type === "image" && typeof node.attrs?.src === "string") {
        images.push(node.attrs);
      }

      if (Array.isArray(node.content)) {
        node.content.forEach(visit);
      }
    };

    visit(parsed);

    return { images, serialize: () => JSON.stringify(parsed) };
  }

  const body = htmlWindow.document.createElement("div");
  body.innerHTML = value;

  const images = Array.from(body.querySelectorAll("img[src]"), (element) => ({
    get src() {
      return element.getAttribute("src");
    },
    set src(source) {
      element.setAttribute("src", source);
    },
  }));

  return {
    images,
    serialize: () =>
      Array.from(body.childNodes, (n) =>
        new htmlWindow.XMLSerializer().serializeToString(n),
      ).join(""),
  };
}

export function sourceKey(address, storage, tenant, author) {
  let url;

  try {
    url = new URL(address);
  } catch {
    throw new CareImportError(
      "unverified_source_address",
      "Unverified source address",
    );
  }

  const prefix = "/storage/v1/object/public/document-uploads/";

  const supportedKey = new RegExp(
    `^editor/${tenant}/${author}/${uuid}\\.(png|jpg|webp)$`,
  );

  const legacyGifKey = new RegExp(`^editor/${tenant}/${author}/${uuid}\\.gif$`);

  if (
    url.origin !== storage.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.toLowerCase().startsWith(prefix)
  ) {
    throw new CareImportError(
      "unverified_source_address",
      "Unverified source address",
    );
  }

  const key = url.pathname.slice(prefix.length);

  if (legacyGifKey.test(key)) {
    throw new CareImportError(
      "unsupported_legacy_gif",
      "Unsupported legacy GIF requires owner disposition",
    );
  }

  if (!supportedKey.test(key)) {
    throw new CareImportError("unverified_source_key", "Unverified source key");
  }

  return key;
}

export async function rewriteCareParent(
  db,
  { purpose, id, tenant, author, storage, store },
) {
  const [table, column, parentColumn] = parents[purpose];

  const {
    rows: [parent],
  } = await db.query(
    `select ${column} as body from public.${table} where tenant_id=$1 and author_user_id=$2 and id=$3 for update`,
    [tenant, author, id],
  );

  if (!parent) {
    throw new CareImportError("parent_unavailable", "Parent unavailable");
  }

  const doc = imageDocument(parent.body ?? "");
  const planned = [];
  const uniqueKeys = [];
  const seenKeys = new Set();

  for (const image of doc.images) {
    if (!image.src.toLowerCase().includes(legacy)) {
      continue;
    }

    const key = sourceKey(image.src, storage, tenant, author);
    planned.push({ image, key });

    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniqueKeys.push(key);
    }
  }

  if (!planned.length) {
    return 0;
  }

  const objects = new Map();

  for (const key of uniqueKeys) {
    const {
      rows: [object],
    } = await db.query(
      `select o.id,o.metadata,to_jsonb(o)->>'version' as version from storage.objects o
        where o.bucket_id='document-uploads' and o.name=$1
        and coalesce(nullif(to_jsonb(o)->>'owner_id',''),o.owner::text)=$2
        and (o.owner is null or o.owner::text=$2)`,
      [key, author],
    );

    if (!object) {
      throw new CareImportError(
        "storage_ownership_unverified",
        "Storage ownership unverified",
      );
    }

    objects.set(key, object);
  }

  const saved = new Map();

  for (const key of uniqueKeys) {
    const object = objects.get(key);
    const asset = await store(key, object.metadata, purpose);

    const proof = await db.query(
      `select id from storage.objects o where o.id=$1 and o.bucket_id='document-uploads' and o.name=$2
        and coalesce(nullif(to_jsonb(o)->>'owner_id',''),o.owner::text)=$3 and (o.owner is null or o.owner::text=$3)
        and (to_jsonb(o)->>'version') is not distinct from $4 and metadata is not distinct from $5::jsonb for share`,
      [object.id, key, author, object.version, object.metadata],
    );

    if (proof.rowCount !== 1) {
      throw new CareImportError(
        "original_changed_during_import",
        "Original changed during import",
      );
    }

    const {
      rows: [verified],
    } = await db.query(
      `select id from public.media_assets where id=$1 and tenant_id=$2 and created_by=$3
        and care_purpose=$4 and status='ready' and content_hash is not null and master_key is not null and variants <> '{}'::jsonb for share`,
      [asset, tenant, author, purpose],
    );

    if (!verified) {
      throw new CareImportError(
        "sanitized_asset_unavailable",
        "Sanitized asset unavailable",
      );
    }

    saved.set(key, verified.id);
  }

  for (const { image, key } of planned) {
    image.src = `/api/media/${saved.get(key)}`;
  }

  await db.query(
    `update public.${table} set ${column}=$1 where tenant_id=$2 and id=$3`,
    [doc.serialize(), tenant, id],
  );

  const { rowCount } = await db.query(
    `select distinct asset_id from public.media_uses where tenant_id=$1 and ${parentColumn}=$2 and asset_id=any($3::uuid[])`,
    [tenant, id, [...saved.values()]],
  );

  if (rowCount !== saved.size) {
    throw new CareImportError(
      "attachment_verification_failed",
      "Attachment verification failed",
    );
  }

  return saved.size;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CORE_ADMIN_SUFFIXES = ["asymmetric.al", "asymmetrical.org"];
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOSTED_STORAGE_REF = /^([a-z0-9-]+)\.supabase\.co$/i;
const HOSTED_DB_DIRECT_REF = /^db\.([a-z0-9-]+)\.supabase\.co$/i;
const POOLER_USER_REF = /\.([a-z0-9-]+)$/i;
const SUPABASE_HOST = /(?:^|\.)supabase\.(?:co|com)$/i;

function hostedStorageRef(hostname) {
  const match = HOSTED_STORAGE_REF.exec(hostname);

  return match ? match[1].toLowerCase() : null;
}

function hostedDatabaseRef(url) {
  const host = url.hostname.toLowerCase();
  const direct = HOSTED_DB_DIRECT_REF.exec(host);

  if (direct) {
    return direct[1].toLowerCase();
  }

  if (SUPABASE_POOLER_HOST.test(host)) {
    const user = decodeURIComponent(url.username);
    const pooler = POOLER_USER_REF.exec(user);

    return pooler ? pooler[1].toLowerCase() : null;
  }

  return null;
}

function parseApprovedOrigins(approvedOrigins) {
  if (!approvedOrigins) {
    return new Set();
  }

  const entries = Array.isArray(approvedOrigins)
    ? approvedOrigins
    : String(approvedOrigins).split(",");

  const parsed = new Set();

  for (const raw of entries) {
    const trimmed = String(raw).trim();

    if (!trimmed) {
      continue;
    }

    let url;

    try {
      url = new URL(trimmed);
    } catch {
      throw new Error("Unapproved admin base URL");
    }

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "" && url.pathname !== "/")
    ) {
      throw new Error("Unapproved admin base URL");
    }

    parsed.add(url.origin.toLowerCase());
  }

  return parsed;
}

export function assertApprovedAdminBaseUrl(
  adminBaseUrl,
  { approvedOrigins, storage } = {},
) {
  let adminUrl;

  try {
    adminUrl =
      adminBaseUrl instanceof URL ? adminBaseUrl : new URL(adminBaseUrl);
  } catch {
    throw new Error("Unapproved admin base URL");
  }

  if (
    adminUrl.username ||
    adminUrl.password ||
    adminUrl.search ||
    adminUrl.hash
  ) {
    throw new Error("Unapproved admin base URL");
  }

  if (!["", "/", "/admin", "/admin/"].includes(adminUrl.pathname)) {
    throw new Error("Unapproved admin base URL");
  }

  const hostname = adminUrl.hostname.toLowerCase();
  const adminIsLoopback = LOOPBACK_HOSTS.has(hostname);

  if (storage !== undefined) {
    let storageUrl;

    try {
      storageUrl = storage instanceof URL ? storage : new URL(storage);
    } catch {
      throw new Error("Unapproved admin base URL");
    }

    const storageIsLoopback = LOOPBACK_HOSTS.has(
      storageUrl.hostname.toLowerCase(),
    );

    if (adminIsLoopback !== storageIsLoopback) {
      throw new Error("Unapproved admin base URL");
    }
  }

  if (adminIsLoopback) {
    if (adminUrl.protocol !== "http:" && adminUrl.protocol !== "https:") {
      throw new Error("Unapproved admin base URL");
    }

    return adminUrl;
  }

  if (adminUrl.protocol !== "https:" || adminUrl.port !== "") {
    throw new Error("Unapproved admin base URL");
  }

  const labels = hostname.split(".");

  if (labels.length < 2 || !labels.every((label) => DNS_LABEL.test(label))) {
    throw new Error("Unapproved admin base URL");
  }

  const matchesCoreSuffix = CORE_ADMIN_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );

  const allowedOriginSet = parseApprovedOrigins(approvedOrigins);

  if (
    !matchesCoreSuffix &&
    !allowedOriginSet.has(adminUrl.origin.toLowerCase())
  ) {
    throw new Error("Unapproved admin base URL");
  }

  return adminUrl;
}

export function assertMatchingImportTargets({
  storage,
  dbUrl,
  expectedProjectRef,
  environment,
}) {
  if (environment?.PGHOSTADDR || environment?.PGSERVICE) {
    throw new Error("Database URL must not contain routing overrides");
  }

  const rawDbUrl = dbUrl instanceof URL ? dbUrl.href : String(dbUrl);
  const storageUrl = storage instanceof URL ? storage : new URL(storage);
  const databaseUrl = dbUrl instanceof URL ? dbUrl : new URL(rawDbUrl);

  if (databaseUrlRoutingOverrides(databaseUrl).length > 0) {
    throw new Error("Database URL must not contain routing overrides");
  }

  const dbProblem = databaseUrlProblem(rawDbUrl);

  if (dbProblem !== null) {
    throw new Error(`Invalid database URL: ${dbProblem}`);
  }

  if (storageUrl.username || storageUrl.password) {
    throw new Error("Invalid service origin");
  }

  const storageHost = storageUrl.hostname.toLowerCase();
  const dbHost = databaseUrl.hostname.toLowerCase();

  const storageIsLoopback =
    LOOPBACK_HOSTS.has(storageHost) &&
    (storageUrl.protocol === "http:" || storageUrl.protocol === "https:");

  const dbIsLoopback = isLoopbackDatabaseUrl(databaseUrl);

  const storageRef =
    storageUrl.protocol === "https:" ? hostedStorageRef(storageHost) : null;

  const dbRef = hostedDatabaseRef(databaseUrl);

  const storageIsHostedSupabase =
    Boolean(storageRef) || SUPABASE_HOST.test(storageHost);

  const dbIsHostedSupabase = Boolean(dbRef) || SUPABASE_HOST.test(dbHost);
  const expected = expectedProjectRef?.trim().toLowerCase() || null;

  if (expected) {
    if (
      !storageRef ||
      !dbRef ||
      storageRef !== expected ||
      dbRef !== expected
    ) {
      throw new Error(
        "Database and Storage targets identify different projects",
      );
    }

    return;
  }

  if (storageIsLoopback && dbIsLoopback) {
    return;
  }

  if (storageRef && dbRef && storageRef === dbRef) {
    return;
  }

  if (
    storageIsHostedSupabase ||
    dbIsHostedSupabase ||
    storageIsLoopback !== dbIsLoopback
  ) {
    throw new Error("Database and Storage targets identify different projects");
  }

  throw new Error(
    "Unverified hosted import targets require matching Supabase project refs",
  );
}

function setting(name) {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing ${name}`);
  }

  return value;
}

export async function readCareOriginal({
  storage,
  auth,
  anonKey,
  key,
  metadata,
}) {
  const length = Number(metadata?.size);

  if (
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > 4_000_000 ||
    !metadata?.eTag ||
    !["image/jpeg", "image/png", "image/webp"].includes(metadata.mimetype)
  ) {
    throw new CareImportError("unsupported_original", "Unsupported original");
  }

  const original = await fetch(
    new URL(
      `/storage/v1/object/authenticated/document-uploads/${key}`,
      storage,
    ),
    {
      headers: { ...auth, apikey: anonKey },
      redirect: "error",
    },
  );

  if (
    !original.ok ||
    original.headers.get("etag") !== metadata.eTag ||
    Number(original.headers.get("content-length")) !== length
  ) {
    throw new CareImportError(
      "original_version_unverified",
      "Original version unverified",
    );
  }

  const file = await original.blob();

  if (file.size !== length || file.type !== metadata.mimetype) {
    throw new CareImportError(
      "original_bytes_unverified",
      "Original bytes unverified",
    );
  }

  return file;
}

function legacyCareMatchPredicate(column) {
  return (
    `(position($3 in lower(${column}))>0` +
    ` or position($3 in lower(pg_catalog.regexp_replace(pg_catalog.replace(${column}, '\\/', '/'), '\\\\u002f', '/', 'gi')))>0` +
    ` or case when ${column} is json object and ${column} !~* '\\\\u0000' then exists (` +
    `with recursive nodes(node) as (` +
    `select ${column}::jsonb ` +
    `union all ` +
    `select child from nodes cross join lateral pg_catalog.jsonb_array_elements(` +
    `case when pg_catalog.jsonb_typeof(node->'content')='array' then node->'content' else '[]'::jsonb end` +
    `) child` +
    `) select 1 from nodes where node->>'type'='image' and position($3 in lower(coalesce(node #>> '{attrs,src}', '')))>0` +
    `) else false end)`
  );
}

export async function importCareParents(
  db,
  { tenant, author, storage, store, onFailure },
) {
  let changed = 0;
  let unresolved = 0;
  const remainingByPurpose = {};

  for (const [purpose, [table, column]] of Object.entries(parents)) {
    const predicate = legacyCareMatchPredicate(column);

    const { rows } = await db.query(
      `select id from public.${table} where tenant_id=$1 and author_user_id=$2 and ${predicate} order by id`,
      [tenant, author, legacy],
    );

    for (const { id } of rows) {
      try {
        await db.query("BEGIN");

        const count = await rewriteCareParent(db, {
          purpose,
          id,
          tenant,
          author,
          storage,
          store,
        });

        await db.query("COMMIT");
        changed += count;
      } catch (error) {
        await db.query("ROLLBACK");
        unresolved++;
        onFailure?.(formatParentFailure({ parentId: id, purpose, error }));
      }
    }

    const {
      rows: [remaining],
    } = await db.query(
      `select count(*) from public.${table} where tenant_id=$1 and author_user_id=$2 and ${predicate}`,
      [tenant, author, legacy],
    );

    remainingByPurpose[purpose] = Number(remaining.count);
  }

  return { changed, unresolved, remaining: remainingByPurpose };
}

async function main() {
  const tenant = setting("CARE_TENANT_ID");
  const author = setting("CARE_AUTHOR_ID");

  const storage = new URL(setting("NEXT_PUBLIC_SUPABASE_URL"));

  const admin = assertApprovedAdminBaseUrl(setting("CARE_ADMIN_BASE_URL"), {
    storage,
    approvedOrigins: process.env.CARE_APPROVED_ADMIN_ORIGINS,
  });

  if (
    storage.username ||
    storage.password ||
    !(
      storage.protocol === "https:" ||
      (storage.protocol === "http:" &&
        LOOPBACK_HOSTS.has(storage.hostname.toLowerCase()))
    )
  ) {
    throw new Error("Invalid service origin");
  }

  const auth = {
    authorization: `Bearer ${setting("CARE_AUTHOR_ACCESS_TOKEN")}`,
  };

  const dbUrl = setting("CARE_IMPORT_DATABASE_URL");
  assertMatchingImportTargets({
    storage,
    dbUrl,
    expectedProjectRef: process.env.CARE_EXPECTED_PROJECT_REF,
    environment: process.env,
  });

  const db = new Client({
    connectionString: dbUrl,
  });

  async function store(key, metadata, purpose) {
    const file = await readCareOriginal({
      storage,
      auth,
      anonKey: setting("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
      key,
      metadata,
    });

    const form = new FormData();
    form.set("purpose", purpose);
    form.set("file", file, "care-image");

    const uploaded = await fetch(
      new URL(
        `${admin.pathname.replace(/\/$/, "")}/api/upload/editor-image`,
        admin,
      ),
      {
        method: "POST",
        body: form,
        headers: {
          ...auth,
          "x-asym-tenant": tenant,
          "x-asym-assignment": setting("CARE_ASSIGNMENT_ID"),
          "x-asym-role-class": "staff",
        },
        redirect: "error",
      },
    );

    if (uploaded.status !== 201) {
      throw new CareImportError("care_upload_refused", "Care upload refused");
    }

    const match = new RegExp(`^/api/media/(${uuid})$`).exec(
      (await uploaded.json()).url,
    );

    if (!match) {
      throw new CareImportError(
        "invalid_custody_response",
        "Invalid custody response",
      );
    }

    return match[1];
  }

  await db.connect();

  try {
    const result = await importCareParents(db, {
      tenant,
      author,
      storage,
      store,
      onFailure(failure) {
        console.error("Care import parent failure", JSON.stringify(failure));
      },
    });

    for (const [purpose, remainingCount] of Object.entries(result.remaining)) {
      console.log(purpose, "remaining rows", remainingCount);

      if (remainingCount > 0) {
        process.exitCode = 1;
      }
    }

    console.log(
      "Imported references",
      result.changed,
      "unverified rows",
      result.unresolved,
    );

    if (result.unresolved) {
      process.exitCode = 1;
    }
  } finally {
    await db.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch(() => {
    console.error(
      "Care import failed. Check the configured database and author session.",
    );
    process.exitCode = 1;
  });
}
