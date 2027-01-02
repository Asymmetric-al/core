import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { addAccount, bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  CHANGES,
  CLOSES,
  month,
  softClose,
} from "./accounting-periods-harness";
import { added, onPaper } from "./bank-accounts-harness";
import {
  applied,
  day,
  imported,
  linking,
  plainDesk,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { closing, sendClose, settleClose } from "./hard-close-harness";
import { behindTheGuards } from "./restore-check-harness";
import { allowAtYearEnd, because, withExceptions } from "./year-end-harness";

const LINES = "private.bank_evidence_observations";

const PREPARATIONS = "private.accounting_native_preparations";

const OPENING = month(-36);

const YEAR_END = month(-1);

const CLOSED_MONTHS = 35;

const MONTHS_WITH_LINES = 24;

const LINES_EACH = 2500;

const FEW = 4;

const MANY = 40;

const READS_OF_BLOCKS = 2;

const AT_MOST_BLOCKS = 1.25;

const AT_MOST_TIMES = 1.5;

const NOISE_MS = 150;

const ROUNDS = { least: 2, most: 8 };

const PLANS = z.tuple([
  z.object({
    Plan: z.object({
      "Shared Hit Blocks": z.number(),
      "Shared Read Blocks": z.number(),
    }),
  }),
]);

interface Taken {
  read: number;
  close: number;
}

const UNLIMITED: Taken = { read: Infinity, close: Infinity };

interface Grown {
  books: Desk;
  accounts: Desk[];
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how long the last month of a year takes with many bank accounts",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const closedMonths = async ({ org }: Desk) => {
      await behindTheGuards(
        db,
        [CHANGES],
        `INSERT INTO ${CHANGES}
           (tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
            to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id)
         SELECT $1, $2, p.preparation, 2 * n + s, ($3::date + make_interval(months => n))::date,
                (ARRAY['open', 'soft_closed'])[s], (ARRAY['soft_closed', 'hard_closed'])[s],
                'Planted.', clock_timestamp(), $4, $5, gen_random_uuid()
           FROM ${PREPARATIONS} AS p,
                generate_series(0, $6::int - 1) AS n, generate_series(1, 2) AS s
          WHERE p.tenant_id = $1`,
        [
          org.tenant,
          org.entity,
          OPENING,
          org.finance.user,
          org.finance.assignment,
          CLOSED_MONTHS,
        ],
      );
      await behindTheGuards(
        db,
        [CLOSES],
        `INSERT INTO ${CLOSES}
           (tenant_id, legal_entity_id, native_preparation, sequence, period_start, entry_count,
            entries_sha256, chain_sha256, content, content_sha256)
         SELECT c.tenant_id, c.legal_entity_id, c.native_preparation, c.sequence, c.period_start,
                0, repeat('a', 64), repeat('b', 64), v.content,
                encode(sha256(convert_to(v.content, 'UTF8')), 'hex')
           FROM ${CHANGES} AS c
          CROSS JOIN (
            SELECT jsonb_agg(jsonb_build_object(
                     'account_id', r.account_id, 'bank_account_id', r.bank_account_id,
                     'status', 'not_reconciled', 'reconciliation_id', r.id, 'difference', $2::int,
                     'reason', 'Planted.', 'unexplained', '[]'::jsonb)) AS list
              FROM private.bank_reconciliations AS r WHERE r.tenant_id = $1
          ) AS x
          CROSS JOIN LATERAL (
            SELECT jsonb_build_object('cards', jsonb_build_object('accounts', '[]'::jsonb),
                     'exceptions', x.list)::text AS content) AS v
          WHERE c.tenant_id = $1 AND c.to_state = 'hard_closed'`,
        [org.tenant, LINES_EACH],
      );
    };

    const grown = async (howMany: number): Promise<Grown> => {
      const books = await plainDesk(db);
      const { org } = books;
      const accounts = [books];

      for (let n = 1; n < howMany; n += 1) {
        const ledger = await added(db, org, String(1010 + n), `Savings ${n}`);
        const bank = await addAccount(db, org, { p_label: `Bank ${n}` });
        await applied(
          db,
          org,
          "link_bank_ledger",
          linking(org, bank, ledger.id),
        );
        accounts.push({ ...books, ledger, bank });
      }

      for (const account of accounts) {
        await onPaper(db, account, { closing: 0, offset: -1 });
      }

      await imported(db, books, [bankRow(day(-1, 2), 1, "The first line")]);
      await allowAtYearEnd(db, org, howMany * LINES_EACH);
      await behindTheGuards(
        db,
        [PREPARATIONS],
        `UPDATE ${PREPARATIONS}
            SET opening_date = $2, fiscal_year_first_month = extract(month FROM $2::date)
          WHERE tenant_id = $1`,
        [org.tenant, OPENING],
      );
      await closedMonths(books);
      await behindTheGuards(
        db,
        [LINES],
        `INSERT INTO ${LINES}
         SELECT (jsonb_populate_record(o, jsonb_build_object(
                  'bank_account_id', r.bank_account_id, 'observation_id', gen_random_uuid(),
                  'bank_date', ($2::date + make_interval(
                    months => (n / 2) % $3::int, days => n % 28))::date,
                  'direction', CASE n % 2 WHEN 1 THEN 'money_in' ELSE 'money_out' END,
                  'description', 'Line ' || n, 'row_number', n + 2,
                  'row_sha256', encode(sha256(convert_to(n::text, 'UTF8')), 'hex')))).*
           FROM ${LINES} AS o
           JOIN private.bank_reconciliations AS r ON r.tenant_id = o.tenant_id
          CROSS JOIN generate_series(1, $4::int) AS n
          WHERE o.tenant_id = $1
            AND (r.bank_account_id <> o.bank_account_id OR n <> 1)`,
        [org.tenant, month(-MONTHS_WITH_LINES), MONTHS_WITH_LINES, LINES_EACH],
      );

      for (const table of [LINES, CHANGES, CLOSES, PREPARATIONS]) {
        await db.query(`ANALYZE ${table}`);
      }

      return { books, accounts };
    };

    const blocksOf = async ({ books: { org } }: Grown) => {
      await role(db, null);
      const read: number[] = [];

      while (read.length < READS_OF_BLOCKS) {
        const { rows } = await db.query(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT * FROM private.close_bank_account_states($1, $2, 1, $3)`,
          [org.tenant, org.entity, YEAR_END],
        );

        const [{ Plan: plan }] = PLANS.parse(readRow(rows[0])["QUERY PLAN"]);
        read.push(plan["Shared Hit Blocks"] + plan["Shared Read Blocks"]);
      }

      return Math.min(...read);
    };

    const once = async ({ books: { org }, accounts }: Grown) => {
      await db.query("SAVEPOINT the_month");
      await softClose(db, org, YEAR_END);
      const started = performance.now();

      const args = await closing(
        db,
        org,
        YEAR_END,
        withExceptions(...accounts.map((account) => because(account))),
      );

      const read = performance.now();
      const answer = await sendClose(db, org, args);
      const closed = performance.now();
      expect(answer).toMatchObject({ outcome: "applied" });
      await settleClose(db);
      await db.query("ROLLBACK TO SAVEPOINT the_month");

      return { read: read - started, close: closed - read };
    };

    const bestOf = async (
      name: string,
      grownBooks: Grown,
      limit: Taken = UNLIMITED,
    ) => {
      const best = { ...UNLIMITED };

      for (
        let round = 1;
        round <= ROUNDS.least ||
        (round <= ROUNDS.most &&
          (best.read >= limit.read || best.close >= limit.close));
        round += 1
      ) {
        const taken = await once(grownBooks);
        best.read = Math.min(best.read, taken.read);
        best.close = Math.min(best.close, taken.close);
      }

      process.stdout.write(
        `${name}: read ${Math.round(best.read)} ms, close ${Math.round(best.close)} ms\n`,
      );

      return best;
    };

    it(
      "reads the same bank totals without building every line again for the summary",
      () =>
        inTx(db, async () => {
          const {
            books: { org },
          } = await grown(1);

          await role(db, null);

          const { rows } = await db.query(
            `WITH details AS (
             SELECT * FROM private.close_bank_account_states($1,$2,1,$3)
           ), summary AS (
             SELECT * FROM private.close_bank_account_states($1,$2,1,$3,false)
           )
           SELECT bool_and((to_jsonb(d) - ARRAY['changes','changes_sha256']) =
                           (to_jsonb(s) - ARRAY['changes','changes_sha256'])) AS same,
                  sum(jsonb_array_length(d.changes))::int AS counted,
                  sum(jsonb_array_length(s.changes))::int AS copied
             FROM details d FULL JOIN summary s USING (account_id)`,
            [org.tenant, org.entity, YEAR_END],
          );

          expect(rows).toEqual([
            { same: true, counted: LINES_EACH, copied: 0 },
          ]);
        }),
      120_000,
    );

    it(
      `does as much for each of ${MANY} bank accounts with ${LINES_EACH} lines as for each of ${FEW}, and no more beside another organization`,
      async () =>
        await inTx(db, async () => {
          const few = await grown(FEW);
          const blocks = await blocksOf(few);
          const taken = await bestOf(`${FEW} bank accounts`, few);
          const many = await grown(MANY);
          const beside = await blocksOf(few);
          const all = await blocksOf(many);
          process.stdout.write(
            `blocks: ${blocks}, beside the others ${beside}, all ${all}\n`,
          );
          expect(beside).toBeLessThan(blocks * AT_MOST_BLOCKS);
          expect(all).toBeLessThan((MANY / FEW) * blocks * AT_MOST_BLOCKS);

          const limit = {
            read: (MANY / FEW) * taken.read * AT_MOST_TIMES + NOISE_MS,
            close: (MANY / FEW) * taken.close * AT_MOST_TIMES + NOISE_MS,
          };

          const slowest = await bestOf(`${MANY} bank accounts`, many, limit);
          expect(slowest.read).toBeLessThan(limit.read);
          expect(slowest.close).toBeLessThan(limit.close);
        }),
      300_000,
    );
  },
);
