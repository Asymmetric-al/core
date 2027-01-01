import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import { mapFunds } from "../issue-1041/accounting-release-harness";
import { giftOn } from "../issue-1091/refunds-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  CHANGES,
  CLOSES,
  booksSince,
  month,
  periodAt,
  revisionOf,
} from "./accounting-periods-harness";
import {
  closing,
  fillSlots,
  readClose,
  rowsRead,
  sendClose,
  settleClose,
  unprovenIn,
} from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import { released } from "./posted-gifts-harness";

const GIFTS = 100_000;

const MAX_VISITS_PER_GIFT = 100;

const OPENING = -59;

const MOVED = 48;

const FILLED = [
  "public.posted_gifts",
  "private.accounting_posting_intents",
  "private.accounting_entries",
  "private.accounting_entry_lines",
  "private.accounting_native_preparations",
  CHANGES,
  CLOSES,
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how long the close of a month takes in the fifth year",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const onEach = async (run: (table: string) => string) => {
      for (const table of FILLED) {
        await db.query(run(table));
      }
    };

    it(
      `reads and closes a month of ${GIFTS} gifts and entries without rescanning the full history for each gift`,
      async () =>
        await inTx(db, async () => {
          const org = await effectsKit(db).books({
            confirmed: false,
            ready: true,
          });

          await booksSince(db, -(OPENING + MOVED), org);
          await mapFunds(db, org);
          const gift = await giftOn(db, org, `${month(-1).slice(0, 8)}05`);
          await released(db, org, {}, month(-1));
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query("SET CONSTRAINTS ALL DEFERRED");
          await onEach((table) => `ALTER TABLE ${table} DISABLE TRIGGER ALL`);
          await db.query(
            `UPDATE private.accounting_native_preparations
              SET opening_date = $2 WHERE tenant_id = $1`,
            [org.tenant, month(OPENING)],
          );
          await db.query(
            `CREATE TEMP TABLE bulk ON COMMIT DROP AS
           SELECT gen_random_uuid() AS gift, gen_random_uuid() AS intent, gen_random_uuid() AS entry,
                  ($1::date + make_interval(months => n % 59, days => n % 28))::date AS day
             FROM generate_series(1, $2::int) AS n`,
            [month(OPENING), GIFTS],
          );
          await db.query(
            `INSERT INTO public.posted_gifts
             (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
              fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
           SELECT b.gift, g.tenant_id, 'manual:' || b.gift, 'manual', g.donor_id, g.legal_entity_id,
                  g.amount, 0, g.currency, b.day, 'eligible', 'human'
             FROM public.posted_gifts AS g, bulk AS b WHERE g.id = $1`,
            [gift.gift],
          );
          await db.query(
            `INSERT INTO private.accounting_posting_intents
           SELECT (jsonb_populate_record(i, jsonb_build_object(
                    'id', b.intent, 'posted_gift_id', b.gift, 'accounting_date', b.day,
                    'command_id', gen_random_uuid()))).*
             FROM private.accounting_posting_intents AS i, bulk AS b WHERE i.posted_gift_id = $1`,
            [gift.gift],
          );
          await db.query(
            `CREATE TEMP TABLE template ON COMMIT DROP AS
           SELECT e.id FROM private.accounting_entries AS e
             JOIN private.accounting_posting_intents AS i ON i.id = e.posting_intent_id
            WHERE i.posted_gift_id = $1`,
            [gift.gift],
          );
          await db.query(
            `INSERT INTO private.accounting_entries
           SELECT (jsonb_populate_record(e, jsonb_build_object(
                    'id', b.entry, 'posting_intent_id', b.intent, 'entry_date', b.day,
                    'command_id', gen_random_uuid()))).*
             FROM private.accounting_entries AS e, bulk AS b
            WHERE e.id = (SELECT id FROM template)`,
          );
          await db.query(
            `INSERT INTO private.accounting_entry_lines
           SELECT (jsonb_populate_record(l, jsonb_build_object('entry_id', b.entry))).*
             FROM private.accounting_entry_lines AS l, bulk AS b
            WHERE l.entry_id = (SELECT id FROM template)`,
          );
          await db.query(
            `INSERT INTO ${CHANGES}
             (tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
              to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id)
           SELECT $1, $2, p.preparation, 2 * n + s, ($3::date + make_interval(months => n))::date,
                  (ARRAY['open', 'soft_closed'])[s], (ARRAY['soft_closed', 'hard_closed'])[s],
                  'Planted.', clock_timestamp(), $4, $5, gen_random_uuid()
             FROM private.accounting_native_preparations AS p,
                  generate_series(0, 58) AS n, generate_series(1, 2) AS s
            WHERE p.tenant_id = $1 AND (n < 58 OR s = 1)`,
            [
              org.tenant,
              org.entity,
              month(OPENING),
              org.finance.user,
              org.finance.assignment,
            ],
          );
          await db.query(
            `INSERT INTO ${CLOSES}
             (tenant_id, legal_entity_id, native_preparation, sequence, period_start, entry_count,
              entries_sha256, chain_sha256, content, content_sha256)
           SELECT c.tenant_id, c.legal_entity_id, c.native_preparation, c.sequence, c.period_start,
                  1, repeat('a', 64), repeat('b', 64), v.content,
                  encode(sha256(convert_to(v.content, 'UTF8')), 'hex')
             FROM ${CHANGES} AS c,
                  LATERAL (SELECT jsonb_build_object('cards', jsonb_build_object('accounts', '[]'::jsonb),
                                    'filler', repeat('x', 20000))::text AS content) AS v
            WHERE c.tenant_id = $1 AND c.to_state = 'hard_closed'`,
            [org.tenant],
          );
          await onEach((table) => `ALTER TABLE ${table} ENABLE TRIGGER ALL`);
          await onEach((table) => `ANALYZE ${table}`);
          await expect(periodAt(db, org, month(-1))).resolves.toMatchObject({
            state: "soft_closed",
          });
          await expect(revisionOf(db, org)).resolves.toBe(117);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const before = await rowsRead(db, FILLED);
          const started = performance.now();
          const seen = readRow((await readClose(db, org, month(-1))).view);
          const read = performance.now();
          expect(readInteger(seen.entry_count)).toBeGreaterThan(1600);
          expect(
            rowsIn(seen.findings)
              .filter(({ state }) => state !== "clear")
              .map(({ code }) => readText(code)),
          ).toStrictEqual([]);
          const visited = (await rowsRead(db, FILLED)) - before;
          const args = await closing(db, org, month(-1));
          const reviewing = await rowsRead(db, FILLED);
          const asked = performance.now();
          await expect(sendClose(db, org, args)).resolves.toMatchObject({
            outcome: "applied",
          });
          await settleClose(db);
          const sent = performance.now();
          const checked = (await rowsRead(db, FILLED)) - reviewing;
          await expect(unprovenIn(db, org)).resolves.toHaveLength(58);
          process.stdout.write(
            `read ${Math.round(read - started)} ms (${visited} rows), close ${Math.round(sent - asked)} ms (${checked} rows)\n`,
          );

          for (const visits of [visited, checked]) {
            expect(visits).toBeGreaterThan(0);
            expect(visits).toBeLessThan(MAX_VISITS_PER_GIFT * GIFTS);
          }
        }),
      300_000,
    );
  },
);
