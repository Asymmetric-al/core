import { Client } from "pg";
import { z } from "zod";

import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { customMetadata } from "./metadata.mts";
import type { CustomMetadata } from "./metadata.mts";
import { STORED_FILE_KINDS, copiedKinds } from "./kinds.mts";

const LOCK_ID = 26_830_002;

const count = z.coerce.number().int().nonnegative();

const fileRow = z
  .object({
    tenant_id: z.string(),
    key: z.string().min(1),
    bytes: count.nullable(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    state: z.enum(["needed", "leaving", "purged"]),
  })
  .transform(({ tenant_id: tenantId, ...row }) => ({ tenantId, ...row }));

export type FileRow = z.infer<typeof fileRow>;

export interface Snapshot {
  takenAt: string;
  buckets: string[];
  rows: Map<string, FileRow[]>;
  objects: Map<string, Map<string, CustomMetadata>>;
  leftOut: Map<string, number>;
}

export interface SnapshotSource {
  lock: () => Promise<boolean>;
  stillLocked: () => Promise<boolean>;
  snapshot: () => Promise<Snapshot>;
}

async function takeSnapshot(db: Client): Promise<Snapshot> {
  const { rows: heads } = await db.query<{ taken_at: string }>(
    `SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS taken_at,
     ARRAY(SELECT id::text FROM storage.buckets ORDER BY id) AS buckets`,
  );

  const [{ taken_at: takenAt, buckets }] = z
    .tuple([z.object({ taken_at: z.string(), buckets: z.array(z.string()) })])
    .parse(heads);

  const rows = new Map<string, FileRow[]>();
  const objects = new Map<string, Map<string, CustomMetadata>>();

  for (const kind of copiedKinds()) {
    const stored = await db.query(
      `SELECT name, to_jsonb(o)->'user_metadata' AS metadata
       FROM storage.objects AS o
       WHERE bucket_id = $1 AND ($2 = '' OR NOT starts_with(name, $2))`,
      [kind.bucket, kind.temporaryPrefix ?? ""],
    );

    objects.set(
      kind.bucket,
      new Map(
        z
          .array(z.object({ name: z.string(), metadata: customMetadata }))
          .parse(stored.rows)
          .map(({ name, metadata }) => [name, metadata]),
      ),
    );

    if (kind.basis === "rows") {
      const found = await db.query(kind.rowsSql);
      rows.set(kind.bucket, z.array(fileRow).parse(found.rows));
    }
  }

  const left = await db.query(
    `SELECT bucket_id, count(*) AS files FROM storage.objects
     WHERE bucket_id = ANY($1) GROUP BY bucket_id`,
    [
      STORED_FILE_KINDS.filter((kind) => kind.action === "leave out").map(
        (kind) => kind.bucket,
      ),
    ],
  );

  const leftOut = new Map(
    z
      .array(z.object({ bucket_id: z.string(), files: count }))
      .parse(left.rows)
      .map((row) => [row.bucket_id, row.files]),
  );

  return { takenAt, buckets, rows, objects, leftOut };
}

export async function connectSnapshotSource(
  databaseUrl: string,
  onLost?: () => void,
) {
  if (!isLoopbackDatabaseUrl(databaseUrl)) {
    throw new Error("The database must be on this machine.");
  }

  const db = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    application_name: "stored-file-copy",
  });

  let lost = false;

  const lose = () => {
    lost = true;
    onLost?.();
  };

  db.on("error", lose);
  db.on("end", lose);

  await db.connect();

  const answers = async (sql: string) => {
    const { rows } = await db.query(sql, [LOCK_ID]);

    return z.tuple([z.object({ yes: z.boolean() })]).parse(rows)[0].yes;
  };

  const source: SnapshotSource = {
    lock: () => answers("SELECT pg_try_advisory_lock($1::bigint) AS yes"),
    stillLocked: async () =>
      !lost &&
      (await answers(
        `SELECT EXISTS (
           SELECT 1 FROM pg_locks
           WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
             AND classid = 0 AND objid = $1::bigint::oid AND objsubid = 1
         ) AS yes`,
      )),
    async snapshot() {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

      try {
        await db.query("SET LOCAL row_security = off");

        return await takeSnapshot(db);
      } finally {
        await db.query("ROLLBACK");
      }
    },
  };

  return { ...source, close: () => db.end() };
}
