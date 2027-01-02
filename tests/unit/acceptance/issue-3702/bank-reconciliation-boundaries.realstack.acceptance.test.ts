import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import { FEES_MIGRATION } from "../issue-1099/fees-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { neighbourBooks, entryBooks } from "./accounting-entries-harness";
import {
  RECONCILIATION_CALLS,
  RECONCILIATION_TABLES,
  bankId,
  begun,
  callReconciliation,
  deskOn,
  plainDesk,
  kept,
  lastDay,
  linking,
  listed,
  listing,
  match,
  matching,
  saving,
  send,
  settle,
  settling,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { auditsOf } from "./chart-of-accounts-harness";
import { RECONCILIATION_MIGRATION, filesFrom, undoing } from "./books-files";
import { sqlOf } from "./posted-gifts-harness";
import {
  DENIED,
  NOT_FOUND,
  atDeskOn,
  finishedOn,
  oneMonthOn,
  refused,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: reconciliation rights and boundaries",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

    const oneMonth = (books: Desk, offset = -4) =>
      oneMonthOn(db, books, offset);

    const finished = (books: Desk, offset = -4) =>
      finishedOn(db, books, offset);

    describe("rights and boundaries", () => {
      const commandsFor = async (books: Desk) => {
        const { org, bank, ledger } = books;
        const { id } = await oneMonth(books);
        const work = await workOf(db, org, id);

        const scope = {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
        };

        return {
          id,
          commands: {
            read_bank_reconciliations: scope,
            read_bank_reconciliation: { ...scope, p_reconciliation_id: id },
            read_bank_reconciliation_list: listing(org, id, "bank"),
            read_finished_bank_reconciliation: {
              ...scope,
              p_reconciliation_id: id,
              p_sequence: 1,
              p_offset: 0,
              p_limit: 50,
            },
            link_bank_ledger: linking(org, bank, ledger.id, 1),
            save_bank_reconciliation: saving(
              org,
              bank,
              { end_date: lastDay(-4), closing_balance: 5 },
              work,
            ),
            change_bank_matches: matching(org, work, [], [randomUUID()]),
            settle_bank_reconciliation: settling(org, work, "finish"),
          },
        };
      };

      it("refuses everyone without the right or from another organization, with no effect", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { commands } = await commandsFor(books);
          const { B } = await seedTwoTenants(db);
          const before = await kept(db, org.tenant);

          for (const who of [
            await staff(db, org, "development"),
            await staff(db, org, "member_care"),
            await staff(db, B, "finance"),
          ]) {
            for (const call of RECONCILIATION_CALLS) {
              expect(
                (await callReconciliation(db, who, call, commands[call])).error,
                call,
              ).toMatchObject(DENIED);
            }
          }

          await expect(kept(db, org.tenant)).resolves.toEqual(before);
        });
      });

      it("finds nothing of another entity, by any id, for a person of the other one", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id, commands } = await commandsFor(books);
          const neighbour = await neighbourOf(db, org);

          for (const call of RECONCILIATION_CALLS) {
            await expect(
              send(db, org, call, commands[call], neighbour.finance),
              call,
            ).resolves.toEqual(NOT_FOUND);
          }

          await expect(shown(db, org, id)).resolves.toMatchObject({
            state: "working",
          });
        });
        await inTx(db, async () => {
          const started = await entryBooks(db);

          const mine = await deskOn(
            db,
            started.org,
            started.general,
            started.relief,
          );

          const { id, commands } = await commandsFor(mine);
          const theirs = await neighbourBooks(db, started);

          for (const call of RECONCILIATION_CALLS.filter(
            (one) => one !== "read_bank_reconciliations",
          )) {
            await expect(
              send(db, theirs.org, call, {
                ...commands[call],
                p_legal_entity_id: theirs.org.entity,
              }),
              call,
            ).resolves.toEqual(NOT_FOUND);
          }

          const own = await deskOn(
            db,
            theirs.org,
            theirs.general,
            theirs.relief,
          );

          const other = await begun(db, theirs.org, own.bank, {
            end_date: lastDay(-4),
            closing_balance: 0,
          });

          await expect(
            match(db, theirs.org, other, [
              together(
                [await bankId(db, mine.org, id, "Gift A")],
                [
                  {
                    entry: readText(
                      (await listed(db, mine.org, id, "books"))[0]?.entry_id,
                    ),
                  },
                ],
              ),
            ]),
          ).resolves.toEqual(refused("match_member_unknown"));
        });
      });

      it("asks for accounting.view to read and accounting.manage_setup to work", async () => {
        await inTx(db, async () => {
          const { rows } = await db.query(
            `SELECT p.proname AS name,
                  (regexp_match(p.prosrc, 'begin_human_command[(]p_tenant_id, ''([a-z_.]+)'''))[1] AS asked
             FROM pg_proc p
            WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)`,
            [RECONCILIATION_CALLS],
          );

          expect(
            Object.fromEntries(rows.map(({ name, asked }) => [name, asked])),
          ).toEqual(
            Object.fromEntries(
              RECONCILIATION_CALLS.map((call) => [
                call,
                call.startsWith("read_")
                  ? "accounting.view"
                  : "accounting.manage_setup",
              ]),
            ),
          );
        });
      });

      it("closes the tables and the functions to every other role", async () => {
        await atDesk(async ({ org }) => {
          for (const table of RECONCILIATION_TABLES) {
            for (const sql of [
              `SELECT * FROM ${table}`,
              `DELETE FROM ${table}`,
            ]) {
              for (const name of ["anon", "service_role"]) {
                await role(db, name);
                await expect(
                  attempt(db, sql),
                  `${name}: ${sql}`,
                ).resolves.toMatchObject(DENIED);
              }

              await expect(
                asCaller(db, org.finance, sql),
                sql,
              ).resolves.toMatchObject(DENIED);
            }
          }

          await role(db, null);

          const { rows } = await db.query(
            `SELECT p.oid::regprocedure::text AS name, r.rolname::text AS who
             FROM pg_proc AS p CROSS JOIN pg_roles AS r
            WHERE (p.proname = ANY($1)
                   OR p.pronamespace = 'private'::regnamespace
                      AND p.proname ~ '(bank_reconcil|bank_ledger|bank_evidence_changes|bank_fund_shares|reconciled|misfit)')
              AND NOT r.rolsuper
              AND r.rolname NOT IN ('tenant_guard', 'postgres')
              AND (p.pronamespace = 'private'::regnamespace
                   OR NOT pg_has_role(r.oid, 'authenticated', 'USAGE'))
              AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
            [RECONCILIATION_CALLS],
          );

          expect(rows).toEqual([]);
        });
      });

      it("writes what was done in the audit log, and no text of a bank row or a person", async () => {
        await atDesk(async (books) => {
          const { org } = books;
          const { id } = await finished(books);
          await settle(db, org, id, "reopen");
          const audits: unknown[] = [];

          for (const action of [
            "bank_ledger_linked",
            "bank_reconciliation_saved",
            "bank_reconciliation_matched",
            "bank_reconciliation_finished",
            "bank_reconciliation_reopened",
          ]) {
            const found = await auditsOf(db, org.tenant, action);
            expect(found, action).toHaveLength(1);
            audits.push(...found);
          }

          await role(db, null);

          const { rows } = await db.query(
            `SELECT v.content FROM private.bank_reconciliation_events AS v
            WHERE v.tenant_id = $1 AND v.content IS NOT NULL`,
            [org.tenant],
          );

          expect(rows).toHaveLength(1);
          expect(JSON.stringify([audits, rows])).not.toMatch(
            /Gift A|Moved money/u,
          );
        });
      });

      it("goes back only while no bank account is linked, and leaves nothing behind", async () => {
        const down = sqlOf(`rollback_${RECONCILIATION_MIGRATION}`);

        const later = filesFrom("20270357366840_al3702_restore_check.sql");
        const fees = later.indexOf(FEES_MIGRATION);

        await inTx(db, async () => {
          await db.query(undoing(later.slice(fees)).map(sqlOf).join("\n"));
          await plainDesk(db);
          await role(db, null);
          await expect(attempt(db, down)).resolves.toMatchObject({
            ok: false,
            code: "55000",
          });
          await db.query(
            `ALTER TABLE private.accounting_book_checks DISABLE TRIGGER USER;
           DELETE FROM private.accounting_book_checks;`,
          );
          await db.query(undoing(later.slice(0, fees)).map(sqlOf).join("\n"));
          await db.query("SAVEPOINT linked");
          await expect(db.query(down)).rejects.toMatchObject({ code: "23514" });
          await db.query("ROLLBACK TO SAVEPOINT linked");
          await db.query(
            `ALTER TABLE private.bank_ledger_links DISABLE TRIGGER USER;
           DELETE FROM private.bank_ledger_links;`,
          );
          await db.query(down);

          const { rows } = await db.query(
            `SELECT (SELECT count(*)::int FROM pg_class
                    WHERE relname ~ '^bank_(reconciliation|ledger)') AS tables,
                  (SELECT count(*)::int FROM pg_proc
                    WHERE proname ~ 'bank_(reconcil|ledger|fund|account_of|matches)|reconciled_balance|reconciled_through|evidence_changes') AS functions,
                  (SELECT count(*)::int FROM pg_trigger
                    WHERE tgname ~ 'reconciled') AS triggers`,
          );

          expect(rows).toEqual([{ tables: 0, functions: 0, triggers: 0 }]);

          for (const [name, source] of [
            [
              "read_accounting_chart",
              "20270357312000_al3702_chart_of_accounts.sql",
            ],
            [
              "accounting_account_is_used",
              "20270357352660_al3702_accounting_entries.sql",
            ],
          ] as const) {
            const { rows: texts } = await db.query<{ prosrc: string }>(
              `SELECT prosrc FROM pg_proc
              WHERE proname = $1 AND pronamespace <> 'public'::regnamespace`,
              [name],
            );

            expect(texts).toHaveLength(1);
            expect(sqlOf(source)).toContain(`AS $$${texts[0]?.prosrc}$$;`);
          }
        });
      });
    });
  },
);
