import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { CLOSES, month, tenantAdmin } from "./accounting-periods-harness";
import { openedEarlier } from "./accounting-reports-book";
import { YEAR, callExport, made, namedAs } from "./auditor-export-harness";
import {
  begun,
  imported,
  day,
  desk,
  lastDay,
  moved,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import {
  accountFor,
  accountsOf,
  adding,
  change,
  changing,
  retiring,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { closedForGood, fillSlots } from "./hard-close-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import { behindTheGuards } from "./restore-check-harness";
import { OPENED_WITH, finish, yearEndsWith } from "./year-end-harness";

const COMMANDS = "private.accounting_account_commands";

const POLICIES = "private.accounting_policy_versions";

const STATEMENTS = "private.bank_reconciliation_events";

const PAGE = 5000;

type Row = Record<string, string>;

const cellsOf = (rows: readonly Row[] | undefined, ...columns: string[]) =>
  (rows ?? []).map((row) => columns.map((column) => row[column]));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the lists in the auditor's export",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const applied = async (answer: Promise<unknown>) => {
      expect(readRow(await answer)).toMatchObject({ outcome: "applied" });
    };

    const added = async (org: Org, number: string, name: string, who?: Staff) =>
      await applied(
        change(
          db,
          org,
          adding(org, {
            p_chart_role: "expense",
            p_number: number,
            p_name: name,
          }),
          who,
        ),
      );

    const travelOf = async (org: Org, wanted = "5100") => {
      const account = (await accountsOf(db, org)).find(
        ({ number }) => number === wanted,
      );

      if (!account) {
        throw new Error("Expected the account for travel");
      }

      return {
        id: readText(account.account_id),
        revision: readInteger(account.revision),
        number: wanted,
        name: readText(account.name),
        accountRole: readText(account.account_role),
      };
    };

    describe("hold every change of the chart", () => {
      const changes = [
        {
          what: "an account that was added",
          does: async (org: Org) => await added(org, "5200", "Food"),
          says: ["add", "5200", "Food", "expense"],
        },
        {
          what: "another name and number",
          does: async (org: Org) =>
            await applied(
              change(
                db,
                org,
                changing(org, await travelOf(org), {
                  p_number: "5101",
                  p_name: "Trips",
                }),
              ),
            ),
          says: ["change", "5101", "Trips", "expense"],
        },
        {
          what: "another role",
          does: async (org: Org) =>
            await applied(
              change(
                db,
                org,
                changing(org, await travelOf(org), {
                  p_chart_role: "other_asset",
                }),
              ),
            ),
          says: ["change", "5100", "Travel", "other_asset"],
        },
        {
          what: "an account that was retired",
          does: async (org: Org) =>
            await applied(change(db, org, retiring(org, await travelOf(org)))),
          says: ["retire", "5100", "Travel", "expense"],
        },
        {
          what: "an account that was retired and then got another name",
          does: async (org: Org) => {
            const account = await travelOf(org);
            await applied(change(db, org, retiring(org, account)));
            await applied(
              change(
                db,
                org,
                changing(
                  org,
                  { ...account, revision: account.revision + 1 },
                  { p_name: "Trips" },
                ),
              ),
            );
          },
          says: ["retire", "5100", "Trips", "expense"],
        },
      ];

      it.each(changes)("with $what before the close", ({ does, says }) =>
        inTx(db, async () => {
          const { org } = await desk(db);
          await yearEndsWith(db, org, month(-3));
          await added(org, "5100", "Travel");
          await does(org);
          await closedForGood(db, org, month(-3));
          const { files } = readBack((await made(db, org, YEAR)).zip);

          expect(
            cellsOf(
              files["account-changes.csv"],
              "action",
              "account_number",
              "account_name",
              "account_role",
            ),
          ).toStrictEqual(
            expect.arrayContaining([
              ["add", "5100", "Travel", "expense"],
              says,
            ]),
          );
        }),
      );

      it.each(changes)(
        "and stay as they were after the close with $what",
        ({ does }) =>
          inTx(db, async () => {
            const { org } = await desk(db);
            await yearEndsWith(db, org, month(-3));
            await added(org, "5100", "Travel");
            await closedForGood(db, org, month(-3));
            const first = await made(db, org, YEAR);
            await does(org);
            const second = await made(db, org, YEAR);
            expect(second.sha256).toBe(first.sha256);
          }),
      );
    });

    it("hold the day on which an account was retired, and none after the close", () =>
      inTx(db, async () => {
        const { org } = await desk(db);
        await yearEndsWith(db, org, month(-3));
        await added(org, "5100", "Travel");
        await added(org, "5200", "Food");
        await applied(change(db, org, retiring(org, await travelOf(org))));
        await closedForGood(db, org, month(-3));
        await applied(
          change(db, org, retiring(org, await travelOf(org, "5200"))),
        );
        const { files } = readBack((await made(db, org, YEAR)).zip);

        const retired = new Map(
          files["accounts.csv"]?.map((row) => [
            row.account_number,
            row.retired_at,
          ]),
        );

        expect(retired.get("5100")).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
        expect(retired.get("5200")).toBe("");
      }));

    it("hold a fund that says neither that it is open nor that it is closed as closed", () =>
      inTx(db, async () => {
        const { org, relief } = await desk(db);
        await yearEndsWith(db, org, month(-3));
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET is_active = NULL WHERE id = $1",
          [relief],
        );
        await closedForGood(db, org, month(-3));
        const { files } = readBack((await made(db, org, YEAR)).zip);

        expect(
          files["funds.csv"]?.find(({ fund_id: id }) => id === relief),
        ).toMatchObject({ is_active: "no" });
      }));

    describe("name people", () => {
      const keptNames = async ({ tenant }: Org, last: string) => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.person ->> 'user_id' AS id, p.person ->> 'name' AS name
             FROM ${CLOSES} AS c
            CROSS JOIN LATERAL jsonb_array_elements(c.content::jsonb #> '{year,people}') AS p(person)
            WHERE c.tenant_id = $1 AND c.period_start = $2`,
          [tenant, last],
        );

        return readRows(rows).map(({ id, name }) => ({
          id: readText(id),
          name: readText(name),
        }));
      };

      it("only when a row of that year's file does", () =>
        inTx(db, async () => {
          const books = await desk(db);
          const { org, general } = books;
          await yearEndsWith(db, org, month(-13));
          await openedEarlier(db, org, month(-13));
          await behindTheGuards(
            db,
            [ENTRIES],
            `UPDATE ${ENTRIES} SET entry_date = $2 WHERE tenant_id = $1 AND origin = 'opening'`,
            [org.tenant, month(-13)],
          );

          const people = {
            earlier: await tenantAdmin(db, org),
            opener: await tenantAdmin(db, org),
            clerk: await tenantAdmin(db, org),
            planner: await tenantAdmin(db, org),
            confirmer: await tenantAdmin(db, org),
            checker: await tenantAdmin(db, org),
          };

          await namedAs(db, org.finance, "Ruth Bell");
          await namedAs(db, people.earlier, "Former Editor");
          await namedAs(db, people.opener, "Former Treasurer");
          await namedAs(db, people.clerk, "Clerk");
          await namedAs(db, people.planner, "Planner");
          await namedAs(db, people.confirmer, "Former Counsel");
          await namedAs(db, people.checker, "Former Checker");
          await added(org, "5100", "Travel", people.earlier);
          await added(org, "5200", "Food", people.planner);
          await behindTheGuards(
            db,
            [COMMANDS],
            `UPDATE ${COMMANDS} SET applied_at = $2 WHERE tenant_id = $1 AND number = '5100'`,
            [org.tenant, day(-13, 10)],
          );
          await behindTheGuards(
            db,
            ["private.accounting_native_decisions"],
            "UPDATE private.accounting_native_decisions SET decided_by = $2 WHERE tenant_id = $1",
            [org.tenant, people.opener.user],
          );
          await behindTheGuards(
            db,
            ["private.accounting_native_preparations"],
            "UPDATE private.accounting_native_preparations SET attested_by = $2 WHERE tenant_id = $1",
            [org.tenant, people.opener.user],
          );
          await confirmNativePolicy(db, org);
          await behindTheGuards(
            db,
            [POLICIES],
            `UPDATE ${POLICIES}
                SET effective_from = CASE version WHEN 1 THEN $3::date ELSE $4::date END,
                    confirmed_by = CASE version WHEN 1 THEN $2 ELSE confirmed_by END
              WHERE tenant_id = $1`,
            [org.tenant, people.confirmer.user, month(-30), month(-12)],
          );

          const statement = await begun(db, org, books.bank, {
            end_date: lastDay(-13),
            closing_balance: OPENED_WITH,
            opening_balance: OPENED_WITH,
          });

          await finish(db, org, statement);
          await behindTheGuards(
            db,
            [STATEMENTS],
            `UPDATE ${STATEMENTS} SET recorded_by = $2 WHERE tenant_id = $1`,
            [org.tenant, people.checker.user],
          );
          await moved(db, books, general, day(-3, 10), 6592);
          await behindTheGuards(
            db,
            [ENTRIES],
            `UPDATE ${ENTRIES} SET posted_by = $2 WHERE tenant_id = $1 AND entry_date = $3`,
            [org.tenant, people.clerk.user, day(-3, 10)],
          );
          await closedForGood(
            db,
            org,
            ...Array.from({ length: 13 }, (_, index) => month(index - 13)),
          );

          const years = [
            [
              month(-24),
              month(-13),
              [
                "Former Checker",
                "Former Counsel",
                "Former Editor",
                "Former Treasurer",
                "Planner",
                "Ruth Bell",
              ],
            ],
            [month(-12), month(-1), ["Clerk", "Planner", "Ruth Bell"]],
          ] as const;

          for (const [start, last, expected] of years) {
            const { files, manifest } = readBack(
              (await made(db, org, start)).zip,
            );

            const kept = await keptNames(org, last);
            const said = JSON.stringify([files, manifest]);

            expect(kept.map(({ name }) => name).toSorted()).toStrictEqual(
              expected,
            );
            expect(
              kept.filter(
                ({ id, name }) => !said.includes(id) || !said.includes(name),
              ),
            ).toStrictEqual([]);
          }
        }));
    });

    const askPart = async (org: Org, part: string, extra: JsonObject = {}) => {
      const { data, error } = await callExport(
        db,
        org.finance,
        "read_accounting_year_export",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_year_start: YEAR,
          p_close_sequence: null,
          p_part: part,
          p_after_id: null,
          p_after_ordinal: null,
          ...extra,
        },
      );

      if (error) {
        throw new Error(`${error.code} ${error.message}`);
      }

      return readRow(readRow(data).found);
    };

    async function settled() {
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
    }

    async function copied(entry: string, count: number) {
      await settled();
      await behindTheGuards(
        db,
        [ENTRIES, LINES],
        `WITH bulk AS (
           SELECT gen_random_uuid() AS entry FROM generate_series(1, $2::int)
         ), entries AS (
           INSERT INTO ${ENTRIES}
           SELECT (jsonb_populate_record(e, jsonb_build_object(
                    'id', b.entry, 'command_id', b.entry))).*
             FROM ${ENTRIES} AS e, bulk AS b WHERE e.id = $1
         )
         INSERT INTO ${LINES}
         SELECT (jsonb_populate_record(l, jsonb_build_object('entry_id', b.entry))).*
           FROM ${LINES} AS l, bulk AS b WHERE l.entry_id = $1`,
        [entry, count],
      );
      await db.query(`ANALYZE ${ENTRIES}, ${LINES}`);
    }

    const WIDE = PAGE + 1;

    async function wide(books: Desk) {
      const { org, general, bank } = books;
      const entry = await moved(db, books, general, day(-2, 10), 6592);
      const income = await accountFor(db, org, "contribution_income");
      await added(org, "5100", "Travel");
      const travel = await travelOf(org);
      await imported(db, books, [bankRow(day(-2, 11), 6592, "One gift")]);
      await settled();

      await db.query(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_code, fund_kind)
         SELECT f.tenant_id, f.legal_entity_id, 'Village ' || n, 'village-' || n, f.fund_kind
           FROM public.funds AS f, generate_series(1, $2::int) AS n
          WHERE f.id = $1`,
        [general, WIDE],
      );
      await behindTheGuards(
        db,
        [ENTRIES, LINES],
        `WITH fund AS (
           SELECT f.id, 2 * row_number() OVER (ORDER BY f.id) AS place
             FROM public.funds AS f WHERE f.tenant_id = $1 AND f.name LIKE 'Village %'
         ), entry AS (
           INSERT INTO ${ENTRIES}
           SELECT (jsonb_populate_record(e, jsonb_build_object(
                    'id', $3::uuid, 'command_id', $3::uuid, 'amount', $4::int * 100))).*
             FROM ${ENTRIES} AS e WHERE e.id = $2
         )
         INSERT INTO ${LINES}
         SELECT (jsonb_populate_record(l, k.line || jsonb_build_object(
                  'entry_id', $3::uuid, 'fund_id', f.id))).*
           FROM ${LINES} AS l, fund AS f, LATERAL (VALUES
             (jsonb_build_object('ordinal', f.place - 1, 'debit_amount', 100)),
             (jsonb_build_object(
               'ordinal', f.place, 'debit_amount', NULL, 'credit_amount', 100,
               'account_id', $5::uuid, 'account_role', 'contribution_income',
               'donor_restriction', 'with_donor_restrictions',
               'restriction_key', 'no_words_saved'))
           ) AS k(line)
          WHERE l.entry_id = $2 AND l.debit_amount IS NOT NULL`,
        [org.tenant, entry, randomUUID(), WIDE, income.id],
      );
      await behindTheGuards(
        db,
        ["private.accounting_accounts", COMMANDS],
        `WITH village AS (
           SELECT gen_random_uuid() AS id, n FROM generate_series(1, $2::int) AS n
         ), account AS (
           INSERT INTO private.accounting_accounts
           SELECT (jsonb_populate_record(a, jsonb_build_object(
                    'account_id', v.id, 'number', (100000 + v.n)::text,
                    'name', 'Village ' || v.n, 'changed_by', v.id))).*
             FROM private.accounting_accounts AS a, village AS v WHERE a.account_id = $1
         )
         INSERT INTO ${COMMANDS}
         SELECT (jsonb_populate_record(c, jsonb_build_object(
                  'command_id', v.id, 'account_id', v.id, 'number', (100000 + v.n)::text,
                  'name', 'Village ' || v.n, 'applied_by', v.id))).*
           FROM ${COMMANDS} AS c, village AS v WHERE c.account_id = $1`,
        [travel.id, WIDE],
      );
      await behindTheGuards(
        db,
        ["private.bank_statements"],
        `INSERT INTO private.bank_statements
         SELECT (jsonb_populate_record(k, jsonb_build_object(
                  'statement_id', gen_random_uuid(), 'command_id', gen_random_uuid(),
                  'first_date', $3::date, 'last_date', $3::date))).*
           FROM private.bank_statements AS k, generate_series(1, $2::int)
          WHERE k.bank_account_id = $1`,
        [bank, WIDE, day(-2, 11)],
      );
      await db.query(
        `ANALYZE public.funds, private.accounting_accounts, ${COMMANDS}, ${ENTRIES}, ${LINES}`,
      );
    }

    describe("come in pages", () => {
      it(
        "also inside one bank statement with 10,001 items that were still open",
        () =>
          inTx(db, async () => {
            const books = await desk(db);
            const { org, general, bank } = books;
            await yearEndsWith(db, org, month(-2));
            const entry = await moved(db, books, general, day(-3, 10), 6592);
            await copied(entry, 10_000);
            const ids: string[] = [];

            for (const offset of [-3, -2]) {
              const id = await begun(db, org, bank, {
                end_date: lastDay(offset),
                opening_balance: offset === -3 ? OPENED_WITH : null,
                closing_balance: OPENED_WITH,
              });

              await finish(db, org, id);
              ids.push(id);
            }

            await closedForGood(db, org, month(-3), month(-2));

            const pages: number[] = [];

            const { zip } = await made(db, org, month(-13), {
              onAnswer: (part, rows) => {
                if (part === "open_items") {
                  pages.push(rows);
                }
              },
            });

            const { files } = readBack(zip);
            const rows = files["bank-open-items.csv"] ?? [];

            expect(new Set(pages)).toStrictEqual(new Set([PAGE, 1]));
            expect(rows).toHaveLength(2 * 10_001);
            expect(
              new Set(
                rows.map((row) => `${row.statement_number} ${row.entry_id}`),
              ).size,
            ).toBe(2 * 10_001);
            expect(ids).toHaveLength(2);
          }),
        180_000,
      );

      it(
        "whatever they list: accounts, funds, restrictions, people, files and changes",
        () =>
          inTx(db, async () => {
            const books = await desk(db);
            const { org } = books;
            await yearEndsWith(db, org, month(-2));
            await closedForGood(db, org, month(-3));
            await wide(books);
            await closedForGood(db, org, month(-2));
            const pages = new Map<string, number>();

            const { zip } = await made(db, org, month(-13), {
              onAnswer: (part, rows) => {
                pages.set(part, Math.max(pages.get(part) ?? 0, rows));
              },
            });

            const { files, manifest } = readBack(zip);

            for (const part of [
              "accounts",
              "account_changes",
              "funds",
              "fund_changes",
              "restrictions",
              "files",
              "people",
              "figures",
              "next_year",
            ]) {
              expect([part, pages.get(part)]).toStrictEqual([part, PAGE]);
            }

            expect(Math.max(...pages.values())).toBe(PAGE);

            for (const name of [
              "accounts.csv",
              "account-changes.csv",
              "funds.csv",
              "fund-changes.csv",
              "restrictions.csv",
              "evidence-files.csv",
            ]) {
              expect([name, (files[name] ?? []).length > PAGE]).toStrictEqual([
                name,
                true,
              ]);
            }

            expect(
              new Set(files["funds.csv"]?.map(({ fund_id: id }) => id)).size,
            ).toBe(files["funds.csv"]?.length);
            expect(
              manifest.files.find(({ name }) => name === "restrictions.csv")
                ?.control_totals,
            ).toMatchObject({ added: `${WIDE}.00`, end: `${WIDE}.00` });
          }),
        300_000,
      );

      it.each([
        ["accounts", 1],
        ["periods", 1],
        ["funds", 1],
      ])("%s go on after the row they are given", (part, after) =>
        inTx(db, async () => {
          const { org } = await desk(db);
          await yearEndsWith(db, org, month(-3));
          await closedForGood(db, org, month(-3));
          const all = await askPart(org, part);
          const rows = rowsIn(all.rows);
          expect(all.more).toBe(false);
          expect(rows.length).toBeGreaterThan(1);

          const rest = await askPart(org, part, { p_after_ordinal: after });
          expect(rowsIn(rest.rows)).toStrictEqual(rows.slice(after));

          const nothing = await askPart(org, part, {
            p_after_ordinal: rows.length,
          });

          expect(nothing).toStrictEqual({ more: false, rows: [] });
        }),
      );

      it("and refuse a place that isn't one", () =>
        inTx(db, async () => {
          const { org } = await desk(db);
          await yearEndsWith(db, org, month(-3));
          await closedForGood(db, org, month(-3));

          await expect(
            askPart(org, "funds", { p_after_ordinal: -1 }),
          ).rejects.toThrow("22023");
          await expect(
            askPart(org, "funds", { p_after_id: org.tenant }),
          ).rejects.toThrow("22023");
          await expect(askPart(org, "everything")).rejects.toThrow("22023");
        }));
    });
  },
);
