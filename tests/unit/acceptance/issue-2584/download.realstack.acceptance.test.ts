import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin } from "../issue-2547/database-world";
import { stage, turnOn } from "../issue-2557/harness";
import {
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { idOf, knownPeople } from "../issue-2568/known-people";
import { giveLevel, leaveOutRow } from "../issue-2579/held-review";
import { importRun } from "../issue-2580/import-run";
import { describeResultsDownload } from "./download-scenarios";
import { ORIGIN, policyRow } from "./file-parts";
import { resultsOf, sightsOf } from "./results-file";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const ROWS = "public.imports_migration_staged_rows";

const LOOKED_UP = [
  ROWS,
  "public.imports_migration_row_outcomes",
  "public.imports_migration_held_rows",
  "public.imports_migration_held_reviews",
] as const;

const TEST_SIGN_IN: ReadonlySet<string> = new Set([
  "auth.sessions",
  "private.staff_session_proofs",
  "private.staff_sessions",
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2584: the migrate job supplies the admin database URL for the results as a file",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2584 the results as a file, on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const worlds: RealWorld[] = [];
    const counted: Record<string, number>[] = [];

    const makeWorld = async () => {
      const world = await realWorld(db, { commits: true });
      worlds.push(world);

      return world;
    };

    const readPolicies = async () => {
      const { rows } = await db.query(
        "select * from public.field_policies where record_type = 'import_result_rows' and surface = 'mission_control' and tenant_id is null",
      );

      return z.array(policyRow).parse(rows);
    };

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      counted.push(await committedRows(db));
    });

    afterEach(async () => {
      vi.unstubAllEnvs();

      for (const world of worlds.splice(0)) {
        await removeWorld(db, world);
      }

      const left = await committedRows(db);

      if (!isDeepStrictEqual(left, counted.at(-1))) {
        throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
      }
    });

    afterAll(async () => {
      await db.end();
    });

    describeResultsDownload("the shared scenarios", makeWorld, readPolicies);

    const everyTable = async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || c.relname as name,
                (xpath('/row/n/text()', query_to_xml(
                  format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::int as rows
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
          order by 1`,
      );

      return new Map(
        z
          .array(z.object({ name: z.string(), rows: z.number() }))
          .parse(rows)
          .map((table) => [table.name, table.rows]),
      );
    };

    const finished = async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world);
      sightsOf(s, knownPeople(s));
      s.permissions.grant(world.personOf(world.A), "export_records", {
        tenantId: world.A,
      });

      return { world, s, run: importRun(world, s) };
    };

    it("AC 10: leaves nothing behind but the audit entry and the line of the import", async () => {
      const { world, s, run } = await finished();
      const id = await run.imported([{ first_name: "Ana" }]);
      const results = resultsOf(world, readPolicies);
      const before = await everyTable();
      await expect(results.csv(s, id)).resolves.toHaveLength(2);
      await expect(results.sheet(s, id)).resolves.toHaveLength(2);
      const after = await everyTable();

      expect(
        [...after].flatMap(([name, rows]) =>
          rows === before.get(name) || TEST_SIGN_IN.has(name)
            ? []
            : [[name, rows - (before.get(name) ?? 0)]],
        ),
      ).toEqual([
        ["public.audit_logs", 2],
        ["public.imports_migration_import_activity", 2],
      ]);
    });

    it("takes an entry only for a finished import that saved somebody, with exactly its three facts", async () => {
      const { world, run } = await finished();
      const { user, assignment = "" } = world.staffOf(world.A);
      const { id } = await run.planned([{ first_name: "Ana" }]);
      const facts = { rowCount: 1, planRevision: 1, requestId: randomUUID() };

      const enter = async (details: JsonObject, changes: JsonObject = {}) =>
        await asService(db, "record_export_audit", {
          p_membership_id: assignment,
          p_actor_user_id: user,
          p_action: "import_results_downloaded",
          p_resource_type: "import",
          p_resource_id: id,
          p_details: details,
          p_ip_address: "203.0.113.7",
          p_user_agent: "a browser",
          ...changes,
        });

      await expect(enter(facts)).resolves.toMatchObject({ code: "22023" });
      await run.confirm(id);
      await expect(enter(facts)).resolves.toMatchObject({ code: "22023" });
      await run.drainAll();

      for (const wrong of [
        { ...facts, planRevision: 2 },
        { ...facts, requestId: "Ana" },
        { ...facts, name: "Ana" },
        { rowCount: 1, planRevision: 1 },
      ]) {
        await expect(enter(wrong)).resolves.toMatchObject({ code: "22023" });
      }

      await expect(
        enter(facts, { p_resource_id: randomUUID() }),
      ).resolves.toMatchObject({ code: "22023" });
      await expect(world.audited(id)).resolves.toEqual([]);
      await expect(enter(facts)).resolves.toHaveProperty("data");
      await expect(world.audited(id)).resolves.toMatchObject([
        { facts, ip_address: null, user_agent: null },
      ]);
    });

    it("reads each row of a list about once, also in tables without statistics", async () => {
      const { world, s, run } = await finished();
      const people = knownPeople(s);
      people.know("Filled");
      people.know("Held");
      people.know("Kept", { employer: "South" });
      s.answers.staff = (id) => id === idOf("Held");
      s.answers.next = ({ values }) =>
        values.some(({ value }) => value === "Nobody")
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;
      giveLevel(s);

      const id = await run.imported(
        ["Ana", "Nobody", "Filled", "Kept", "Held", "Held"].map(
          (first_name) => ({ first_name, employer: "North" }),
        ),
      );

      await expect(leaveOutRow(s, id, 6)).resolves.toMatchObject({
        outcome: "recorded",
      });

      const { user, assignment = "" } = world.staffOf(world.A);
      await expect(
        asService(db, "read_import_review_records", {
          p_membership_id: assignment,
          p_actor_user_id: user,
          p_import_id: id,
          p_plan_revision: 1,
          p_group: "left_out",
          p_outcome: null,
        }),
      ).resolves.toMatchObject({
        data: {
          outcome: "found",
          records: [
            { rows: 1, last_row: 6, left_out_in_review: true, expired: false },
          ],
        },
      });

      const copies = 500;
      const rowCount = 6 * (copies + 1);

      const rowsRead = async () => {
        const { rows } = await db.query(
          `select sum(seq_tup_read + idx_tup_fetch)::int as n
             from pg_stat_xact_user_tables where relid = any ($1::regclass[])`,
          [LOOKED_UP],
        );

        return z.object({ n: z.number() }).parse(rows[0]).n;
      };

      const cost = async (name: string, wanted: JsonObject) => {
        const before = await rowsRead();

        const answer = await asServiceWithin(db, name, {
          p_membership_id: assignment,
          p_actor_user_id: user,
          p_import_id: id,
          p_plan_revision: 1,
          ...wanted,
        });

        expect(answer).toMatchObject({ data: { outcome: "found" } });

        return (await rowsRead()) - before;
      };

      await db.query("begin");

      try {
        await db.query(
          "alter table public.imports_migration_imports disable trigger all",
        );

        for (const table of LOOKED_UP) {
          const own =
            table === ROWS
              ? "'position', t.position + 6 * n, 'content', t.content || jsonb_build_object('ordinal', t.row_number + 6 * n),"
              : "";

          await db.query(`alter table ${table} disable trigger all`);
          await db.query(
            `insert into ${table}
             select (jsonb_populate_record(t, jsonb_build_object(${own} 'row_number', t.row_number + 6 * n))).*
               from ${table} t, generate_series(1, $2::int) n where t.import_id = $1`,
            [id, copies],
          );
        }

        await db.query(
          "update public.imports_migration_held_rows set state = 'expired' where import_id = $1 and state = 'held'",
          [id],
        );
        await db.query(
          "update public.imports_migration_imports set expired_count = 1 where id = $1",
          [id],
        );
        await db.query(
          "delete from pg_statistic where starelid = any ($1::regclass[])",
          [LOOKED_UP],
        );
        await db.query(
          "update pg_class set reltuples = -1 where oid = any ($1::regclass[])",
          [LOOKED_UP],
        );

        const lists: readonly JsonObject[] = [
          { p_group: "new", p_outcome: "added" },
          { p_group: "new", p_outcome: "not_added" },
          { p_group: "fill_in", p_outcome: "filled_in" },
          { p_group: "kept", p_outcome: "kept" },
          { p_group: "left_out", p_outcome: null },
          { p_group: null, p_outcome: null },
        ];

        const costs: Record<string, number> = {};

        for (const list of lists) {
          costs[`rows ${JSON.stringify(list)}`] = await cost(
            "read_import_review_rows",
            {
              ...list,
              p_reason_code: null,
              p_problem_code: null,
              p_search: null,
              p_after_row: 0,
              p_limit: 1000,
            },
          );
          costs[`people ${JSON.stringify(list)}`] = await cost(
            "read_import_review_records",
            list,
          );
        }

        costs["did not come in"] = await cost("read_import_review_rows", {
          p_group: null,
          p_reason_code: null,
          p_problem_code: null,
          p_search: null,
          p_outcome: "did_not_come_in",
          p_after_row: 0,
          p_limit: 1000,
        });

        expect(
          Object.entries(costs).filter(([, read]) => read > 6 * rowCount),
        ).toEqual([]);

        const household = await db.query(
          `update public.imports_migration_staged_rows
              set household_key = repeat('0', 64)
            where import_id = $1 and planned = 'new'`,
          [id],
        );

        expect(household.rowCount).toBe(2 * (copies + 1));

        const before = await rowsRead();

        const added = await asServiceWithin(db, "read_import_review_rows", {
          p_membership_id: assignment,
          p_actor_user_id: user,
          p_import_id: id,
          p_plan_revision: 1,
          p_group: "new",
          p_reason_code: null,
          p_problem_code: null,
          p_search: null,
          p_outcome: "added",
          p_after_row: 0,
          p_limit: 1000,
        });

        const read = (await rowsRead()) - before;

        const { rows } = z
          .object({ rows: z.array(z.object({ household_rows: z.number() })) })
          .parse("data" in added ? added.data : null);

        expect(rows).toHaveLength(copies + 1);
        expect(new Set(rows.map((row) => row.household_rows))).toEqual(
          new Set([household.rowCount]),
        );
        expect(read).toBeLessThanOrEqual(6 * rowCount);

        const repeated = await db.query(
          `update public.imports_migration_staged_rows
              set file_source_id = ((row_number - 2) / 6)::text,
                  related_row = case when row_number % 6 = 3 then row_number - 1 end,
                  relation = case when row_number % 6 = 3 then 'same_source_id' end
            where import_id = $1 and planned = 'new'`,
          [id],
        );

        expect(repeated.rowCount).toBe(2 * (copies + 1));

        const skipped = await db.query(
          `update public.imports_migration_row_outcomes
              set reason_code = 'same_person_in_file'
            where import_id = $1 and outcome = 'not_added'`,
          [id],
        );

        expect(skipped.rowCount).toBe(copies + 1);

        const repeatedPage = async () =>
          await asServiceWithin(db, "read_import_review_rows", {
            p_membership_id: assignment,
            p_actor_user_id: user,
            p_import_id: id,
            p_plan_revision: 1,
            p_group: "new",
            p_reason_code: "related",
            p_problem_code: null,
            p_search: null,
            p_outcome: "not_added",
            p_after_row: 0,
            p_limit: 1000,
          });

        const start = await rowsRead();
        const repeats = await repeatedPage();

        const repeatedReads = (await rowsRead()) - start;

        const expected = Array.from({ length: copies + 1 }, (_, index) => ({
          row: 6 * index + 3,
          related: {
            first_repeat: 6 * index + 3,
            source_row: 6 * index + 2,
            same_household: true,
          },
        }));

        expect(repeats).toMatchObject({ data: { rows: expected } });
        expect(repeatedReads).toBeLessThanOrEqual(6 * rowCount);

        await db.query(
          "update public.imports_migration_staged_rows set file_source_id='shared' where import_id=$1 and planned='new'",
          [id],
        );
        await db.query(
          "update public.imports_migration_row_outcomes set outcome='not_added', added_record_id=null, reason_code='owner_refused' where import_id=$1 and outcome='added'",
          [id],
        );
        const beforeMissing = await rowsRead();
        const missing = await repeatedPage();
        const missingReads = (await rowsRead()) - beforeMissing;

        expect(missing).toMatchObject({
          data: {
            rows: expected.map(({ row, related }) => ({
              row,
              related: { ...related, source_row: null },
            })),
          },
        });
        expect(missingReads).toBeLessThanOrEqual(6 * rowCount);
      } finally {
        await db.query("rollback");
      }
    });
  },
);
