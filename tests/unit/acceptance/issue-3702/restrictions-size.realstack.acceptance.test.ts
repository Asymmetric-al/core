import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { rowsIn } from "./openings-harness";
import {
  FOOD_CENTS,
  decideTerms,
  previewRelease,
  readRestrictions,
  releaseOf,
  releasing,
  restrictionBooks,
  sendRelease,
  settleAll,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";
import { copied, onEach } from "./restrictions-size-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const RESTRICTIONS = 60;

const COST = 5025;

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how long the restrictions of large books take",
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

    const largeBooks = async (
      {
        expenses,
        corrected,
        neighbours,
      }: { expenses: number; corrected: number; neighbours: number },
      run: (books: Restricted, first: Restriction) => Promise<void>,
    ) =>
      await inTx(db, async () => {
        const books = await restrictionBooks(db, {});
        const { org, relief } = books;
        const seed = await decideTerms(db, org, relief, "Seed", "purpose");
        const template = await spent(db, books, relief, COST, month(-3));
        await settleAll(db);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await onEach(db, (table) => `ALTER TABLE ${table} DISABLE TRIGGER ALL`);
        await db.query(
          `INSERT INTO private.accounting_terms_decisions
           SELECT (jsonb_populate_record(d, jsonb_build_object(
                    'terms_key', encode(sha256(convert_to('terms ' || n, 'UTF8')), 'hex'),
                    'command_id', gen_random_uuid()))).*
             FROM private.accounting_terms_decisions AS d, generate_series(1, $3::int) AS n
            WHERE d.tenant_id = $1 AND d.terms_key = $2`,
          [org.tenant, seed.key, RESTRICTIONS],
        );
        await db.query(
          `CREATE TEMP TABLE bulk ON COMMIT DROP AS
           SELECT gen_random_uuid() AS id, NULL::uuid AS corrects, 'gift' AS kind, n,
                  $1::date AS day, 1000000 AS cents,
                  encode(sha256(convert_to('terms ' || n, 'UTF8')), 'hex') AS key
             FROM generate_series(1, $3::int) AS n
           UNION ALL
           SELECT gen_random_uuid(), NULL, 'cost', n, $2::date + n % 20, $5::int, NULL
             FROM generate_series(1, $4::int) AS n`,
          [month(-1), month(-3), RESTRICTIONS, expenses, COST],
        );
        await db.query(
          `INSERT INTO bulk
           SELECT gen_random_uuid(), b.id, 'lower', b.n, $1, 1000, NULL
             FROM bulk AS b WHERE b.kind = 'cost' AND b.n <= $2`,
          [month(-2), corrected],
        );

        for (let count = 0; count < neighbours; count += 1) {
          await copied(db, books, template, crypto.randomUUID());
        }

        await onEach(db, (table) => `ANALYZE ${table}`);
        await copied(db, books, template, org.tenant);
        await onEach(db, (table) => `ALTER TABLE ${table} ENABLE TRIGGER ALL`);

        if (neighbours === 0) {
          await onEach(db, (table) => `ANALYZE ${table}`);
        }

        const { rows } = await db.query(
          "SELECT key FROM bulk WHERE kind = 'gift' ORDER BY key COLLATE \"C\" LIMIT 1",
        );

        await run(books, { fund: relief, key: readText(readRow(rows[0]).key) });
      });

    it.each([
      [
        "while nobody decided the rule on earlier expenses and many of those were corrected",
        { expenses: 5000, corrected: 1000, neighbours: 0 },
      ],
      [
        "when the database has not counted their rows yet",
        { expenses: 5000, corrected: 200, neighbours: 10 },
      ],
    ])(
      "stays within the time a statement of a signed-in person gets, %s",
      async (name, size) =>
        await largeBooks(size, async (books, first) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, COST, month(0));
          await role(db, null);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();
          const answer = await readRestrictions(db, org);
          const listed = performance.now();
          const release = releaseOf(first, [{ entry: cost, cents: COST }]);
          const { refusals } = await previewRelease(db, org, release);
          const previewed = performance.now();
          const args = await releasing(db, org, release);
          const asked = performance.now();
          await expect(sendRelease(db, org, args)).resolves.toMatchObject({
            outcome: "applied",
          });
          const sent = performance.now();
          process.stdout.write(
            `${name}: page ${Math.round(listed - started)} ms, preview ${Math.round(previewed - listed)} ms, posting ${Math.round(sent - asked)} ms\n`,
          );
          expect(refusals).toStrictEqual([]);
          expect(answer).toMatchObject({ due_amount: FOOD_CENTS + COST });
          expect(
            rowsIn(answer.restrictions).filter(
              ({ waits_for_rule: waits }) => Number(waits) > 0,
            ),
          ).toHaveLength(49);
          await settleAll(db);
        }),
      300_000,
    );
  },
);
