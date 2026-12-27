import { Client } from "pg";
import { z } from "zod";

import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { KINDS } from "./files.mts";
import type { JournalRecord } from "./files.mts";

const LOCK_ID = 26_830_003;

const count = z.coerce.number().int().nonnegative();
const time = z.date().transform((value) => value.toISOString());

const answers = [
  "held",
  "applied",
  "unsent",
  "missing",
  "waiting",
  "left_out",
] as const;

export type Answer = (typeof answers)[number];

export async function connectJournalDatabase(databaseUrl: string) {
  if (!isLoopbackDatabaseUrl(databaseUrl)) {
    throw new Error("The database must be on this machine.");
  }

  const db = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    application_name: "outside-journal",
  });

  db.on("error", () => undefined);
  await db.connect();

  async function one<T>(
    column: z.ZodType<T>,
    sql: string,
    values: unknown[] = [],
  ) {
    const { rows } = await db.query(sql, values);

    return z.tuple([z.object({ value: column })]).parse(rows)[0].value;
  }

  async function inTransaction<T>(
    work: () => Promise<T>,
    end: "COMMIT" | "ROLLBACK" = "COMMIT",
  ) {
    await db.query("BEGIN");

    try {
      await db.query("SET LOCAL lock_timeout = '2s'");
      const result = await work();
      await db.query(end);

      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  const database = {
    inTransaction,
    now: () => one(time, "SELECT clock_timestamp() AS value"),
    identity: () =>
      one(
        z.string(),
        `SELECT concat_ws('/',
                (SELECT system_identifier FROM pg_control_system()),
                left(pg_walfile_name(pg_current_wal_lsn()), 8),
                (SELECT oid FROM pg_database WHERE datname = current_database())) AS value`,
      ),
    async kinds() {
      const { rows } = await db.query(
        "SELECT kind, journal_id AS journal, generation FROM private.outside_journal_kinds",
      );

      return z
        .array(
          z.object({
            kind: z.string(),
            journal: z.string(),
            generation: z.int(),
          }),
        )
        .parse(rows);
    },
    async turnOn(journal: string, generation: number) {
      await db.query(
        "LOCK TABLE private.outside_journal_kinds IN ACCESS EXCLUSIVE MODE",
      );
      await db.query(
        `INSERT INTO private.outside_journal_kinds (kind, journal_id, generation)
         SELECT unnest($1::text[]), $2, $3 ON CONFLICT DO NOTHING`,
        [KINDS, journal, generation],
      );

      return await one(
        z.string(),
        "SELECT DISTINCT journal_id AS value FROM private.outside_journal_kinds",
      );
    },
    async complete(kinds: readonly string[], generation: number) {
      await db.query(
        "UPDATE private.outside_journal_kinds SET generation = $2 WHERE kind = ANY($1::text[])",
        [kinds, generation],
      );
    },
    lastPosition: () =>
      one(
        count,
        `SELECT coalesce(max("position"), 0) AS value FROM private.outside_journal_records`,
      ),
    heldUpTo: (position: number) =>
      one(
        count,
        `SELECT count(*) AS value FROM private.outside_journal_records
          WHERE "position" <= $1`,
        [position],
      ),
    async giveNextPositions() {
      await db.query(
        `UPDATE private.outside_journal_records AS r
            SET "position" = n.next
           FROM (
             SELECT record_id,
                    (SELECT coalesce(max("position"), 0) FROM private.outside_journal_records)
                      + row_number() OVER (ORDER BY recorded_at, record_id) AS next
               FROM private.outside_journal_records
              WHERE "position" IS NULL
           ) AS n
          WHERE r.record_id = n.record_id`,
      );
    },
    async takePositionsBack(first: number) {
      await db.query(
        `UPDATE private.outside_journal_records SET "position" = NULL
          WHERE "position" >= $1 AND NOT left_out`,
        [first],
      );
    },
    async recordsAfter(position: number): Promise<JournalRecord[]> {
      const { rows } = await db.query(
        `SELECT "position", kind, organization_id AS organization, subject_id AS subject,
                to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt"
           FROM private.outside_journal_records
          WHERE "position" > $1 ORDER BY "position"`,
        [position],
      );

      return z
        .array(
          z.object({
            position: count,
            kind: z.enum(KINDS),
            organization: z.string(),
            subject: z.string(),
            recordedAt: z.iso.datetime(),
          }),
        )
        .parse(rows);
    },
    firstWithin: (days: number, last: number) =>
      one(
        count,
        `SELECT coalesce(min("position"), $2::bigint + 1) AS value
           FROM private.outside_journal_records
          WHERE "position" <= $2::bigint
            AND recorded_at >= clock_timestamp() - make_interval(days => $1)`,
        [days, last],
      ),
    apply: (record: JournalRecord, leaveOut: boolean) =>
      one(
        z.enum(answers),
        "SELECT private.outside_journal_apply($1, $2, $3, $4, $5, $6) AS value",
        [
          record.position,
          record.kind,
          record.organization,
          record.subject,
          record.recordedAt,
          leaveOut,
        ],
      ),
    close: () => db.end(),
  };

  try {
    const filtered = await one(
      z.boolean(),
      "SELECT row_security_active('private.outside_journal_records') AS value",
    );

    if (filtered) {
      throw new Error("The login must be the owner of the journal, postgres.");
    }

    const free = await one(
      z.boolean(),
      "SELECT pg_try_advisory_lock($1::bigint) AS value",
      [LOCK_ID],
    );

    if (!free) {
      throw new Error("Another run of the journal is under way.");
    }
  } catch (error) {
    await db.end().catch(() => undefined);
    throw error;
  }

  return database;
}

export type JournalDatabase = Awaited<
  ReturnType<typeof connectJournalDatabase>
>;
