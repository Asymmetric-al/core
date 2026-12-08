import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import pg from "pg";

const parents = {
  "care-thread": ["member_care_activities", "description", "care_activity_id"],
  "care-note": ["member_care_private_notes", "content", "care_private_note_id"],
};
const htmlWindow = new JSDOM().window;
const legacy = "/public/document-uploads/";
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

function imageDocument(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (parsed?.type === "doc") {
    const images = [];
    function visit(node) {
      if (!node || typeof node !== "object") return;
      if (node.type === "image" && typeof node.attrs?.src === "string")
        images.push(node.attrs);
      if (Array.isArray(node.content)) node.content.forEach(visit);
    }
    visit(parsed);
    return { images, serialize: () => JSON.stringify(parsed) };
  }
  const body = htmlWindow.document.createElement("div");
  body.innerHTML = value;
  const images = Array.from(body.querySelectorAll("img[src]"), (element) => ({
    get src() {
      return element.getAttribute("src");
    },
    set src(value) {
      element.setAttribute("src", value);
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
  const url = new URL(address);
  const prefix = "/storage/v1/object/public/document-uploads/";
  const shape = new RegExp(
    `^editor/${tenant}/${author}/${uuid}\\.(png|jpg|webp)$`,
  );
  const gifShape = new RegExp(`^editor/${tenant}/${author}/${uuid}\\.gif$`);
  if (
    url.origin !== storage.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith(prefix)
  )
    throw new Error("Unverified source address");
  const key = url.pathname.slice(prefix.length);
  if (gifShape.test(key))
    throw new Error("Unsupported legacy GIF requires owner disposition");
  if (!shape.test(key)) throw new Error("Unverified source key");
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
  if (!parent) throw new Error("Parent unavailable");
  const doc = imageDocument(parent.body ?? "");
  const saved = new Map();
  for (const image of doc.images) {
    if (!image.src.includes(legacy)) continue;
    const key = sourceKey(image.src, storage, tenant, author);
    if (!saved.has(key)) {
      const {
        rows: [object],
      } = await db.query(
        `select o.id,o.metadata,to_jsonb(o)->>'version' as version from storage.objects o
          where o.bucket_id='document-uploads' and o.name=$1
          and coalesce(nullif(to_jsonb(o)->>'owner_id',''),o.owner::text)=$2
          and (o.owner is null or o.owner::text=$2)`,
        [key, author],
      );
      if (!object) throw new Error("Storage ownership unverified");
      const asset = await store(key, object.metadata, purpose);
      const proof = await db.query(
        `select id from storage.objects o where o.id=$1 and o.bucket_id='document-uploads' and o.name=$2
          and coalesce(nullif(to_jsonb(o)->>'owner_id',''),o.owner::text)=$3 and (o.owner is null or o.owner::text=$3)
          and (to_jsonb(o)->>'version') is not distinct from $4 and metadata is not distinct from $5::jsonb for share`,
        [object.id, key, author, object.version, object.metadata],
      );
      if (proof.rowCount !== 1)
        throw new Error("Original changed during import");
      const {
        rows: [verified],
      } = await db.query(
        `select id from public.media_assets where id=$1 and tenant_id=$2 and created_by=$3
          and care_purpose=$4 and status='ready' and content_hash is not null and master_key is not null and variants <> '{}'::jsonb for share`,
        [asset, tenant, author, purpose],
      );
      if (!verified) throw new Error("Sanitized asset unavailable");
      saved.set(key, verified.id);
    }
    image.src = `/api/media/${saved.get(key)}`;
  }
  if (saved.size) {
    await db.query(
      `update public.${table} set ${column}=$1 where tenant_id=$2 and id=$3`,
      [doc.serialize(), tenant, id],
    );
    const { rowCount } = await db.query(
      `select distinct asset_id from public.media_uses where tenant_id=$1 and ${parentColumn}=$2 and asset_id=any($3::uuid[])`,
      [tenant, id, [...saved.values()]],
    );
    if (rowCount !== saved.size)
      throw new Error("Attachment verification failed");
  }
  return saved.size;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const HOSTED_STORAGE_REF = /^([a-z0-9-]+)\.supabase\.co$/i;
const HOSTED_DB_DIRECT_REF = /^db\.([a-z0-9-]+)\.supabase\.co$/i;
const HOSTED_DB_POOLER_HOST = /\.pooler\.supabase\.com$/i;
const POOLER_USER_REF = /\.([a-z0-9-]+)$/i;
const SUPABASE_HOST = /(?:^|\.)supabase\.(?:co|com)$/i;

function hostedStorageRef(hostname) {
  const match = HOSTED_STORAGE_REF.exec(hostname);
  return match ? match[1].toLowerCase() : null;
}

function hostedDatabaseRef(url) {
  const direct = HOSTED_DB_DIRECT_REF.exec(url.hostname);
  if (direct) return direct[1].toLowerCase();
  if (HOSTED_DB_POOLER_HOST.test(url.hostname)) {
    const user = decodeURIComponent(url.username);
    const pooler = POOLER_USER_REF.exec(user);
    return pooler ? pooler[1].toLowerCase() : null;
  }
  return null;
}

export function assertMatchingImportTargets({
  storage,
  dbUrl,
  expectedProjectRef,
}) {
  const storageUrl = storage instanceof URL ? storage : new URL(storage);
  const databaseUrl = dbUrl instanceof URL ? dbUrl : new URL(dbUrl);
  const storageHost = storageUrl.hostname.toLowerCase();
  const dbHost = databaseUrl.hostname.toLowerCase();
  const storageRef = hostedStorageRef(storageHost);
  const dbRef = hostedDatabaseRef(databaseUrl);
  const storageIsHostedSupabase =
    Boolean(storageRef) || SUPABASE_HOST.test(storageHost);
  const dbIsHostedSupabase = Boolean(dbRef) || SUPABASE_HOST.test(dbHost);
  const expected = expectedProjectRef?.trim().toLowerCase() || null;

  if (expected) {
    if (!storageRef || !dbRef || storageRef !== expected || dbRef !== expected)
      throw new Error(
        "Database and Storage targets identify different projects",
      );
    return;
  }
  if (storageIsHostedSupabase || dbIsHostedSupabase) {
    if (!storageRef || !dbRef || storageRef !== dbRef)
      throw new Error(
        "Database and Storage targets identify different projects",
      );
    return;
  }
  if (LOOPBACK_HOSTS.has(storageHost) !== LOOPBACK_HOSTS.has(dbHost))
    throw new Error("Database and Storage targets identify different projects");
}

function setting(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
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
    length > 4000000 ||
    !metadata?.eTag ||
    !["image/jpeg", "image/png", "image/webp"].includes(metadata.mimetype)
  )
    throw new Error("Unsupported original");
  const original = await fetch(
    new URL(
      "/storage/v1/object/authenticated/document-uploads/" + key,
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
  )
    throw new Error("Original version unverified");
  const file = await original.blob();
  if (file.size !== length || file.type !== metadata.mimetype)
    throw new Error("Original bytes unverified");
  return file;
}

async function main() {
  const tenant = setting("CARE_TENANT_ID"),
    author = setting("CARE_AUTHOR_ID");
  const storage = new URL(setting("NEXT_PUBLIC_SUPABASE_URL"));
  const admin = new URL(setting("CARE_ADMIN_BASE_URL"));
  for (const target of [storage, admin]) {
    if (
      target.username ||
      target.password ||
      !(
        target.protocol === "https:" ||
        (target.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
      )
    )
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
  });
  const db = new pg.Client({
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
        admin.pathname.replace(/\/$/, "") + "/api/upload/editor-image",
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
    if (uploaded.status !== 201) throw new Error("Care upload refused");
    const match = new RegExp(`^/api/media/(${uuid})$`).exec(
      (await uploaded.json()).url,
    );
    if (!match) throw new Error("Invalid custody response");
    return match[1];
  }
  await db.connect();
  let changed = 0,
    unresolved = 0;
  try {
    for (const [purpose, [table, column]] of Object.entries(parents)) {
      const { rows } = await db.query(
        `select id from public.${table} where tenant_id=$1 and author_user_id=$2 and position($3 in ${column})>0 order by id`,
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
        } catch {
          await db.query("ROLLBACK");
          unresolved++;
        }
      }
      const {
        rows: [remaining],
      } = await db.query(
        `select count(*) from public.${table} where tenant_id=$1 and author_user_id=$2 and position($3 in ${column})>0`,
        [tenant, author, legacy],
      );
      console.log(purpose, "remaining rows", remaining.count);
      if (Number(remaining.count) > 0) process.exitCode = 1;
    }
  } finally {
    await db.end();
  }
  console.log("Imported references", changed, "unverified rows", unresolved);
  if (unresolved) process.exitCode = 1;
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
