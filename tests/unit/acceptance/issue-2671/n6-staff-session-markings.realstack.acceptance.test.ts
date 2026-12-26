import { readColumn } from "../../../fixtures/pg-results";
import { z } from "zod";
import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  isLoopbackDatabaseUrl,
  spawnPsql,
} from "../../../../scripts/lib/psql.mjs";

const reachSchema = z.array(
  z.looseObject({
    leaf: z.boolean(),
    volatility: z.string(),
    parallel: z.string(),
  }),
);

const GRID = "tests/integration/supabase/staff-session-markings.sql";

const planNode = z.object({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Actual Loops": z.number(),
  Plans: z.array(z.unknown()).optional(),
});

function fullProcScans(plan: unknown): number {
  const node = planNode.parse(plan);

  const scans =
    node["Node Type"] === "Seq Scan" && node["Relation Name"] === "pg_proc"
      ? node["Actual Loops"]
      : 0;

  return (node.Plans ?? []).reduce<number>(
    (total, child) => total + fullProcScans(child),
    scans,
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "readers of the staff session in the migrated database",
  () => {
    it("answer by the session's state, acting as staff and as a donor", () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

      const result = spawnPsql({
        cwd: undefined,
        input: undefined,
        databaseUrl: ADMIN_URL,
        args: ["-q", "-X", "-v", "ON_ERROR_STOP=1", "-f", GRID],
      });

      expect(result.status, result.stderr?.toString()).toBe(0);
    });

    it("checks every caller's markings without a full pg_proc scan per caller", async () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

      const { STAFF_SESSION_REACH_SQL, staffSessionMarkingProblems } =
        await import("../../../../scripts/verify/tenant-rls-catalog.mjs");

      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();

      try {
        const { rows } = await db.query(
          `select ${STAFF_SESSION_REACH_SQL} as reach`,
        );

        const reach = reachSchema.parse(readColumn(rows[0], "reach"));
        expect(reach.length).toBeGreaterThan(3);
        expect(reach.find((f) => f.leaf)).toMatchObject({
          volatility: "s",
          parallel: "s",
        });
        expect(staffSessionMarkingProblems(reach)).toEqual([]);

        const explained = await db.query(
          `explain (analyze, timing off, format json) select ${STAFF_SESSION_REACH_SQL}`,
        );

        const [{ Plan }] = z
          .tuple([z.object({ Plan: z.unknown() })])
          .parse(readColumn(explained.rows[0], "QUERY PLAN"));

        expect(fullProcScans(Plan)).toBeLessThan(reach.length);
      } finally {
        await db.end();
      }
    });

    it("charges a call only with an overload that takes as many arguments as the call can pass", async () => {
      expect(isLoopbackDatabaseUrl(ADMIN_URL)).toBe(true);

      const { STAFF_SESSION_REACH_SQL, staffSessionMarkingProblems } =
        await import("../../../../scripts/verify/tenant-rls-catalog.mjs");

      const db = new Client({ connectionString: ADMIN_URL });
      await db.connect();

      try {
        await db.query("begin");
        await db.query(`create function authz.current_tenant_id(p uuid) returns uuid language sql stable set search_path = '' as $f$ select p $f$;
          create function private.acc2671_with_argument() returns boolean language sql stable parallel safe set search_path = '' as $f$ select private.staff_session_is_current(null, null) and authz.current_tenant_id(null::uuid) is null $f$;`);

        const { rows } = await db.query(
          `select ${STAFF_SESSION_REACH_SQL} as reach`,
        );

        expect(
          staffSessionMarkingProblems(
            reachSchema.parse(readColumn(rows[0], "reach")),
          ),
        ).toEqual([
          {
            code: "STAFF_SESSION_PARALLEL_SAFER",
            function: "private.acc2671_with_argument()",
            detail:
              "marked PARALLEL SAFE but calls authz.current_tenant_id(p uuid), marked PARALLEL UNSAFE",
          },
        ]);
      } finally {
        await db.query("rollback");
        await db.end();
      }
    });
  },
);
