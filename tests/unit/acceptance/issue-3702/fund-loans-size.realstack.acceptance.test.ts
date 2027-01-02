import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { free, moved, transferOf } from "./fund-transfers-harness";
import { restrictionBooks, settleAll } from "./restrictions-harness";

const TABLES = [
  "private.accounting_fund_loans",
  "private.accounting_entries",
  "private.accounting_entry_lines",
];

describe.skipIf(!ADMIN_URL)("AL-3702: the size of the loan register", () => {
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

  it(
    "lists 1000 loans with 5000 entries and checks repayment beside 100,000 other entries in under a second each",
    () =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, general, relief } = books;

        const loan = await moved(
          db,
          org,
          transferOf(books, free(general), relief, 500, { act: "loan" }),
        );

        const repayment = transferOf(books, free(relief), general, 100, {
          act: "repayment",
          loan_id: loan,
        });

        for (let i = 0; i < 4; i += 1) {
          await moved(db, org, repayment);
        }

        await settleAll(db);
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        for (const table of TABLES) {
          await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ALL`);
        }

        await db.query(
          `CREATE TEMP TABLE more_loans ON COMMIT DROP AS SELECT gen_random_uuid() AS id FROM generate_series(1,999)`,
        );

        await db.query(
          `INSERT INTO private.accounting_fund_loans

      SELECT (jsonb_populate_record(a,jsonb_build_object('id',m.id,'command_id',m.id))).*
        FROM private.accounting_fund_loans a, more_loans m WHERE a.id=$1`,
          [loan],
        );

        await db.query(
          `CREATE TEMP TABLE more_entries ON COMMIT DROP AS
      SELECT e.id AS source, m.id AS loan_id, CASE WHEN e.id=e.loan_id THEN m.id ELSE gen_random_uuid() END AS id
        FROM private.accounting_entries e, more_loans m WHERE e.loan_id=$1`,
          [loan],
        );
        await db.query(
          `INSERT INTO private.accounting_entries
      SELECT (jsonb_populate_record(e,jsonb_build_object('id',m.id,'command_id',m.id,'loan_id',m.loan_id,'content_seal',gen_random_uuid()))).*
        FROM private.accounting_entries e JOIN more_entries m ON m.source=e.id WHERE e.tenant_id=$1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.accounting_entry_lines
      SELECT (jsonb_populate_record(l,jsonb_build_object('entry_id',m.id))).*
        FROM private.accounting_entry_lines l JOIN more_entries m ON m.source=l.entry_id WHERE l.tenant_id=$1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.accounting_entries
      SELECT (jsonb_populate_record(e,jsonb_build_object('id',gen_random_uuid(),'command_id',gen_random_uuid(),
                 'tenant_id', $2::uuid,'loan_id',NULL,'content_seal',gen_random_uuid()))).*
        FROM private.accounting_entries e, generate_series(1,100000) WHERE e.id=$1`,
          [loan, randomUUID()],
        );

        for (const table of TABLES) {
          await db.query(`ALTER TABLE ${table} ENABLE TRIGGER ALL`);
          await db.query(`ANALYZE ${table}`);
        }

        const measure = async (call: string, values: unknown[]) => {
          const result = await asCaller(
            db,
            org.finance,
            `EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT public.${call}`,
            [org.tenant, org.entity, ...values],
          );

          if (!result.ok) {
            throw new Error(result.message);
          }

          const plans = result.rows[0]?.["QUERY PLAN"];

          if (!Array.isArray(plans)) {
            throw new TypeError("Expected a query plan");
          }

          const plan = readRow(plans[0]);
          const ms = Number(plan["Execution Time"]);
          process.stdout.write(
            `${call} ${ms}ms, ${JSON.stringify(plan.Plan)}\n`,
          );

          return ms;
        };

        await expect(
          measure("read_fund_loans($1,$2)", []),
        ).resolves.toBeLessThan(1000);
        await expect(
          measure("preview_fund_transfer($1,$2,$3)", [repayment]),
        ).resolves.toBeLessThan(1000);

        const result = await asCaller(
          db,
          org.finance,
          `SELECT jsonb_array_length(r->'loans') AS loans,
        (SELECT sum(jsonb_array_length(a->'entry_ids'))::integer FROM jsonb_array_elements(r->'loans') a) AS entries,
        public.preview_fund_transfer($1,$2,$3)->'refusals' AS refused FROM public.read_fund_loans($1,$2) r`,
          [org.tenant, org.entity, repayment],
        );

        if (!result.ok) {
          throw new Error(result.message);
        }

        expect(result.rows[0]).toMatchObject({
          loans: 1000,
          entries: 5000,
          refused: [],
        });
      }),
    300_000,
  );
});
