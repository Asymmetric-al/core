import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { MONEY_TABLES } from "../issue-1140/occurrences-harness";
import { flush, give, startedOrg } from "../issue-1148/support-cycle-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { behindTheGuards } from "../issue-1148/support-cycle-gifts";
import {
  casesOf,
  check,
  checkpointOf,
  damage,
  dayLater,
  missedGift,
  writtenBefore,
} from "./integrity-harness";

const GIFTS = 60_000;

const GIFTS_OF_ONE_ACCOUNT = 20_000;

const FEWER_GIFTS = 3000;

const GIVEN = "public.posted_gifts";

const GIVEN_LINES = "public.posted_gift_lines";

const [ITEMS, ENTRIES, COVERAGE] = MONEY_TABLES;

const like = (field: string) => `md5(t.${field}::text || n)::uuid`;

const copies = (table: string, gift: string, fields: string) => `
  INSERT INTO ${table}
  SELECT made.*
    FROM ${table} AS t
   CROSS JOIN generate_series(2, $2::int) AS n
   CROSS JOIN LATERAL jsonb_populate_record(t, jsonb_build_object('${gift}', ${like(gift)}, ${fields})) AS made
   WHERE t.${gift} = $1`;

const POSTED = [
  copies(GIVEN, "id", `'source_occurrence_key', 'manual:' || ${like("id")}`),
  copies(GIVEN_LINES, "posted_gift_id", `'id', ${like("id")}`),
];

const ITS_LINE = `'posted_gift_line_id', ${like("posted_gift_line_id")}, 'occurrence_id', ${like("occurrence_id")}`;

const COUNTED = [
  copies(ITEMS, "posted_gift_id", `'id', ${like("id")}`),
  copies(ENTRIES, "posted_gift_id", `'id', ${like("id")}, ${ITS_LINE}`),
  copies(
    COVERAGE,
    "posted_gift_id",
    `'source_id', ${like("source_id")}, ${ITS_LINE}`,
  ),
];

const copied = async (
  db: Client,
  gift: string,
  gifts: number,
  statements: readonly string[],
) => {
  await flush(db);
  await flush(db);

  for (const statement of statements) {
    await behindTheGuards(
      db,
      [GIVEN, GIVEN_LINES, ...MONEY_TABLES],
      statement,
      [gift, gifts],
    );
  }
};

const MOVED = `
  UPDATE ${ENTRIES} SET field_account_id = $2 WHERE posted_gift_id = $1 AND side = 'account'`;

const NEVER_COUNTED = `
  WITH gone AS (
    DELETE FROM pg_statistic
     WHERE starelid IN (SELECT oid FROM pg_class
                         WHERE relnamespace IN ('private'::regnamespace, 'public'::regnamespace))
  )
  UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0
   WHERE relnamespace IN ('private'::regnamespace, 'public'::regnamespace)
     AND relkind IN ('r', 'i')`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1150 checks sixty thousand gifts before any table has statistics",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const manyLike = async (
      gift: string,
      statements: readonly string[],
      gifts = GIFTS,
    ) => {
      await copied(db, gift, gifts, statements);
      await db.query(NEVER_COUNTED);
      await db.query("SET LOCAL statement_timeout = '50s'");
    };

    it(
      "proves them all in one check, and finds what changed in a close that no review works out again",
      () =>
        inTx(db, async () => {
          const { org, ana, cycles } = await startedOrg(db, "2026-01-01");
          const { gift } = await give(db, org, ana.fund, 100, "2026-01-05");
          await manyLike(gift, [...POSTED, ...COUNTED]);
          await cycles.closeNext();
          await give(db, org, ana.fund, 100, "2026-02-05");
          await cycles.closeNext();
          await give(db, org, ana.fund, 100, "2026-03-05");

          await expect(check(db, org)).resolves.toMatchObject({
            outcome: "checked",
            complete: true,
            opened: [],
          });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: true, close: 2 },
          ]);
          await expect(check(db, org)).resolves.toMatchObject({
            outcome: "checked",
            complete: false,
            opened: [],
          });
          await damage(
            db,
            "UPDATE private.field_account_close_items SET timing = 'late' WHERE tenant_id = $1 AND position = 1",
            [org.tenant],
          );
          await dayLater(db, org.tenant);
          await expect(check(db, org)).resolves.toMatchObject({
            outcome: "checked",
            complete: true,
            opened: ["close_differs"],
          });
          await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
            {
              cause: "close_differs",
              subject: "1",
              events: ["opened 1:items,1:manifest"],
            },
          ]);
        }),
      400_000,
    );

    it(
      "finds the one gift that was moved to someone else among twenty thousand of an account",
      () =>
        inTx(db, async () => {
          const { org, ana, water } = await startedOrg(db, "2026-01-01");
          const { gift } = await give(db, org, ana.fund, 100, "2026-01-05");
          await manyLike(gift, [...POSTED, ...COUNTED], GIFTS_OF_ONE_ACCOUNT);
          await writtenBefore(db, org.tenant);
          await expect(check(db, org)).resolves.toMatchObject({
            outcome: "checked",
            opened: [],
          });
          await damage(db, MOVED, [gift, water.account]);
          await expect(check(db, org)).resolves.toMatchObject({
            outcome: "checked",
            opened: ["entries_changed"],
          });
        }),
      240_000,
    );

    it(
      "opens the first hundred cases when nearly nothing is counted, and says how many more there are",
      () =>
        inTx(db, async () => {
          const { org, ana } = await startedOrg(db, "2026-01-01");
          const { gift } = await give(db, org, ana.fund, 100, "2026-01-05");
          await manyLike(gift, POSTED);

          const answer = await check(db, org);

          expect(answer).toMatchObject({
            outcome: "checked",
            complete: true,
            opened: Array.from({ length: 100 }, () => "gift_not_counted"),
          });
          await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
            { proved: true, more: { gift_not_counted: GIFTS - 101 } },
          ]);
        }),
      240_000,
    );
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1150 looks each item up by its key when the statistics know only another organization",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    const held = {
      [GIVEN]: FEWER_GIFTS,
      [ITEMS]: FEWER_GIFTS,
      [ENTRIES]: 2 * FEWER_GIFTS,
    };

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();

      for (const table of [GIVEN, GIVEN_LINES, ...MONEY_TABLES]) {
        await db.query(`ALTER TABLE ${table} SET (autovacuum_enabled = off)`);
      }
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const rowsRead = async () => {
      const { rows } = await db.query(
        `SELECT t.name, coalesce(s.seq_tup_read, 0) + coalesce(s.idx_tup_fetch, 0) AS rows
           FROM unnest($1::text[]) AS t(name)
           JOIN pg_stat_xact_all_tables AS s ON s.relid = t.name::regclass`,
        [Object.keys(held)],
      );

      return new Map(
        readRows(rows).map((row) => [readText(row.name), Number(row.rows)]),
      );
    };

    const readAgain = async <Result>(run: () => Promise<Result>) => {
      await flush(db);
      await flush(db);
      const before = await rowsRead();
      await run();
      const after = await rowsRead();

      return Object.entries(held).flatMap(([table, rows]) => {
        const read = (after.get(table) ?? 0) - (before.get(table) ?? 0);

        return read > 20 * rows
          ? [`${table} ${(read / rows).toFixed(0)} times`]
          : [];
      });
    };

    const unknownOrg = async (statements: readonly string[]) => {
      const known = await startedOrg(db, "2026-01-01");

      for (let gift = 0; gift < 12; gift += 1) {
        await give(db, known.org, known.ana.fund, 100, "2026-01-05");
      }

      await known.cycles.closeNext();
      await check(db, known.org);
      await role(db, null);
      await db.query("ANALYZE");
      await db.query("SET LOCAL max_parallel_workers_per_gather = 0");
      const started = await startedOrg(db, "2026-01-01");
      const { org, ana } = started;
      const { gift } = await give(db, org, ana.fund, 100, "2026-01-05");
      await copied(db, gift, FEWER_GIFTS, statements);

      return { ...started, gift };
    };

    it(
      "while it checks, closes and looks for what changed",
      () =>
        inTx(db, async () => {
          const { org, water, cycles, gift } = await unknownOrg([
            ...POSTED,
            ...COUNTED,
          ]);

          const checked = () => readAgain(() => check(db, org));

          await writtenBefore(db, org.tenant);
          await expect(checked()).resolves.toEqual([]);
          await expect(checked()).resolves.toEqual([]);
          await cycles.closeNext();
          await expect(checked()).resolves.toEqual([]);
          await damage(db, MOVED, [gift, water.account]);
          await expect(checked()).resolves.toEqual([]);
          await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
            { cause: "entries_changed", recurrence: 1 },
          ]);
        }),
      240_000,
    );

    it(
      "while many gifts are missing or damaged, and finance opens the page",
      () =>
        inTx(db, async () => {
          const started = await unknownOrg([...POSTED, ...COUNTED]);
          const { org } = started;
          await writtenBefore(db, org.tenant);
          await check(db, org);
          const missed = await missedGift(db, started);
          await copied(db, missed.gift, 120, POSTED);
          await damage(
            db,
            `UPDATE private.field_account_entries SET amount_minor = amount_minor * 2
              WHERE side = 'account' AND occurrence_id IN (
                SELECT o.id FROM private.field_account_occurrences AS o WHERE o.tenant_id = $1 LIMIT 120)`,
            [org.tenant],
          );
          await expect(readAgain(() => check(db, org))).resolves.toEqual([]);
          const { service } = fieldAccountsFor(db, org.finance);

          await expect(
            readAgain(async () => {
              await expect(
                service.readIntegrityCases({}),
              ).resolves.toMatchObject({
                outcome: "found",
                answer: { hasMore: true, scopes: [{ open: 200 }] },
              });
              await role(db, null);
            }),
          ).resolves.toEqual([]);
        }),
      240_000,
    );
  },
);
