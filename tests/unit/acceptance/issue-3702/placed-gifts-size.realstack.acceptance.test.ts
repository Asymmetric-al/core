import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, spending } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  FOR_A_PURPOSE,
  answered,
  lineKey,
  onlyLine,
  placed,
  placedBooks,
  placedIn,
  readPlaced,
} from "./placed-gifts-harness";
import {
  dueIn,
  previewRelease,
  readRestrictions,
  releaseOf,
  settleAll,
} from "./restrictions-harness";
import { copied, onEach } from "./restrictions-size-harness";

const LIMIT_MS = 8000;

const RESTRICTIONS = 500;

const EXPENSES = 1000;

const COST = 5025;

const COPIED = [
  "public.posted_gifts",
  "public.posted_gift_lines",
  "public.donation_intake_lines",
  "public.audit_logs",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how long a Fund with many gifts that staff placed takes",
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

    const decidedAll = async (org: Books) => {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = 'replica'");

      const { rowCount } = await db.query(
        `INSERT INTO private.accounting_terms_decisions
         SELECT (jsonb_populate_record(d, jsonb_build_object(
                  'terms_key', 'line:' || l.id, 'read_from_line_id', l.id,
                  'command_id', gen_random_uuid()))).*
           FROM private.accounting_terms_decisions AS d, public.posted_gift_lines AS l
          WHERE l.tenant_id = $1
            AND d.command_id = (
              SELECT command_id FROM private.accounting_terms_decisions
               WHERE tenant_id = $1 LIMIT 1)
            AND NOT EXISTS (
              SELECT 1 FROM private.accounting_terms_decisions AS o
               WHERE o.tenant_id = $1 AND o.read_from_line_id = l.id)`,
        [org.tenant],
      );

      await db.query("SET LOCAL session_replication_role = 'origin'");

      return rowCount;
    };

    async function repeated(gift: string, count: number) {
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(
        `CREATE TEMP TABLE again ON COMMIT DROP AS
         SELECT g.id AS source, gen_random_uuid() AS id, gen_random_uuid() AS donation,
                gen_random_uuid() AS staged
           FROM public.posted_gifts AS g, generate_series(1, $2::int)
          WHERE g.id = $1`,
        [gift, count],
      );
      await db.query(
        `INSERT INTO public.posted_gifts
         SELECT (jsonb_populate_record(g, jsonb_build_object(
                  'id', a.id, 'donation_id', a.donation, 'staged_gift_id', a.staged,
                  'source_occurrence_key', a.id))).*
           FROM again AS a JOIN public.posted_gifts AS g ON g.id = a.source`,
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines
         SELECT (jsonb_populate_record(l, jsonb_build_object(
                  'id', gen_random_uuid(), 'posted_gift_id', a.id))).*
           FROM again AS a JOIN public.posted_gift_lines AS l ON l.posted_gift_id = a.source`,
      );
      await db.query(
        `INSERT INTO public.donation_intake_lines
         SELECT (jsonb_populate_record(i, jsonb_build_object(
                  'id', gen_random_uuid(), 'donation_id', a.donation))).*
           FROM again AS a
           JOIN public.posted_gifts AS g ON g.id = a.source
           JOIN public.donation_intake_lines AS i ON i.donation_id = g.donation_id`,
      );
      await db.query(
        `INSERT INTO public.audit_logs
         SELECT (jsonb_populate_record(l, jsonb_build_object(
                  'id', gen_random_uuid(), 'resource_id', a.staged))).*
           FROM again AS a
           JOIN public.posted_gifts AS g ON g.id = a.source
           JOIN public.audit_logs AS l ON l.resource_id = g.staged_gift_id::text`,
      );
      await db.query("SET LOCAL session_replication_role = 'origin'");

      for (const table of COPIED) {
        await db.query(`ANALYZE ${table}`);
      }
    }

    const timed = async <Answer>(run: () => Promise<Answer>) => {
      const started = performance.now();
      const answer = await run();

      return { answer, spent: Math.round(performance.now() - started) };
    };

    const pageOf = (org: Books, relief: string, skip = 0) =>
      timed(() => placedIn(db, org, relief, { p_skip: skip }));

    it.each([1000, 10_000])(
      "reads a Fund with %i of them in less than half the time a statement of a signed-in person gets, 100 at a time, and takes 100 answers at once",
      async (count) =>
        await inTx(db, async () => {
          const { org, relief } = await placedBooks(db);

          const { gift } = await placed(
            db,
            org,
            dayIn(-1, 12),
            [{ amount: 1000 }],
            [{ amount: 1000, fund: relief }],
          );

          await repeated(gift, count - 1);
          await role(db, null);
          await db.query(`SET LOCAL statement_timeout = ${LIMIT_MS}`);
          const funds = await timed(() => readPlaced(db, org));
          expect(funds.answer).toMatchObject({
            funds: [{ to_decide: count, waiting: [{ gifts: count }] }],
          });

          const first = await pageOf(org, relief);
          expect(first.answer).toHaveLength(100);
          const last = await pageOf(org, relief, count - 50);
          expect(last.answer).toHaveLength(50);

          const moreAfter = async (skip: number) =>
            (await readPlaced(db, org, { p_fund_id: relief, p_skip: skip }))
              .more;

          await expect(moreAfter(0)).resolves.toBe(true);
          await expect(moreAfter(count - 101)).resolves.toBe(true);
          await expect(moreAfter(count - 100)).resolves.toBe(false);

          const answers = await timed(() =>
            answered(
              db,
              org,
              relief,
              first.answer.map(({ terms_key: key }) => String(key)),
              FOR_A_PURPOSE,
            ),
          );

          const after = await pageOf(org, relief);
          expect(after.answer).toHaveLength(100);
          expect(
            after.answer.some(({ terms_key: key }) =>
              first.answer.some(({ terms_key: old }) => old === key),
            ),
          ).toBe(false);
          await expect(decidedAll(org)).resolves.toBe(count - 100);
          const settled = await pageOf(org, relief);
          expect(settled.answer).toHaveLength(100);
          expect(settled.answer).toMatchObject([
            { decisions: [{ version: 1 }] },
            ...settled.answer.slice(1),
          ]);
          process.stdout.write(
            `${count} gifts: Funds ${funds.spent} ms, first page ${first.spent} ms, last page ${last.spent} ms, 100 answers ${answers.spent} ms, page afterwards ${after.spent} ms, all decided ${settled.spent} ms\n`,
          );
          expect(
            Math.max(
              funds.spent,
              first.spent,
              last.spent,
              after.spent,
              settled.spent,
            ),
          ).toBeLessThan(LIMIT_MS / 2);
        }),
      120_000,
    );

    it("shows 500 open restrictions of placed gifts, and what a release of one does, within the time a statement of a signed-in person gets", async () => {
      await inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const books = {
          org,
          relief,
          bank: await accountFor(db, org, "bank"),
          income: await accountFor(db, org, "other_income"),
          expense: await accountFor(db, org, "expense"),
        };

        const { gift } = await placed(
          db,
          org,
          dayIn(-1, 1),
          [{ amount: 1000 }],
          [{ amount: 1000, fund: relief }],
        );

        await answered(
          db,
          org,
          relief,
          [lineKey(await onlyLine(db, gift))],
          FOR_A_PURPOSE,
        );
        await repeated(gift, RESTRICTIONS - 1);
        await expect(decidedAll(org)).resolves.toBe(RESTRICTIONS - 1);

        const template = await posted(db, org, {
          entry_date: month(-1),
          entry_kind: "ordinary",
          reason: "Tents.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: spending(books, relief, COST),
        });

        await settleAll(db);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `CREATE TEMP TABLE bulk ON COMMIT DROP AS
           SELECT gen_random_uuid() AS id, NULL::uuid AS corrects, 'gift' AS kind,
                  $2::date AS day, 1000 AS cents, terms_key AS key
             FROM private.accounting_terms_decisions
            WHERE tenant_id = $1
           UNION ALL
           SELECT gen_random_uuid(), NULL, 'cost', $2::date + n % 20, $4::int, NULL
             FROM generate_series(1, $3::int) AS n`,
          [org.tenant, month(-1), EXPENSES, COST],
        );
        await onEach(db, (table) => `ALTER TABLE ${table} DISABLE TRIGGER ALL`);
        await copied(db, books, template, org.tenant);
        await onEach(db, (table) => `ALTER TABLE ${table} ENABLE TRIGGER ALL`);
        await onEach(db, (table) => `ANALYZE ${table}`);

        const [due] = await dueIn(db, org, relief);

        if (!due?.entry) {
          throw new Error("Expected a release that is due");
        }

        const release = releaseOf({ fund: relief, key: due.key }, [
          { entry: due.entry, ordinal: 2, cents: due.cents },
        ]);

        await db.query(`SET LOCAL statement_timeout = ${LIMIT_MS}`);
        const page = await timed(() => readRestrictions(db, org));

        const preview = await timed(() => previewRelease(db, org, release));

        process.stdout.write(
          `${RESTRICTIONS} restrictions, ${EXPENSES} expenses: page ${page.spent} ms, preview ${preview.spent} ms\n`,
        );
        expect(preview.answer.refusals).toStrictEqual([]);
        expect(page.answer).toMatchObject({
          due_amount: RESTRICTIONS * 1000,
        });
      });
    }, 300_000);
  },
);
