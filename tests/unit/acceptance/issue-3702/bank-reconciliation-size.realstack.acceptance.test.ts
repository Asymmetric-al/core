import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { admitted, bankRow } from "../issue-1086/bank-evidence-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  begun,
  day,
  held,
  imported,
  listing,
  match,
  overview,
  plainDesk,
  send,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";

const ENTRIES = 100_000;

const ROWS = 5000;

const DAYS = ENTRIES / ROWS;

const LAST_DAY = day(-4, DAYS);

const APPLIED = { outcome: "applied" };

const AFTER = 2000;

const ELSEWHERE = 400_000;

const POSTED_CHARACTERS = 1500;

const PLANTED = JSON.stringify({ format: "native_entry.v1" });

const TABLES = ["accounting_entries", "accounting_entry_lines"] as const;

const LIMIT_MS = 4000;

const AT_MOST_TIMES = 1.5;

const NOISE_MS = 150;

const ROUNDS = { least: 3, most: 12 };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: reconciling large books", () => {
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

  const grown = async ({ org, ledger, other, general }: Desk) => {
    await role(db, null);

    for (const table of TABLES) {
      await db.query(`ALTER TABLE private.${table} DISABLE TRIGGER ALL`);
    }

    await db.query(
      `ALTER TABLE private.accounting_entry_lines
         DROP CONSTRAINT accounting_entry_lines_expense_check`,
    );

    await db.query(
      `INSERT INTO private.accounting_entries
         (tenant_id, id, legal_entity_id, native_preparation, origin, entry_kind, entry_date,
          currency, amount, reason, reference, policy_version, policy_sha256, request_sha256,
          content, content_sha256, command_id, posted_at, posted_by, posted_by_assignment_id)
       SELECT $1::uuid, md5('entry ' || $1::uuid::text || n)::uuid, $2, 1, 'by_hand', 'ordinary',
              $3::date + (n - 1) / $6::int, 'usd', 100 + n % $6::int, 'Planted.', 'Line ' || n, 1,
              repeat('0', 64), repeat('0', 64), '${PLANTED}', encode(sha256('${PLANTED}'), 'hex'), gen_random_uuid(),
              now(), $4, $5
         FROM generate_series(1, $7::int) AS n`,
      [
        org.tenant,
        org.entity,
        month(-4),
        org.finance.user,
        org.finance.assignment,
        ROWS,
        ENTRIES,
      ],
    );
    await db.query(
      `INSERT INTO private.accounting_entry_lines
         (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
          fund_id, donor_restriction, expense_function, activity_region)
       SELECT $1::uuid, md5('entry ' || $1::uuid::text || n)::uuid, side.ordinal,
              CASE side.ordinal WHEN 1 THEN $2::uuid ELSE $3::uuid END,
              CASE side.ordinal WHEN 1 THEN 'bank' ELSE 'expense' END,
              CASE WHEN side.is_debit THEN size.cents END,
              CASE WHEN NOT side.is_debit THEN size.cents END, $4,
              CASE side.ordinal WHEN 1 THEN 'not_applicable' ELSE 'without_donor_restrictions' END,
              CASE side.ordinal WHEN 2 THEN 'program' END,
              CASE side.ordinal WHEN 2 THEN 'united_states' END
         FROM generate_series(1, $6::int) AS n
        CROSS JOIN LATERAL (
          SELECT CASE WHEN n > $6::int - $5::int THEN 100 + n % $5::int
                      ELSE 100 + (n - 1) / 2 % 1000 END AS cents,
                 n > $6::int - $5::int OR n % 2 = 1 AS is_in) AS size
        CROSS JOIN LATERAL (
          VALUES (1, size.is_in), (2, NOT size.is_in)) AS side(ordinal, is_debit)`,
      [org.tenant, ledger.id, other.id, general, ROWS, ENTRIES],
    );
    await db.query(
      `INSERT INTO private.accounting_entries
         (tenant_id, id, legal_entity_id, native_preparation, origin, entry_kind, entry_date,
          currency, amount, reason, reference, policy_version, policy_sha256, request_sha256,
          content, content_sha256, command_id, posted_at, posted_by, posted_by_assignment_id)
       SELECT $1::uuid, md5('after ' || $1::uuid::text || n)::uuid, $2, 1, 'by_hand', 'ordinary',
              $3::date + 1 + n % 7, 'usd', 90000 + n, 'After.', 'After ' || n, 1,
              repeat('0', 64), repeat('0', 64), '${PLANTED}', encode(sha256('${PLANTED}'), 'hex'), gen_random_uuid(),
              now(), $4, $5
         FROM generate_series(1, $6::int) AS n`,
      [
        org.tenant,
        org.entity,
        LAST_DAY,
        org.finance.user,
        org.finance.assignment,
        AFTER,
      ],
    );
    await db.query(
      `INSERT INTO private.accounting_entry_lines
         (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
          fund_id, donor_restriction, expense_function, activity_region)
       SELECT $1::uuid, md5('after ' || $1::uuid::text || n)::uuid, side.ordinal,
              CASE side.ordinal WHEN 1 THEN $2::uuid ELSE $3::uuid END,
              CASE side.ordinal WHEN 1 THEN 'bank' ELSE 'expense' END,
              CASE side.ordinal WHEN 1 THEN 90000 + n END,
              CASE side.ordinal WHEN 2 THEN 90000 + n END, $4,
              CASE side.ordinal WHEN 1 THEN 'not_applicable' ELSE 'without_donor_restrictions' END,
              CASE side.ordinal WHEN 2 THEN 'program' END,
              CASE side.ordinal WHEN 2 THEN 'united_states' END
         FROM generate_series(1, $5::int) AS n
        CROSS JOIN (VALUES (1), (2)) AS side(ordinal)`,
      [org.tenant, ledger.id, other.id, general, AFTER],
    );

    for (const table of TABLES) {
      await db.query(`ALTER TABLE private.${table} ENABLE TRIGGER ALL`);
      await db.query(`ANALYZE private.${table}`);
    }
  };

  const grownElsewhere = async ({ org, other, general }: Desk) => {
    await role(db, null);

    for (const table of TABLES) {
      await db.query(`ALTER TABLE private.${table} DISABLE TRIGGER ALL`);
      await db.query(
        `ALTER TABLE private.${table} SET (autovacuum_enabled = false)`,
      );
    }

    await db.query(
      `INSERT INTO private.accounting_entries
         (tenant_id, id, legal_entity_id, native_preparation, origin, entry_kind, entry_date,
          currency, amount, reason, correction, corrects_entry_id, policy_version, policy_sha256,
          request_sha256, content, content_sha256, command_id, posted_at, posted_by,
          posted_by_assignment_id)
       SELECT $1::uuid, md5('elsewhere ' || $1::uuid::text || n)::uuid, $2, 1, 'by_hand',
              'ordinary', $3::date + n % 90, 'usd', 100, 'Elsewhere.',
              CASE n % 20 WHEN 0 THEN 'reversal' WHEN 10 THEN 'adjustment' END,
              CASE WHEN n % 10 = 0
                THEN md5('elsewhere ' || $1::uuid::text || (n - 1))::uuid END,
              1, repeat('0', 64), repeat('0', 64), planted.content,
              encode(sha256(planted.content::bytea), 'hex'), gen_random_uuid(), now(), $4, $5
         FROM generate_series(1, $7::int) AS n
        CROSS JOIN (
          SELECT jsonb_build_object('format', 'native_entry.v1', 'text', repeat('x', $6::int))::text
        ) AS planted(content)`,
      [
        org.tenant,
        org.entity,
        month(-4),
        org.finance.user,
        org.finance.assignment,
        POSTED_CHARACTERS,
        ELSEWHERE,
      ],
    );
    await db.query(
      `INSERT INTO private.accounting_entry_lines
         (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
          fund_id, donor_restriction, expense_function, activity_region)
       SELECT $1::uuid, md5('elsewhere ' || $1::uuid::text || n)::uuid, side.ordinal, $2::uuid,
              'expense', side.debit, side.credit, $3, 'without_donor_restrictions', 'program',
              'united_states'
         FROM generate_series(1, $4::int) AS n
        CROSS JOIN (VALUES (1, 100, NULL), (2, NULL, 100)) AS side(ordinal, debit, credit)`,
      [org.tenant, other.id, general, ELSEWHERE],
    );

    for (const table of TABLES) {
      await db.query(`ALTER TABLE private.${table} ENABLE TRIGGER ALL`);
      await db.query(
        `DELETE FROM pg_catalog.pg_statistic
          WHERE starelid = 'private.${table}'::regclass`,
      );
    }
  };

  const settledDay = async ({ org, bank }: Desk, offset: number) => {
    const id = await begun(db, org, bank, {
      end_date: day(-4, offset),
      closing_balance: 0,
    });

    await role(db, null);
    await db.query(
      `INSERT INTO private.bank_reconciliation_members
         (tenant_id, reconciliation_id, group_id, place, entry_id, ordinal)
       SELECT $1::uuid, $2::uuid, md5('pair ' || $1::uuid::text || (n - 1) / 2)::uuid,
              1 + (n - 1) % 2, md5('entry ' || $1::uuid::text || n)::uuid, 1
         FROM generate_series(($3::int - 1) * $4::int + 1, $3::int * $4::int) AS n`,
      [org.tenant, id, offset, ROWS],
    );
    await expect(settle(db, org, id, "finish")).resolves.toMatchObject(APPLIED);
  };

  it("reads, matches and finishes the next statement of an account with 100,000 lines, 95,000 of them reconciled, with 2,000 more in the week after, beside 400,000 other entries", async () => {
    await db.query("BEGIN");
    const books = await plainDesk(db);
    const { org, bank } = books;
    await role(db, null);
    await db.query("COMMIT");
    await grown(books);
    await db.query("BEGIN");

    for (let offset = 1; offset < DAYS; offset += 1) {
      await settledDay(books, offset);
    }

    await role(db, null);
    await db.query("COMMIT");
    await db.query("ANALYZE private.bank_reconciliation_members");
    await db.query("BEGIN");
    await imported(
      db,
      books,
      Array.from({ length: ROWS }, (_, index) => {
        const n = ENTRIES - ROWS + index + 1;

        return bankRow(LAST_DAY, 100 + (n % ROWS), "Deposit", {
          reference: `Line ${n}`,
        });
      }),
    );
    await role(db, null);
    await db.query("COMMIT");
    await db.query("ANALYZE private.bank_evidence_observations");
    await db.query("BEGIN");
    const times: string[] = [];

    const timed = async <Answer>(name: string, run: () => Promise<Answer>) => {
      const started = performance.now();
      const answer = await run();
      const taken = performance.now() - started;
      times.push(`${name}: ${Math.round(taken)} ms`);
      expect(taken, name).toBeLessThan(LIMIT_MS);

      return answer;
    };

    const readsOf = (id: string) => ({
      page: () => shown(db, org, id),
      proposals: async () => {
        await role(db, null);
        await db.query(
          "SELECT count(*) FROM private.bank_reconciliation_proposals($1, $2)",
          [org.tenant, id],
        );
      },
      "bank list": () =>
        send(
          db,
          org,
          "read_bank_reconciliation_list",
          listing(org, id, "bank", { p_only_open: true, p_limit: 50 }),
        ),
    });

    const bestOf = async (
      state: string,
      id: string,
      limits: Record<string, number> = {},
    ) => {
      const best: Record<string, number> = {};

      for (const [name, read] of Object.entries(readsOf(id))) {
        best[name] = Infinity;

        for (
          let round = 1;
          round <= ROUNDS.least ||
          (round <= ROUNDS.most &&
            (best[name] ?? 0) >= (limits[name] ?? Infinity));
          round += 1
        ) {
          const started = performance.now();
          await timed<unknown>(`${name}, ${state}, ${round}`, read);
          best[name] = Math.min(best[name] ?? 0, performance.now() - started);
        }
      }

      return best;
    };

    const closing = ROWS * 100 + ((ROWS - 1) * ROWS) / 2;

    const id = await timed("begin", () =>
      begun(db, org, bank, {
        end_date: LAST_DAY,
        closing_balance: closing,
      }),
    );

    const before = await shown(db, org, id);
    expect(before).toMatchObject({
      figures: { rows: ROWS, rows_open: ROWS, bank_off: 0 },
      proposals: { total: ROWS },
    });

    const [lost] = rowsIn(readRow(before.proposals).shown);

    if (!lost) {
      throw new Error("Expected a proposal");
    }

    await expect(
      match(db, org, id, [
        together(
          [readText(lost.observation_id)],
          [{ entry: readText(lost.entry_id) }],
        ),
      ]),
    ).resolves.toMatchObject(APPLIED);
    await admitted(
      db,
      org,
      {
        account: bank,
        rows: [
          bankRow(LAST_DAY, readInteger(lost.amount), "Deposit, reworded", {
            reference: readText(lost.bank_reference),
          }),
        ],
      },
      { p_accepts_changes: true },
    );

    const limits = Object.fromEntries(
      Object.entries(await bestOf("alone", id)).map(([name, taken]) => [
        name,
        taken * AT_MOST_TIMES + NOISE_MS,
      ]),
    );

    await role(db, null);
    await db.query("COMMIT");
    await db.query("BEGIN");
    await grownElsewhere(books);
    await db.query("COMMIT");
    await db.query("CREATE EXTENSION pgstattuple WITH SCHEMA public");

    const { rows: levels } = await db.query(
      `SELECT newest.tree_level - books.tree_level AS more
         FROM public.pgstatindex('private.accounting_entries_newest_idx') AS newest,
              public.pgstatindex('private.accounting_entries_books_key') AS books`,
    );

    expect(levels).toEqual([{ more: 1 }]);
    await db.query("BEGIN");

    const unknown = await bestOf("no statistics", id, limits);
    await role(db, null);
    await db.query("COMMIT");

    for (const table of TABLES) {
      await db.query(`VACUUM ANALYZE private.${table}`);
    }

    await db.query("BEGIN");
    const known = await bestOf("fresh statistics", id, limits);
    process.stdout.write(`${times.join("\n")}\n`);

    for (const taken of [unknown, known]) {
      for (const [name, limit] of Object.entries(limits)) {
        expect(taken[name], name).toBeLessThan(limit);
      }
    }

    await expect(shown(db, org, id)).resolves.toMatchObject({
      figures: { rows_open: ROWS, matches_broken: 1 },
      proposals: { total: ROWS - 1 },
    });

    const { broken_matches: broken } = await shown(db, org, id);
    await expect(
      timed("take the broken match apart", () =>
        match(db, org, id, [], z.array(z.string()).parse(broken)),
      ),
    ).resolves.toMatchObject(APPLIED);

    const work = await shown(db, org, id);
    expect(work).toMatchObject({
      figures: { rows: ROWS, rows_open: ROWS, bank_off: 0 },
      proposals: { total: ROWS },
    });

    const list = async (name: string, extra: JsonObject) =>
      await timed(name, () =>
        send(
          db,
          org,
          "read_bank_reconciliation_list",
          listing(org, id, name.startsWith("bank") ? "bank" : "books", {
            p_limit: 50,
            ...extra,
          }),
        ),
      );

    await list("bank list", {});
    await list("books list", {});
    await list("bank list, last page", { p_offset: ROWS - 50 });
    await expect(
      list("books list, open, by amount", {
        p_only_open: true,
        p_amount: 4321,
      }),
    ).resolves.toMatchObject({ total: 1 });

    const certain = rowsIn(readRow(work.proposals).shown).map((one) =>
      together(
        [readText(one.observation_id)],
        [{ entry: readText(one.entry_id) }],
      ),
    );

    expect(certain.length).toBeGreaterThan(20);
    await expect(
      timed("match what is certain", () => match(db, org, id, certain)),
    ).resolves.toMatchObject(APPLIED);
    await role(db, null);
    await db.query(
      `INSERT INTO private.bank_reconciliation_members
         (tenant_id, reconciliation_id, group_id, place, observation_id, entry_id, ordinal)
       SELECT $1::uuid, $2::uuid, md5('match ' || o.observation_id::text)::uuid, side.place,
              CASE WHEN side.place = 1 THEN o.observation_id END,
              CASE WHEN side.place = 2 THEN e.id END,
              CASE WHEN side.place = 2 THEN 1 END
         FROM private.bank_evidence_observations AS o
         JOIN private.accounting_entries AS e
           ON e.tenant_id = o.tenant_id AND e.reference = o.bank_reference
           AND NOT EXISTS (SELECT 1 FROM private.bank_evidence_observations AS n
                            WHERE n.tenant_id = $1 AND n.supersedes_observation_id = o.observation_id)
        CROSS JOIN (VALUES (1), (2)) AS side(place)
        WHERE o.tenant_id = $1
          AND NOT EXISTS (SELECT 1 FROM private.bank_reconciliation_members AS m
                           WHERE m.tenant_id = $1 AND m.observation_id = o.observation_id)`,
      [org.tenant, id],
    );
    await expect(
      timed("page, all matched", () => shown(db, org, id)),
    ).resolves.toMatchObject({
      figures: { rows_open: 0, lines_open: 0, books_off: 0 },
    });
    await expect(
      timed("matches list, by amount", () =>
        send(
          db,
          org,
          "read_bank_reconciliation_list",
          listing(org, id, "matches", { p_amount: 4321, p_limit: 50 }),
        ),
      ),
    ).resolves.toMatchObject({ total: 1 });
    await expect(
      timed("finish", () => settle(db, org, id, "finish")),
    ).resolves.toMatchObject(APPLIED);
    await timed("read what was finished", () => held(db, org, id, 1));
    await timed("page, finished", () => shown(db, org, id));
    await expect(
      timed("the accounts", () => overview(db, org)),
    ).resolves.toMatchObject({
      bank_accounts: [
        {
          reconciliations: Array.from({ length: DAYS }, () => ({
            evidence_changed: false,
          })),
        },
      ],
    });
    await expect(
      timed("reopen", () => settle(db, org, id, "reopen")),
    ).resolves.toMatchObject(APPLIED);
    process.stdout.write(`${times.join("\n")}\n`);
    expect(readRow(work).state).toBe("working");
  }, 300_000);
});
