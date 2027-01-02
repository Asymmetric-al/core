import { Client } from "pg";
import { z } from "zod";

import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";
import { HANDOVER, KINDS, isIdentity } from "./files.mts";
import type { Head, JournalRecord, Receipt } from "./files.mts";

const LOCK_ID = 26_830_003;

const count = z.coerce.number().int().nonnegative();
const time = z.date().transform((value) => value.toISOString());

const answers = [
  "held",
  "applied",
  "owed",
  "unsent",
  "missing",
  "waiting",
  "left_out",
] as const;

export type Answer = (typeof answers)[number];

export interface Outcome {
  answer: Answer;
  reason?: string;
}

export interface Context {
  leaveOut: boolean;
  superseded: boolean;
  source?: { login: string; organization: string | null };
}

const outcome = z.object({
  answer: z.enum(answers),
  reason: z.string().optional(),
});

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
      await db.query("LOCK TABLE public.support_conversations IN SHARE MODE");
      await db.query(
        "LOCK TABLE private.outside_journal_kinds IN ACCESS EXCLUSIVE MODE",
      );
      await db.query(
        `INSERT INTO private.outside_journal_kinds (kind, journal_id, generation)
         SELECT unnest($1::text[]), $2, $3 ON CONFLICT DO NOTHING`,
        [KINDS, journal, generation],
      );

      await db.query(
        `INSERT INTO private.outside_journal_sources (tenant_id, conversation_id)
          SELECT tenant_id, id FROM public.support_conversations
          ON CONFLICT (tenant_id, conversation_id) DO NOTHING`,
      );

      return await one(
        z.string(),
        "SELECT DISTINCT journal_id AS value FROM private.outside_journal_kinds",
      );
    },
    async stageCheckpoint() {
      const { rows } = await db.query(
        `WITH proof AS MATERIALIZED (SELECT private.outside_journal_handover_state() AS stamp)
         UPDATE private.outside_journal_kinds k
            SET pending_handover_state = proof.stamp,
                pending_handover_cut = CASE WHEN proof.stamp = ''::bytea THEN NULL
                  WHEN k.handover_state = proof.stamp THEN k.handover_cut
                  ELSE gen_random_uuid() END
           FROM proof
          WHERE k.kind = $1 AND proof.stamp IS NOT NULL
          RETURNING pending_handover_cut AS value`,
        [HANDOVER],
      );

      if (rows.length !== 1) {
        throw new Error(
          "Cannot verify the current checkpoint. Keep the target offline and check for unwritten decisions.",
        );
      }

      return z.object({ value: z.uuid().nullable() }).parse(rows[0]).value;
    },
    async confirmCheckpoint(checkpoint: Head["checkpoint"]) {
      await db.query(
        `UPDATE private.outside_journal_kinds
            SET handover_cut = pending_handover_cut,
                handover_state = pending_handover_state,
                pending_handover_cut = NULL,
                pending_handover_state = NULL
          WHERE kind = $1 AND pending_handover_state IS NOT NULL
            AND pending_handover_cut IS NOT DISTINCT FROM $2::uuid`,
        [HANDOVER, checkpoint],
      );
    },
    hasOriginalCut: ({ checkpoint, last }: Head) =>
      one(
        z.boolean(),
        `SELECT EXISTS (
           SELECT FROM private.outside_journal_kinds
            WHERE kind = $1
              AND handover_cut IS NOT DISTINCT FROM $2::uuid
              AND (handover_cut IS NOT NULL) = EXISTS (
                SELECT FROM private.outside_journal_records
                 WHERE kind = $1 AND "position" <= $3
              )
              AND CASE WHEN handover_cut IS NULL THEN coalesce(octet_length(handover_state), 0) = 0
                       ELSE octet_length(handover_state) > 0 END
              AND private.outside_journal_handover_state() IS NOT NULL
         ) AS value`,
        [HANDOVER, checkpoint, last],
      ),
    async verified(
      head: Head,
      records: readonly JournalRecord[],
      target?: string,
    ) {
      const transfers = records.filter(({ kind }) => kind === HANDOVER);

      if (transfers.some(({ position }) => position > head.last)) {
        return false;
      }

      return await one(
        z.boolean(),
        `WITH proof AS MATERIALIZED (SELECT private.outside_journal_handover_state() AS stamp),
         held AS (
           SELECT "position", subject_id, organization_id, recorded_at
             FROM private.outside_journal_records WHERE kind = $1 AND "position" >= $2
         ), expected AS (
           SELECT * FROM jsonb_to_recordset($3::jsonb)
             AS r("position" bigint, subject uuid, organization uuid, "recordedAt" timestamptz)
         )
         SELECT EXISTS (
           SELECT FROM private.outside_journal_kinds k, proof
            WHERE k.kind = $1 AND k.generation > 0 AND proof.stamp IS NOT NULL
              AND k.handover_cut IS NOT DISTINCT FROM $4::uuid
              AND ($5::text IS NULL OR k.handover_cut IS NULL OR k.verified_target = $5)
              AND CASE WHEN k.handover_cut IS NULL THEN proof.stamp = ''::bytea
                       ELSE proof.stamp = k.handover_state END
              AND NOT EXISTS ((TABLE held EXCEPT ALL TABLE expected) UNION ALL (TABLE expected EXCEPT ALL TABLE held))
         ) AS value`,
        [
          HANDOVER,
          head.first,
          JSON.stringify(transfers),
          head.checkpoint,
          target,
        ],
      );
    },
    async lockSources() {
      await db.query(
        "LOCK TABLE private.outside_journal_sources IN SHARE MODE",
      );
    },
    async complete(
      kinds: readonly string[],
      generation: number,
      target: string | null,
    ) {
      await db.query(
        `UPDATE private.outside_journal_kinds
            SET generation = CASE WHEN kind = ANY($1::text[]) THEN $2 ELSE least(generation, $2 - 1) END,
                verified_target = CASE WHEN kind = $3 AND kind = ANY($1::text[]) THEN $4 END
          WHERE kind = ANY($1::text[]) OR kind = $3`,
        [kinds, generation, HANDOVER, target],
      );
    },
    async proof(journal: string): Promise<Receipt[]> {
      const { rows } = await db.query(
        `SELECT "position", digest FROM private.outside_journal_proofs WHERE journal_id = $1`,
        [journal],
      );

      return z
        .array(z.object({ position: count, digest: z.string() }))
        .parse(rows);
    },
    async keepProof(journal: string, { position, digest }: Receipt) {
      await db.query(
        `INSERT INTO private.outside_journal_proofs (journal_id, "position", digest)
         VALUES ($1, $2, $3)
         ON CONFLICT (journal_id) DO UPDATE
           SET "position" = excluded."position", digest = excluded.digest`,
        [journal, position, digest],
      );
    },
    async ownDecisions() {
      await db.query(
        "UPDATE private.outside_journal_records SET replayed = false WHERE replayed",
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
          WHERE "position" >= $1 AND NOT left_out AND kind <> $2`,
        [first, HANDOVER],
      );
    },
    async requeueUnpublishedTransfers(storedThrough: number) {
      await db.query(
        `UPDATE private.outside_journal_records SET "position" = NULL
          WHERE "position" > $1 AND NOT left_out AND kind = $2`,
        [storedThrough, HANDOVER],
      );
    },

    async recordsAfter(position: number): Promise<JournalRecord[]> {
      const { rows } = await db.query(
        `SELECT "position", kind, organization_id AS organization, subject_id AS subject,
                related_id AS related,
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
            organization: z.string().nullable(),
            subject: z.string(),
            related: z.string().nullable(),
            recordedAt: z.iso.datetime(),
          }),
        )
        .parse(rows)
        .map(({ related, ...record }) =>
          related === null ? record : { ...record, related },
        );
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
    async apply(
      record: JournalRecord,
      { leaveOut, superseded, source }: Context,
    ): Promise<Outcome> {
      if (isIdentity(record.kind)) {
        return await one(
          outcome,
          "SELECT private.outside_journal_apply_identity($1, $2, $3, $4, $5, $6, $7, $8, $9) AS value",
          [
            record.position,
            record.kind,
            record.organization,
            record.subject,
            record.related,
            record.recordedAt,
            superseded,
            source?.login,
            source?.organization,
          ],
        );
      }

      const answer = await one(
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
      );

      return { answer };
    },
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
