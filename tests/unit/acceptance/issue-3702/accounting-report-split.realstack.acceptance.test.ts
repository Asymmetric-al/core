import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addEntity,
  callDoorway,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { FEES_MIGRATION } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  inTx,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import {
  FIRST_YEAR_END,
  LAST_MONTH,
  OPENED,
  SECOND_YEAR,
  emptyBook,
  sampleBook,
} from "./accounting-reports-book";
import { callReports } from "./accounting-reports-harness";
import { CLEARER_DOORWAY_MIGRATION, filesFrom, undoing } from "./books-files";
import { addDonor, postGift } from "./native-books-harness";

const FILE = "20270357366410_al2898_report_split.sql";

const migration = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const INNER = [
  "private.accounting_legal_entity_of(uuid,uuid,uuid)",
  "private.accounting_report(tenant_guard.command_context,uuid,date,date)",
  "private.accounting_report_gaps(tenant_guard.command_context,uuid,date)",
] as const;

const REPLACED = [
  "private.accounting_legal_entity(uuid,uuid)",
  "public.read_accounting_report(uuid,uuid,date,date)",
  "public.read_accounting_report_gaps(uuid,uuid,date)",
  "tenant_guard.read_accounting_report(uuid,uuid,date,date)",
  "tenant_guard.read_accounting_report_gaps(uuid,uuid,date)",
] as const;

const REPORT_MONTHS = [
  [null, null],
  [null, LAST_MONTH],
  [OPENED, FIRST_YEAR_END],
  [month(-3), month(-2)],
  [null, month(0)],
  [null, month(-21)],
  [month(-21), month(-20)],
  [null, month(1)],
  [null, `${LAST_MONTH.slice(0, 8)}02`],
  [`${LAST_MONTH.slice(0, 8)}02`, month(0)],
  [FIRST_YEAR_END, SECOND_YEAR],
  [LAST_MONTH, month(-2)],
] as const;

const GAP_MONTHS = [
  LAST_MONTH,
  month(-2),
  month(-6),
  month(-21),
  month(24),
  null,
] as const;

const comparable = (data: unknown) => {
  const answer = data === null ? {} : { ...readRow(data) };
  delete answer.fees_not_released;
  delete answer.payouts_not_released;
  delete answer.period_revision;

  return Array.isArray(answer.figures)
    ? {
        ...answer,
        figures: answer.figures.map((one) => JSON.stringify(one)).toSorted(),
      }
    : answer;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2898: the two report reads, split into who asks and what is read",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const ask = async (who: Staff, name: string, args: JsonObject) => {
      const { data, error } = await callReports(db, who, name, args);

      return { data: comparable(data), error };
    };

    const report = async (
      who: Staff,
      entity: string | null,
      [first, last]: readonly [string | null, string | null] = [null, null],
      tenant = who.tenant,
    ) =>
      await ask(who, "read_accounting_report", {
        p_tenant_id: tenant,
        p_legal_entity_id: entity,
        p_first_month: first,
        p_last_month: last,
      });

    const gaps = async (
      who: Staff,
      entity: string | null,
      last: string | null = LAST_MONTH,
      tenant = who.tenant,
    ) =>
      await ask(who, "read_accounting_report_gaps", {
        p_tenant_id: tenant,
        p_legal_entity_id: entity,
        p_last_month: last,
      });

    const doorway = async (who: Staff, entity: string | null) => {
      const { data, error } = await callDoorway(
        db,
        who,
        "read_accounting_doorway",
        { p_tenant_id: who.tenant, p_legal_entity_id: entity },
      );

      const { observed_at: _, ...answer } = data === null ? {} : readRow(data);

      return { data: answer, error };
    };

    async function twoEntities() {
      const book = await sampleBook(db);
      const { org } = book;
      const north = org.entity;
      const south = await addEntity(db, org.tenant);
      const onlySouth = await staff(db, org, "finance");
      const both = await staff(db, org, "finance");
      const none = await staff(db, org, "finance");
      await grantAllEntities(db, both);
      await role(db, null);
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [org.tenant, onlySouth.assignment, south],
      );
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'donor', true)`,
        [both.user, org.tenant],
      );

      return { book, org, north, south, onlySouth, both, none };
    }

    const withoutAssignment = async (who: Staff) => {
      const answer = await asCaller(
        db,
        who,
        "SELECT public.read_accounting_report($1, NULL, NULL, NULL) AS r",
        [who.tenant],
        { "x-asym-tenant": who.tenant },
      );

      return answer.ok
        ? { ...answer, rows: answer.rows.map(({ r }) => comparable(r)) }
        : answer;
    };

    it("answers every person as before the split", async () => {
      await inTx(db, async () => {
        const { book, org, north, south, onlySouth, both, none } =
          await twoEntities();

        const { org: bare } = await emptyBook(db);
        const donor = await addDonor(db, org.tenant);
        await postGift(db, org, donor, month(-3));
        await postGift(db, org, donor, month(-1));
        await softClose(db, org, OPENED, month(-19));
        await hardClose(db, org, OPENED);
        const missionary = await worker(db, org, "restricted");
        await role(db, null);
        await db.query(
          "UPDATE public.funds SET name = 'Support of Sam Ortiz', fund_kind = 'missionary', missionary_id = $2, is_active = false WHERE id = $1",
          [book.relief, missionary],
        );
        const unprepared = await startedOrg(db);
        const quiet = await oneEntityTenant(db);
        const development = await staff(db, org, "development");

        const everyAnswer = async () => {
          const answers: unknown[] = [];

          for (const months of REPORT_MONTHS) {
            answers.push(await report(org.finance, north, months));
          }

          for (const last of GAP_MONTHS) {
            answers.push(await gaps(org.finance, north, last));
          }

          for (const who of [org.finance, onlySouth, both, none, development]) {
            for (const entity of [null, north, south, bare.entity]) {
              answers.push(
                await report(who, entity),
                await gaps(who, entity),
                await doorway(who, entity),
              );
            }

            answers.push(await withoutAssignment(who));
          }

          for (const { finance, entity } of [bare, unprepared, quiet]) {
            answers.push(
              await report(finance, entity),
              await gaps(finance, entity),
              await report(finance, north),
              await report(finance, north, [null, null], org.tenant),
              await gaps(finance, north, LAST_MONTH, org.tenant),
            );
          }

          return answers;
        };

        await role(db, null);
        await db.query(migration(`rollback_${CLEARER_DOORWAY_MIGRATION}`));
        const split = await everyAnswer();
        await role(db, null);
        await db.query(migration(`rollback_${FILE}`));
        const before = await everyAnswer();
        await role(db, null);
        await db.query(migration(FILE));

        expect(before).toHaveLength(98);
        expect(split).toEqual(before);
        await expect(everyAnswer()).resolves.toEqual(before);

        const said = JSON.stringify(before);

        for (const outcome of [
          "found",
          "before_opening",
          "month_unknown",
          "months_not_in_one_year",
          "not_found",
          "multi_entity_not_ready",
          "setup_not_started",
          "books_not_started",
          "42501",
        ]) {
          expect(said, outcome).toContain(`"${outcome}"`);
        }

        expect(said).not.toContain("Ortiz");
      });
    }, 240_000);

    it("reads the books of a legal entity the person's assignment has, and of no other", async () => {
      await inTx(db, async () => {
        const { org, north, south, onlySouth, both, none } =
          await twoEntities();

        const found = { outcome: "found", legal_entity_id: north };
        const unknown = { outcome: "not_found" };
        const notReady = { outcome: "multi_entity_not_ready" };

        for (const [who, entity, expected] of [
          [org.finance, null, found],
          [org.finance, north, found],
          [org.finance, south, unknown],
          [onlySouth, null, notReady],
          [onlySouth, north, unknown],
          [onlySouth, south, notReady],
          [both, null, found],
          [both, north, found],
          [both, south, notReady],
          [none, null, unknown],
          [none, north, unknown],
          [none, south, unknown],
        ] as const) {
          for (const answer of [
            await report(who, entity),
            await gaps(who, entity),
          ]) {
            expect(answer).toMatchObject({ error: null, data: expected });
          }
        }
      });
    });

    it("reads by the given context alone, with nobody signed in", async () => {
      await inTx(db, async () => {
        const { org, north, onlySouth } = await twoEntities();
        const { org: other } = await emptyBook(db);
        const shown = await report(org.finance, north);
        const missing = await gaps(org.finance, north);

        const asGuard = async (
          tenant: string,
          sql: string,
          given: unknown[],
        ) => {
          await role(db, null);
          await db.query(
            `SELECT set_config('request.jwt.claims', '', true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', '', true),
                    set_config('app.current_tenant_id', '', true)`,
          );
          await role(db, "tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [tenant]);
          const { rows } = await db.query(sql, given);
          await role(db, null);

          return readRow(rows[0]);
        };

        const inner = async (
          who: Pick<Staff, "user" | "assignment">,
          entity: string | null = north,
        ) => {
          const answer = await asGuard(
            org.tenant,
            `SELECT private.accounting_report(c.ctx, $4, NULL, NULL) AS report,
                    private.accounting_report_gaps(c.ctx, $4, $5) AS gaps,
                    tenant_guard.caller_id() AS caller,
                    tenant_guard.request_assignment_id() AS assignment
               FROM (SELECT ROW($1, $2, $3, 'staff', 'finance', false)::tenant_guard.command_context AS ctx) AS c`,
            [who.user, org.tenant, who.assignment, entity, LAST_MONTH],
          );

          expect(answer).toMatchObject({ caller: null, assignment: null });

          return {
            report: comparable(answer.report),
            gaps: comparable(answer.gaps),
          };
        };

        const same = { report: shown.data, gaps: missing.data };
        const unknown = { outcome: "not_found" };
        const nothing = { report: unknown, gaps: unknown };
        expect(same).toMatchObject({
          report: { outcome: "found" },
          gaps: { outcome: "found" },
        });
        await expect(inner(org.finance)).resolves.toEqual(same);
        await expect(inner(org.finance, null)).resolves.toEqual(same);
        await expect(inner(onlySouth)).resolves.toEqual(nothing);
        await expect(inner(other.finance)).resolves.toEqual(nothing);
        await expect(inner(other.finance, null)).resolves.toEqual(nothing);
        await expect(
          asGuard(
            org.tenant,
            "SELECT e.problem FROM private.accounting_legal_entity($1, $2) AS e",
            [org.tenant, north],
          ),
        ).resolves.toEqual({ problem: "not_found" });

        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await expect(inner(org.finance)).resolves.toEqual(nothing);
      });
    });

    it("gives the inner functions to the guard alone", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS name,
                  pg_get_userbyid(p.proowner) AS owner,
                  p.prosecdef AS definer,
                  p.provolatile AS volatility,
                  l.lanname AS language,
                  p.proconfig AS config,
                  ARRAY(SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END
                          FROM aclexplode(p.proacl) AS a
                         ORDER BY 1) AS grantees
             FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
            WHERE p.oid = ANY($1::text[]::regprocedure[])
            ORDER BY p.oid::regprocedure::text COLLATE "C"`,
          [INNER],
        );

        expect(rows).toEqual(
          INNER.map((name) => ({
            name,
            owner: "postgres",
            definer: false,
            volatility: name.includes("legal_entity") ? "s" : "v",
            language: "plpgsql",
            config: ['search_path=""'],
            grantees: ["postgres", "tenant_guard"],
          })),
        );

        for (const [index, sql] of [
          "SELECT * FROM private.accounting_legal_entity_of(NULL, NULL, NULL)",
          "SELECT private.accounting_report(NULL, NULL, NULL, NULL)",
          "SELECT private.accounting_report_gaps(NULL, NULL, NULL)",
        ].entries()) {
          for (const name of ["anon", "authenticated", "service_role"]) {
            await role(db, name);
            await expect(
              attempt(db, sql),
              `${name} ${index}`,
            ).resolves.toMatchObject({ ok: false, code: "42501" });
            await role(db, null);
          }
        }
      });
    });

    it("keeps owner, rights and comment of what people call, and rolls back and forward", async () => {
      await inTx(db, async () => {
        const marksOf = async (names: readonly string[]) =>
          (
            await db.query<{
              name: string;
              owner: string;
              grants: string;
              comment: string | null;
            }>(
              `SELECT p.oid::regprocedure::text AS name, pg_get_userbyid(p.proowner) AS owner,
                      p.prosecdef, p.provolatile, p.proconfig, p.proacl::text AS grants,
                      pg_get_function_arguments(p.oid) AS arguments,
                      pg_get_function_result(p.oid) AS result,
                      obj_description(p.oid, 'pg_proc') AS comment
                 FROM unnest($1::text[]) AS n(name)
                 JOIN pg_proc AS p ON p.oid = to_regprocedure(n.name)
                ORDER BY 1`,
              [names],
            )
          ).rows;

        const textOf = async () =>
          (
            await db.query<{ name: string; text: string }>(
              `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS text
                 FROM unnest($1::text[]) AS n(name)
                 JOIN pg_proc AS p ON p.oid = to_regprocedure(n.name)
                ORDER BY 1`,
              [[...INNER, ...REPLACED]],
            )
          ).rows;

        const whole = await textOf();

        for (const name of undoing(filesFrom(FEES_MIGRATION))) {
          await db.query(migration(name));
        }

        const marks = await marksOf(REPLACED);
        const inner = await marksOf(INNER);
        const text = await textOf();
        expect(marks).toHaveLength(REPLACED.length);
        expect(inner).toHaveLength(INNER.length);
        await db.query(migration(`rollback_${FILE}`));
        await expect(marksOf(INNER)).resolves.toEqual([]);
        await expect(marksOf(REPLACED)).resolves.toEqual(marks);
        await db.query(migration(FILE));
        await expect(marksOf(REPLACED)).resolves.toEqual(marks);
        await expect(marksOf(INNER)).resolves.toEqual(inner);
        await expect(textOf()).resolves.toEqual(text);

        for (const name of filesFrom(FEES_MIGRATION)) {
          await db.query(migration(name));
        }

        await db.query("RESET search_path");
        await expect(textOf()).resolves.toEqual(whole);
      });
    });
  },
);
