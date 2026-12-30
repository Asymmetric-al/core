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
import { asService } from "../issue-2547/database-world";
import { stage, turnOn } from "../issue-2557/harness";
import {
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { RealWorld } from "../issue-2557/real-world";
import { knownPeople } from "../issue-2568/known-people";
import { importRun } from "../issue-2580/import-run";
import { describeResultsDownload } from "./download-scenarios";
import { ORIGIN, policyRow } from "./file-parts";
import { resultsOf, sightsOf } from "./results-file";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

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
  },
);
