import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  FIRST_OPEN,
  ask,
  confirmCorrections,
  dayAfter,
  readCorrections,
  today,
} from "../issue-1090/correction-policy-harness";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryBooks,
  entryOf,
  neighbourBooks,
  post,
  posted,
  posting,
  send,
} from "./accounting-entries-harness";
import {
  booksSince,
  changing,
  mayTake,
  month,
  send as sendChange,
  softClose,
} from "./accounting-periods-harness";
import { auditsOf } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { preparedOrg } from "./native-books-harness";
import {
  CHECKS,
  DUE,
  PARTS,
  checkAll,
  CHECK_CALLS,
  checksOf,
  confirmCheck,
  confirming,
  countRows,
  exampleBook,
  heldOf,
  holdBooks,
  limitOf,
  listIn,
  onPaper,
  partOf,
  readCheck,
  rent,
  sendConfirm,
  sendPart,
} from "./restore-check-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const HELD = { outcome: "refused", reason: DUE };

describe.skipIf(!ADMIN_URL)(
  "AL-3702: books that wait for the check after a restore",
  { timeout: 60_000 },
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

    const elsewhere = async (tenant: string) => {
      await role(db, null);
      await db.query(
        `ALTER TABLE ${CHECKS} DISABLE TRIGGER accounting_book_checks_no_mutate`,
      );
      await db.query(
        `UPDATE ${CHECKS} SET database_identity = '1:00000001:1' WHERE tenant_id = $1`,
        [tenant],
      );
      await db.query(
        `ALTER TABLE ${CHECKS} ENABLE ALWAYS TRIGGER accounting_book_checks_no_mutate`,
      );
    };

    it("names this database by its server, its timeline and its number, also inside a command", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT private.database_identity() AS identity,
                  (SELECT system_identifier::text FROM pg_control_system()) AS server,
                  (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS number`,
        );

        const { identity, server, number } = readRow(rows[0]);
        expect(identity).toBe(
          `${readText(server)}:00000001:${readText(number)}`,
        );
        const org = await booksSince(db, 2);
        await expect(checksOf(db, org.tenant)).resolves.toMatchObject([
          {
            kind: "started",
            sequence: 1,
            native_preparation: 1,
            database_identity: identity,
            recorded_by: null,
          },
        ]);
        await role(db, "tenant_guard");
        await expect(
          db.query("SELECT private.database_identity() AS identity"),
        ).resolves.toMatchObject({ rows: [{ identity }] });
      }));

    it("waits when the newest row was written in another database, and when there is no row at all", () =>
      inTx(db, async () => {
        const org = await booksSince(db, 2);
        await expect(heldOf(db, org)).resolves.toBeNull();
        await elsewhere(org.tenant);
        await expect(heldOf(db, org)).resolves.toBe(DUE);
        await expect(
          mayTake(db, org, month(-1), "ordinary"),
        ).resolves.toMatchObject({ status: DUE });
        await expect(heldOf(db, org, 2)).resolves.toBe(DUE);
        await expect(checkAll(db, org)).resolves.toMatchObject({ entries: 0 });
        await expect(confirmCheck(db, org)).resolves.toMatchObject({
          ended: "passed",
        });
        await expect(heldOf(db, org)).resolves.toBeNull();
      }));

    it("holds every entity of one tenant, or one of two, and never the books of another organization", () =>
      inTx(db, async () => {
        const books = await entryBooks(db);
        const { org } = books;
        const { org: beside } = await neighbourBooks(db, books);
        const stranger = await booksSince(db, 2);

        await expect(
          holdBooks(db, { tenant: org.tenant, entity: org.entity }),
        ).resolves.toMatchObject({ ok: true, rows: [{ held: 1 }] });
        await expect(heldOf(db, org)).resolves.toBe(DUE);
        await expect(heldOf(db, beside)).resolves.toBeNull();
        await expect(post(db, org, entryOf(books))).resolves.toMatchObject(
          HELD,
        );

        await expect(
          holdBooks(db, { tenant: org.tenant }),
        ).resolves.toMatchObject({ rows: [{ held: 2 }] });
        await expect(heldOf(db, beside)).resolves.toBe(DUE);
        await expect(heldOf(db, stranger)).resolves.toBeNull();

        await expect(holdBooks(db)).resolves.toMatchObject({ ok: true });
        await expect(heldOf(db, stranger)).resolves.toBe(DUE);
        await expect(
          auditsOf(db, stranger.tenant, "accounting_books_held"),
        ).resolves.toMatchObject([
          {
            user_id: null,
            resource_id: stranger.entity,
            details: { native_preparation: 1 },
          },
        ]);
      }));

    it("lets a passed check of one entity open that entity alone", () =>
      inTx(db, async () => {
        const books = await entryBooks(db);
        const { org } = books;
        const { org: beside } = await neighbourBooks(db, books);
        await holdBooks(db, { tenant: org.tenant });
        await checkAll(db, org);
        await confirmCheck(db, org);
        await expect(heldOf(db, org)).resolves.toBeNull();
        await expect(heldOf(db, beside)).resolves.toBe(DUE);
      }));

    it("remembers a hold on an entity without books, which its identity alone never holds", () =>
      inTx(db, async () => {
        const org = await preparedOrg(db);
        await expect(heldOf(db, org, 0)).resolves.toBeNull();
        await holdBooks(db, { tenant: org.tenant });
        await expect(heldOf(db, org, 0)).resolves.toBe(DUE);
        await expect(readCheck(db, org)).resolves.toMatchObject({
          state: "not_managed",
          hold: DUE,
          progress: { sequence: 1, entries: 0, complete: true },
          result: { entries: 0, months: [], can_pass: true },
        });
        await expect(sendPart(db, org, partOf(org, 1))).resolves.toMatchObject({
          reason: "books_not_started",
        });
        await expect(
          confirmCheck(db, org, { p_looked_at_months: false }),
        ).resolves.toMatchObject({
          ended: "passed",
        });
        await expect(heldOf(db, org, 0)).resolves.toBeNull();
      }));

    it("refuses a hold without a reason, for an unknown organization, and for an entity without its organization", () =>
      inTx(db, async () => {
        const org = await booksSince(db, 2);

        for (const [place, reason] of [
          [{ tenant: org.tenant }, "  "],
          [{ tenant: org.tenant }, null],
          [{ tenant: randomUUID() }, "Restored."],
          [{ tenant: org.tenant, entity: randomUUID() }, "Restored."],
          [{ entity: org.entity }, "Restored."],
        ] as const) {
          await expect(holdBooks(db, place, reason)).resolves.toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        await expect(heldOf(db, org)).resolves.toBeNull();
      }));

    it("gives nobody but the owner the hold by hand, and no request role the tables", async () => {
      const { rows } = await db.query(
        `SELECT r.rolname AS who
           FROM unnest(ARRAY['anon','authenticated','service_role','tenant_guard']) AS r(rolname)
          WHERE has_function_privilege(r.rolname, 'private.hold_native_books(uuid,uuid,text)', 'EXECUTE')
             OR has_table_privilege(r.rolname, '${CHECKS}', 'UPDATE, DELETE, TRUNCATE')
             OR has_table_privilege(r.rolname, '${PARTS}', 'UPDATE, DELETE, TRUNCATE')
             OR (r.rolname <> 'tenant_guard'
                 AND (has_table_privilege(r.rolname, '${CHECKS}', 'SELECT, INSERT')
                      OR has_table_privilege(r.rolname, '${PARTS}', 'SELECT, INSERT')))`,
      );

      expect(rows).toStrictEqual([]);
    });

    it("never changes or removes a row, for the owner either", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await holdBooks(db, { tenant: org.tenant });
        await checkAll(db, org);
        await role(db, null);

        for (const table of [CHECKS, PARTS]) {
          for (const sql of [
            `UPDATE ${table} SET legal_entity_id = legal_entity_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table}`,
          ]) {
            const { ok, code } = await attempt(db, sql);
            expect(ok).toBe(false);
            expect(code).toMatch(/^(?:42501|23514|55000|P0001)$/u);
          }
        }
      }));

    it("gives the same answer to a part that is asked again, by the same person or another, and to the same command", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await holdBooks(db, { tenant: org.tenant });
        const other = await staff(db, org, "admin");
        const args = partOf(org, 2);
        const first = await sendPart(db, org, args);

        expect(first).toMatchObject({
          outcome: "applied",
          entries: 3,
          findings: 0,
          more: false,
        });
        await expect(sendPart(db, org, args)).resolves.toStrictEqual({
          ...first,
          outcome: "exact_replay",
        });
        await expect(
          sendPart(db, org, partOf(org, 2), other),
        ).resolves.toStrictEqual(first);
        await expect(
          sendPart(db, org, { ...args, p_expected_sequence: 1 }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
        await expect(countRows(db, org.tenant)).resolves.toMatchObject({
          parts: 1,
        });
      }));

    it("counts parts only without a gap, since the newest hold, in this database", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM private.accounting_entries WHERE tenant_id = $1 ORDER BY id",
          [org.tenant],
        );

        const [first] = rows.map((row: unknown) => readText(readRow(row).id));
        await holdBooks(db, { tenant: org.tenant });

        const refused = async () => {
          await expect(readCheck(db, org)).resolves.toMatchObject({
            progress: { complete: false },
            result: null,
          });
          await expect(confirmCheck(db, org)).resolves.toMatchObject({
            outcome: "refused",
            reason: "check_not_complete",
          });
          await expect(heldOf(db, org)).resolves.toBe(DUE);
        };

        await refused();
        await sendPart(db, org, partOf(org, 2, first));
        await refused();

        await sendPart(db, org, partOf(org, 2));
        await expect(readCheck(db, org)).resolves.toMatchObject({
          progress: { checked: 3, complete: true },
        });
        await holdBooks(db, { tenant: org.tenant });
        await refused();
        await expect(sendPart(db, org, partOf(org, 2))).resolves.toMatchObject({
          outcome: "stale",
        });

        await sendPart(db, org, partOf(org, 3));
        await role(db, null);
        await db.query(
          `ALTER TABLE ${PARTS} DISABLE TRIGGER accounting_book_check_parts_no_mutate`,
        );
        await db.query(
          `UPDATE ${PARTS} SET database_identity = '1:00000001:1' WHERE tenant_id = $1`,
          [org.tenant],
        );
        await db.query(
          `ALTER TABLE ${PARTS} ENABLE ALWAYS TRIGGER accounting_book_check_parts_no_mutate`,
        );
        await refused();
      }));

    it("goes on after the last part, and says when nothing is left", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await holdBooks(db, { tenant: org.tenant });
        const { last_entry_id: last } = await sendPart(db, org, partOf(org, 2));

        await expect(
          sendPart(db, org, partOf(org, 2, readText(last))),
        ).resolves.toStrictEqual({
          outcome: "refused",
          reason: "nothing_left",
        });
        await expect(
          sendPart(db, org, partOf(org, 2, randomUUID())),
        ).resolves.toStrictEqual({
          outcome: "refused",
          reason: "entry_unknown",
        });
      }));

    it("asks for the months, a reason of a fitting length, and a check that was asked for", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await expect(readCheck(db, org)).resolves.toMatchObject({
          hold: null,
          progress: null,
          result: null,
        });
        await expect(sendPart(db, org, partOf(org, 1))).resolves.toMatchObject({
          reason: "books_not_held",
        });
        await holdBooks(db, { tenant: org.tenant });
        await checkAll(db, org);

        for (const [extra, reason] of [
          [{ p_looked_at_months: false }, "months_not_looked_at"],
          [{ p_reason: null }, "reason_missing"],
          [{ p_reason: "x".repeat(501) }, "reason_too_long"],
        ] as const) {
          await expect(confirmCheck(db, org, extra)).resolves.toStrictEqual({
            outcome: "refused",
            reason,
          });
        }

        await expect(
          confirmCheck(db, org, { p_result_sha256: "0".repeat(64) }),
        ).resolves.toStrictEqual({ outcome: "stale" });
        await expect(
          confirmCheck(db, org, { p_expected_sequence: 1 }),
        ).resolves.toStrictEqual({ outcome: "stale" });
        await expect(
          confirmCheck(db, org, { p_looked_at_months: null }),
        ).resolves.toStrictEqual({ error: "22023" });
      }));

    it("writes the pass and its audit row together, and answers the same command again", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await holdBooks(db, { tenant: org.tenant });
        await expect(checkAll(db, org)).resolves.toMatchObject(onPaper);
        const args = await confirming(db, org);

        const passed = await sendConfirm(db, org, args);
        expect(passed).toMatchObject({
          outcome: "applied",
          sequence: 3,
          ended: "passed",
        });
        await expect(sendConfirm(db, org, args)).resolves.toStrictEqual({
          ...passed,
          outcome: "exact_replay",
        });
        await expect(
          sendConfirm(db, org, { ...args, p_reason: "Another reason." }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
        await expect(
          auditsOf(db, org.tenant, "accounting_books_check_%"),
        ).resolves.toMatchObject([
          {
            action: "accounting_books_check_passed",
            user_id: org.finance.user,
            resource_id: org.entity,
            details: {
              sequence: 3,
              entries: 3,
              findings: 0,
              result_sha256: args.p_result_sha256,
              command_id: args.p_command_id,
            },
          },
        ]);
        await expect(
          sendConfirm(db, org, { ...args, p_command_id: randomUUID() }),
        ).resolves.toStrictEqual({
          outcome: "refused",
          reason: "books_not_held",
        });
      }));

    it("answers a close whose answer was lost, also when the books wait by then", () =>
      inTx(db, async () => {
        const org = await booksSince(db, 3);
        const args = changing(org, "soft_close", month(-3), 0);
        await expect(sendChange(db, org, args)).resolves.toMatchObject({
          outcome: "applied",
        });
        await holdBooks(db, { tenant: org.tenant });
        await expect(sendChange(db, org, args)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(
          sendChange(db, org, changing(org, "soft_close", month(-2), 1)),
        ).resolves.toMatchObject(HELD);
      }));

    it("says a hard-closed month was not there to test when no month is hard closed", () =>
      inTx(db, async () => {
        const books = await entryBooks(db);
        await posted(db, books.org, entryOf(books));
        await softClose(db, books.org, month(-4));
        await holdBooks(db, { tenant: books.org.tenant });
        await expect(checkAll(db, books.org)).resolves.toMatchObject({
          closed_month: "none_to_test",
          can_pass: true,
          months: [
            { period_start: month(-4), state: "soft_closed", entries: 0 },
            { period_start: month(-3) },
            { period_start: month(-2) },
            { period_start: month(-1), entries: 1 },
            { period_start: month(0) },
          ],
        });
      }));

    it("lets somebody without the rights neither look, check nor confirm", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await holdBooks(db, { tenant: org.tenant });
        await checkAll(db, org);
        const args = await confirming(db, org);
        const looker = await staff(db, org, "development");
        await expect(readCheck(db, org, looker)).rejects.toThrow("42501");
        await expect(
          sendPart(db, org, partOf(org, 2), looker),
        ).resolves.toStrictEqual({ error: "42501" });
        await expect(sendConfirm(db, org, args, looker)).resolves.toStrictEqual(
          { error: "42501" },
        );
      }));

    it("asks for accounting.view to read and accounting.manage_setup to check and confirm, and tells a reader which they have", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.proname AS name,
                  ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS asked
             FROM pg_proc p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)
            ORDER BY 1`,
          [CHECK_CALLS],
        );

        expect(rows).toEqual([
          {
            name: "check_accounting_books",
            asked: ["accounting.manage_setup", "accounting.manage_setup"],
          },
          {
            name: "confirm_accounting_book_check",
            asked: ["accounting.manage_setup", "accounting.manage_setup"],
          },
          {
            name: "read_accounting_book_check",
            asked: ["accounting.view", "accounting.manage_setup"],
          },
        ]);
      }));

    it("answers for another organization's identifiers as for ones that exist nowhere", () =>
      inTx(db, async () => {
        const mine = await exampleBook(db);
        const theirs = await exampleBook(db);
        await holdBooks(db, { tenant: mine.org.tenant });
        await holdBooks(db, { tenant: theirs.org.tenant });
        const { org } = mine;

        for (const entity of [theirs.org.entity, randomUUID()]) {
          const place = { ...org, entity };
          await expect(readCheck(db, place)).resolves.toStrictEqual({
            outcome: "not_found",
          });
          await expect(
            sendPart(db, org, partOf(place, 2)),
          ).resolves.toStrictEqual({ outcome: "not_found" });
          await expect(
            sendConfirm(db, org, {
              ...(await confirming(db, org)),
              p_legal_entity_id: entity,
            }),
          ).resolves.toStrictEqual({ outcome: "not_found" });
        }

        for (const after of [theirs.accrual, randomUUID()]) {
          await expect(
            sendPart(db, org, partOf(org, 2, after)),
          ).resolves.toStrictEqual({
            outcome: "refused",
            reason: "entry_unknown",
          });
        }

        for (const call of [
          "native_entry_faults($1, $2, 1, NULL, $3)",
          "native_book_faults($1, $2, 1)",
        ]) {
          await role(db, null);
          await db.query("SAVEPOINT outside");
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await role(db, "tenant_guard");
          await expect(
            db.query(`SELECT private.${call}`, [
              theirs.org.tenant,
              theirs.org.entity,
              ...(call.includes("$3") ? [theirs.accrual] : []),
            ]),
          ).rejects.toMatchObject({ code: "42501" });
          await db.query("ROLLBACK TO SAVEPOINT outside");
        }
      }));

    it("answers what the rules for corrections say while the books wait, and lets a person choose them", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        const yesterday = dayAfter(today(), -1);
        const refund = { happened: yesterday, discovered: yesterday };
        await holdBooks(db, { tenant: org.tenant });

        const asked = await readCorrections(db, org, FIRST_OPEN);
        expect(asked).toMatchObject({ error: null });
        await expect(confirmCorrections(db, org)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(readCorrections(db, org)).resolves.toMatchObject({
          error: null,
          data: { outcome: "found", version: 1 },
        });
        await expect(ask(db, org, refund)).resolves.toMatchObject({
          status: "waits_for_person",
          because: DUE,
          accounting_effective_date: null,
        });

        await checkAll(db, org);
        await confirmCheck(db, org);
        await expect(ask(db, org, refund)).resolves.toMatchObject({
          status: "recommended",
          because: "own_month_takes_it",
        });
      }));

    it("keeps the whole list of what was lost with the newest check, and a part of it with older ones", () =>
      inTx(db, async () => {
        const { org } = await exampleBook(db);
        await role(db, null);
        await db.query(
          `INSERT INTO public.audit_logs
             (tenant_id, user_id, action, resource_type, resource_id, details)
           SELECT $1, $2, 'accounting_entry_posted', 'accounting_entry', gen_random_uuid(),
                  jsonb_build_object('legal_entity_id', $3::uuid, 'native_preparation', 1,
                    'origin', 'by_hand', 'entry_date', $4::date, 'amount', 100)
             FROM generate_series(1, 60)`,
          [org.tenant, org.finance.user, org.entity, month(-1)],
        );

        const listed = async () =>
          listIn((await readCheck(db, org)).earlier).map((one) => [
            one.findings_total,
            listIn(one.findings).length,
          ]);

        for (const shown of [
          [[60, 60]],
          [
            [0, 0],
            [60, 50],
          ],
        ]) {
          await holdBooks(db, { tenant: org.tenant });
          await checkAll(db, org);
          await confirmCheck(db, org, { p_settled: true });
          await expect(listed()).resolves.toStrictEqual(shown);
        }
      }));

    it("gives each request of the check a minute, because the last step reads the whole book", async () => {
      for (const call of CHECK_CALLS) {
        await expect(limitOf(db, call)).resolves.toBe("60s");
      }
    });

    it("names every protection that the books really have", async () => {
      const { rows } = await db.query(
        `WITH kept AS (SELECT * FROM private.native_book_guards()),
              there AS (
                SELECT c.relname::text AS table_name, 'trigger' AS guard_kind,
                       t.tgname::text AS guard_name, f.proname::text AS function_name
                  FROM pg_trigger AS t
                  JOIN pg_class AS c ON c.oid = t.tgrelid
                  JOIN pg_proc AS f ON f.oid = t.tgfoid
                 WHERE NOT t.tgisinternal AND t.tgenabled = 'A'
                   AND c.relnamespace = 'private'::regnamespace
                   AND c.relname IN (SELECT table_name FROM kept)
                UNION ALL
                SELECT c.relname, CASE k.contype WHEN 'f' THEN 'foreign_key' ELSE 'unique_key' END,
                       k.conname, NULL
                  FROM pg_constraint AS k
                  JOIN pg_class AS c ON c.oid = k.conrelid
                 WHERE k.contype IN ('f', 'p', 'u') AND k.convalidated
                   AND c.relnamespace = 'private'::regnamespace
                   AND c.relname IN (SELECT table_name FROM kept)
                UNION ALL
                SELECT c.relname, 'unique_index', n.relname, NULL
                  FROM pg_index AS x
                  JOIN pg_class AS c ON c.oid = x.indrelid
                  JOIN pg_class AS n ON n.oid = x.indexrelid
                 WHERE x.indisunique AND x.indisvalid
                   AND c.relnamespace = 'private'::regnamespace
                   AND c.relname IN (SELECT table_name FROM kept)
                   AND NOT EXISTS (
                     SELECT 1 FROM pg_constraint AS k WHERE k.conindid = x.indexrelid
                        AND k.contype IN ('p', 'u')))
         (SELECT 'add to native_book_guards' AS do, * FROM (TABLE there EXCEPT TABLE kept) AS a)
         UNION ALL
         (SELECT 'remove from native_book_guards', * FROM (TABLE kept EXCEPT TABLE there) AS b)`,
      );

      expect(rows).toStrictEqual([]);
    });

    describe("two people at the same moment", () => {
      const withSessions = async (
        run: (
          s1: Client,
          s2: Client,
          book: Awaited<ReturnType<typeof exampleBook>>,
        ) => Promise<void>,
      ) => {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const book = await exampleBook(db);
          await role(db, null);
          await db.query("COMMIT");
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run(s1, s2, book);
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      };

      const commit = async (session: Client) => {
        await role(session, null);
        await session.query("COMMIT");
      };

      const held = async (org: Org | Books) => {
        await db.query("BEGIN");
        await holdBooks(db, { tenant: org.tenant });
        await commit(db);
      };

      it("makes a hold wait for a posting that was admitted, and a posting for a hold", async () => {
        await withSessions(async (s1, s2, book) => {
          const { org } = book;
          const args = await posting(s1, org, rent(book));
          await expect(send(s1, org, args)).resolves.toMatchObject({
            outcome: "applied",
          });
          const pid = await pidOf(s2);
          const posterPid = await pidOf(s1);
          const hold = holdBooks(s2, { tenant: org.tenant });
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(hold).resolves.toMatchObject({ ok: true });

          await s1.query("BEGIN");

          const late = send(s1, org, {
            ...args,
            p_command_id: randomUUID(),
          });

          await expect(blockedBy(db, posterPid)).resolves.toBe(true);
          await commit(s2);
          await expect(late).resolves.toMatchObject(HELD);
        });
      });

      it("lets two people ask for the same part and keeps one", async () => {
        await withSessions(async (s1, s2, { org }) => {
          await held(org);
          const pid = await pidOf(s2);
          const first = await sendPart(s1, org, partOf(org, 2));
          const second = sendPart(s2, org, partOf(org, 2));
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(second).resolves.toStrictEqual(first);
          await commit(s2);
          await expect(countRows(db, org.tenant)).resolves.toMatchObject({
            parts: 1,
          });
        });
      });

      it("lets one of two people confirm", async () => {
        await withSessions(async (s1, s2, { org }) => {
          await held(org);
          await checkAll(s1, org);
          await commit(s1);
          await s1.query("BEGIN");
          const args = await confirming(s1, org);
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await expect(sendConfirm(s1, org, args)).resolves.toMatchObject({
            ended: "passed",
          });
          const pid = await pidOf(s2);

          const second = sendConfirm(s2, org, {
            ...args,
            p_command_id: randomUUID(),
          });

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(second).resolves.toMatchObject({
            reason: "books_not_held",
          });
        });
      });

      it("keeps a new hold in force whether it comes before or after the last step", async () => {
        await withSessions(async (s1, s2, { org }) => {
          await held(org);
          await checkAll(s1, org);
          const args = await confirming(s1, org);
          await commit(s1);
          await s1.query("BEGIN");
          await holdBooks(s1, { tenant: org.tenant });
          const pid = await pidOf(s2);
          const last = sendConfirm(s2, org, args);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(last).resolves.toMatchObject({ outcome: "stale" });
          await commit(s2);
          await expect(heldOf(db, org)).resolves.toBe(DUE);

          await s1.query("BEGIN");
          await checkAll(s1, org);
          const again = await confirming(s1, org);
          await commit(s1);
          await s1.query("BEGIN");
          await expect(sendConfirm(s1, org, again)).resolves.toMatchObject({
            ended: "passed",
          });
          await s2.query("BEGIN");
          const hold = holdBooks(s2, { tenant: org.tenant });
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(hold).resolves.toMatchObject({ ok: true });
          await commit(s2);
          await expect(heldOf(db, org)).resolves.toBe(DUE);
          expect(
            (await checksOf(db, org.tenant)).map(
              ({ sequence, kind }) =>
                `${readInteger(sequence)} ${readText(kind)}`,
            ),
          ).toStrictEqual([
            "1 started",
            "2 hold",
            "3 hold",
            "4 passed",
            "5 hold",
          ]);
        });
      });
    });
  },
);
