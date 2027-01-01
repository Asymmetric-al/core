import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import {
  aroundDonorMoves,
  filesFrom,
  undoing,
} from "../issue-1133/field-files";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { donorMoves } from "../issue-2674/harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  RULES,
  TABLE,
  ZONE,
  dayIn,
  expenseOrg,
  plantVersion,
  saveArguments,
} from "./expense-program-harness";

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357366768_al1184_expense_program.sql";
const PUBLICATION = "20270357366789_al1153_support_publication.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: the Expense Program’s limits, migration and rollback, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("lets no request role near the table or, but for signed-in people, the commands", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const schema of ["public", "tenant_guard"]) {
          await role(db, null);
          await expect(
            db.query("SELECT to_regprocedure($1) AS legacy", [
              `${schema}.save_expense_program(uuid,uuid,bigint,text,date,uuid,uuid,uuid)`,
            ]),
          ).resolves.toMatchObject({ rows: [{ legacy: null }] });
        }

        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const sql of [
            `SELECT * FROM ${TABLE}`,
            `INSERT INTO ${TABLE} DEFAULT VALUES`,
            `UPDATE ${TABLE} SET tenant_id = tenant_id`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE}`,
            "SELECT private.expense_program_can_start(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_program_time_zone(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_program_version_on(gen_random_uuid(), gen_random_uuid(), current_date)",
            "SELECT private.expense_reviewer_problem(gen_random_uuid(), gen_random_uuid(), gen_random_uuid())",
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        for (const denied of ["anon", "service_role"]) {
          for (const schema of ["public", "tenant_guard"]) {
            for (const sql of [
              `SELECT ${schema}.read_expense_program('${org.tenant}', NULL)`,
              `SELECT ${schema}.save_expense_program('${org.tenant}', '${org.entity}', 0, 'off', NULL, NULL, NULL, NULL, gen_random_uuid(), gen_random_uuid())`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }
        }
      });
    });

    it("never changes or removes a version, for the owner of the table either", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await plantVersion(db, org, 1, "2026-03-01");

        for (const mode of ["origin", "replica"]) {
          for (const sql of [
            `UPDATE ${TABLE} SET tenant_id = tenant_id`,
            `DELETE FROM ${TABLE}`,
            `TRUNCATE ${TABLE} CASCADE`,
          ]) {
            await role(db, null);
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      });
    });

    it("holds the same limits in the database", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);

        for (const [code, version, day, changes] of [
          ["23514", 0, "2026-03-01", {}],
          ["23514", 1, "infinity", {}],
          ["23514", 1, "10000-01-01", {}],
          ["23514", 1, "2026-03-01", { state: "paused" }],
          ["23514", 1, "2026-03-01", { reviewer: null }],
          ["23514", 1, "2026-03-01", { currency: null }],
          ["23514", 1, "2026-03-01", { rules: null }],
          ["23514", 1, "2026-03-01", { rules: { ...RULES, rules_version: 2 } }],
          ["23514", 1, "2026-03-01", { state: "off" }],
          ["23503", 1, "2026-03-01", { currency: "eur" }],
          ["23503", 1, "2026-03-01", { reviewer: foreign.reviewer.assignment }],
        ] as const) {
          await db.query("SAVEPOINT limits");
          await expect(
            plantVersion(db, org, version, day, changes),
            JSON.stringify([version, day, changes]),
          ).rejects.toMatchObject({ code });
          await db.query("ROLLBACK TO SAVEPOINT limits");
        }
      });
    });

    it.each<[string, JsonObject]>([
      ["no version", { p_expected_version: null }],
      ["a negative version", { p_expected_version: -1 }],
      ["an unknown state", { p_state: "paused" }],
      ["no state", { p_state: null }],
      ["no day", { p_starts_on: null }],
      ["an endless day", { p_starts_on: "infinity" }],
      ["a day no page can read back", { p_starts_on: "10000-01-01" }],
      ["no reviewer", { p_reviewer_id: null }],
      ["no reviewed time zone", { p_expected_time_zone: null }],
      ["a blank reviewed time zone", { p_expected_time_zone: " " }],
      ["no reviewed currency", { p_expected_currency: null }],
      ["an upper-case currency", { p_expected_currency: "USD" }],
      [
        "off with reviewed values",
        { p_state: "off", p_reviewer_id: null, p_starts_on: null },
      ],
      ["off with a day and a reviewer", { p_state: "off" }],
      ["no command", { p_command_id: null }],
      ["no correlation", { p_correlation_id: null }],
    ])("refuses a direct call with %s", async (_label, changes) => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        await expect(
          callFieldAccounts(
            db,
            org.finance,
            "save_expense_program",
            saveArguments(org, await dayIn(db, ZONE, 1), changes),
          ),
        ).resolves.toMatchObject({ error: { code: "22023" } });
      });
    });

    it("runs the rollback on an empty table only, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);

        const allRights = async () => {
          await role(db, null);

          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [org.finance.assignment],
          );

          return rows[0]?.rights ?? [];
        };

        const rights = async () =>
          (await allRights()).filter((right) => right.startsWith("expenses."));

        const financeApprovals = [
          "contributions.approve_corrections",
          "contributions.run_refunds",
        ];

        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );

        const undo = aroundDonorMoves(PUBLICATION);

        for (const later of undo.before) {
          await db.query(insideOneTransaction(later));
        }

        await db.query(donorMoves.back);

        for (const later of undo.after) {
          await db.query(insideOneTransaction(later));
        }

        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );

        await db.query("SAVEPOINT filled");
        await plantVersion(db, org, 1, "2026-03-01");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");

        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(rights()).resolves.toEqual([]);
        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS found FROM pg_proc AS p WHERE p.proname ~ 'expense_(program|reviewer)'
           UNION ALL
           SELECT to_regclass($1)::text WHERE to_regclass($1) IS NOT NULL`,
          [TABLE],
        );

        expect(rows).toEqual([]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await expect(allRights()).resolves.toEqual(
          expect.arrayContaining(financeApprovals),
        );
        await expect(rights()).resolves.toEqual([
          "expenses.activate_program",
          "expenses.assign_reviewer",
          "expenses.cancel_program",
          "expenses.manage_program",
          "expenses.review",
        ]);
      });
    });

    it.each([
      ["rollback", `rollback_${MIGRATION}`],
      ["forward", MIGRATION],
    ] as const)(
      "refuses to replace authz.assignment_capabilities(uuid) when its definition changed (%s)",
      async (direction, sqlFile) => {
        await inTx(db, async () => {
          await role(db, null);

          for (const later of undoing(filesFrom(PUBLICATION))) {
            await db.query(insideOneTransaction(later));
          }

          if (direction === "forward") {
            await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
          }

          const definition = async () => {
            const { rows } = await db.query(
              "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS source",
            );

            return readText(readRow(rows[0]).source);
          };

          const anchor = "('staff_finance', 'contributions.manage_receipts'),";

          const changed = (await definition()).replace(
            anchor,
            `${anchor} ('staff_finance', 'test.extra_capability'),`,
          );

          expect(changed).toContain("test.extra_capability");
          await db.query(changed);
          await db.query("SAVEPOINT before_migration");
          await expect(db.query(insideOneTransaction(sqlFile))).rejects.toThrow(
            "authz.assignment_capabilities(uuid)",
          );
          await db.query("ROLLBACK TO SAVEPOINT before_migration");
          await expect(definition()).resolves.toBe(changed);
        });
      },
    );
  },
);
