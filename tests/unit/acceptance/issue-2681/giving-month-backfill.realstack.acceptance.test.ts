import { requiredFixture } from "./wp8a-rest1-harness";
import { readBoolean, readRow, readRows } from "./postgres-result";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  databaseRunner,
  main,
} from "../../../../scripts/db/backfill-donor-giving.mjs";
import { isLoopbackDatabaseUrl } from "../../../../scripts/lib/psql.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  removeTwoTenants,
  role,
  seedTwoTenants,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side } from "./wp8a-rest2a-harness";

const SCRIPT = "scripts/db/backfill-donor-giving.mjs";

const MEASURE =
  process.env.MEASURE_GIVING_MONTH_BACKFILL_TIME === "1" && !process.env.CI;

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const ROWS = `SELECT currency, month_start::text AS month, shard::int AS shard, designated_cents::text AS d,
    fee_cover_cents::text AS f, gift_count::text AS n, ready, updated_at::text AS at
  FROM private.giving_month WHERE tenant_id = $1 ORDER BY currency, month_start, shard`;

type Books = { entity: string; currency: string; fund: string };

type Gift = { donor: string; day: string; amount: number };

const idOn = (shard: number) =>
  (Math.floor(Math.random() * 16) * 16 + shard).toString(16).padStart(2, "0") +
  randomUUID().slice(2);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 giving month backfill: the --months mode rebuilds one organization's month buckets from the ledger to coverage complete and never touches another organization",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function committed<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await fn();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function donors(side: Side, shards: number[]) {
      const ids = shards.map(idOn);

      await db.query(
        `WITH p AS (
           INSERT INTO public.parties (id, tenant_id, display_name)
           SELECT gen_random_uuid(), $1, 'Month backfill fixture' FROM unnest($2::uuid[]) RETURNING id)
         INSERT INTO public.donors (id, tenant_id, party_id, name)
         SELECT d.id, $1, p.id, 'Month backfill fixture'
           FROM (SELECT id, row_number() OVER () AS n FROM unnest($2::uuid[]) AS id) AS d
           JOIN (SELECT id, row_number() OVER () AS n FROM p) AS p USING (n)`,
        [side.tenant, ids],
      );

      return ids;
    }

    async function give(side: Side, books: Books, gifts: Gift[]) {
      const giftRows = gifts.map((g) => ({ ...g, id: randomUUID() }));
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         SELECT g.id,$1,g.id::text,'manual',g.donor,$2,g.amount,0,$3,g.day,false,false,NULL,
                'issuer_tax_id_missing','issuer_tax_id_missing','human'
           FROM jsonb_to_recordset($4::jsonb) AS g(id uuid,donor uuid,amount bigint,day date)`,
        [side.tenant, books.entity, books.currency, JSON.stringify(giftRows)],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,g.id,$2,$3,1,$4,g.amount,false
           FROM jsonb_to_recordset($5::jsonb) AS g(id uuid,amount bigint)`,
        [
          side.tenant,
          books.entity,
          books.currency,
          books.fund,
          JSON.stringify(giftRows),
        ],
      );
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
    }

    async function world() {
      return await committed(async () => {
        await role(db, null);
        const fx = await seedTwoTenants(db);

        const usd = (s: Side) => ({
          entity: s.entity,
          currency: "usd",
          fund: s.fund,
        });

        const a = await donors(fx.A, [1, 9, 14]);
        const a1 = requiredFixture(a[0]);
        const a9 = requiredFixture(a[1]);
        const a14 = requiredFixture(a[2]);
        const b4 = requiredFixture((await donors(fx.B, [4]))[0]);
        await give(fx.A, usd(fx.A), [
          { donor: a1, day: "2026-01-05", amount: 1050 },
          { donor: a9, day: "2026-01-20", amount: 2075 },
          { donor: a1, day: "2026-02-11", amount: 333 },
          { donor: a14, day: "2026-02-28", amount: 4100 },
          { donor: a9, day: "2026-03-01", amount: 999 },
          { donor: a14, day: "2026-04-30", amount: 120 },
        ]);
        await give(fx.B, usd(fx.B), [
          { donor: b4, day: "2026-01-07", amount: 701 },
          { donor: b4, day: "2026-03-09", amount: 802 },
        ]);

        return fx;
      });
    }

    async function emptyMonths(tenant: string) {
      await role(db, null);
      await db.query("DELETE FROM private.giving_month WHERE tenant_id = $1", [
        tenant,
      ]);
    }

    async function rows(tenant: string) {
      await role(db, null);

      return readRows((await db.query(ROWS, [tenant])).rows);
    }

    const figures = (list: Awaited<ReturnType<typeof rows>>) =>
      list.map(({ at: _at, ...rest }) => rest);

    async function coverage(tenant: string) {
      await role(db, null);

      const row = readRow(
        (
          await db.query(
            "SELECT * FROM private.check_giving_month_coverage($1)",
            [tenant],
          )
        ).rows[0],
      );

      return {
        complete: readBoolean(row.complete),
        expected: Number(row.expected_buckets),
        missing: Number(row.missing_buckets),
      };
    }

    function cli(args: string[]) {
      const run = spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: "utf-8",
        timeout: 240_000,
        env: {
          ...process.env,
          BACKFILL_DATABASE_URL: ADMIN_URL,
          BACKFILL_SUPABASE_PROJECT_REF: "",
        },
      });

      return { status: run.status, output: `${run.stdout}${run.stderr}` };
    }

    async function inProcess(
      argv: string[],
      hooks: { stopAfter?: number; sleep?: () => Promise<void> } = {},
    ) {
      const signals = new EventTarget();
      const lines: string[] = [];
      const real = databaseRunner(ADMIN_URL, process.env);
      let batches = 0;
      const calls: number[] = [];
      const started = performance.now();

      const status = await main(
        argv,
        { NODE_ENV: "test" },
        {
          run: async (sql: string) => {
            const before = performance.now();
            const out = await real(sql);

            if (sql.includes("rebuild_giving_month(")) {
              calls.push(performance.now() - before);
              batches += 1;

              if (batches === hooks.stopAfter) {
                signals.dispatchEvent(new Event("SIGINT"));
              }
            }

            return out;
          },
          log: (l: string) => lines.push(l),
          error: (l: string) => lines.push(l),
          sleep: hooks.sleep ?? (async () => undefined),
          signals: {
            on: signals.addEventListener.bind(signals),
            off: signals.removeEventListener.bind(signals),
          },
        },
      );

      return {
        status,
        lines,
        output: lines.join("\n"),
        calls,
        total: performance.now() - started,
      };
    }

    async function cleanup(fx: Fixture | undefined) {
      await db.query("ROLLBACK").catch(() => undefined);

      if (fx) {
        await role(db, null);
        await removeTwoTenants(db, fx);
      }
    }

    it("rebuilds an organization whose month table is empty to coverage complete in one run at the default batch of 16, changes no figure in a second run at a batch of 1 that ends the same, and leaves every month row of the second organization as it was", async () => {
      let fx: Fixture | undefined;

      try {
        fx = await world();
        const other = await rows(fx.B.tenant);
        expect(other).toHaveLength(2);
        await emptyMonths(fx.A.tenant);
        await expect(rows(fx.A.tenant)).resolves.toEqual([]);
        await expect(coverage(fx.A.tenant)).resolves.toEqual({
          complete: false,
          expected: 6,
          missing: 6,
        });

        const first = cli(["--months", "--tenant-id", fx.A.tenant]);
        expect(first.status, first.output).toBe(0);
        expect(first.output).toContain(
          `organization ${fx.A.tenant}: rebuilt in 1 batches.`,
        );
        expect(first.output).toContain(
          `organization ${fx.A.tenant}: complete=true expected=6 stored=6 missing=0 extra=0 unready=0 mismatched=0`,
        );
        expect(first.output.trim().split(/\r?\n/).at(-1)).toBe(
          "coverage: complete",
        );

        const rebuilt = await rows(fx.A.tenant);
        expect(rebuilt.map((r) => [r.month, r.d, r.n, r.ready])).toEqual([
          ["2026-01-01", "1050", "1", true],
          ["2026-01-01", "2075", "1", true],
          ["2026-02-01", "333", "1", true],
          ["2026-02-01", "4100", "1", true],
          ["2026-03-01", "999", "1", true],
          ["2026-04-01", "120", "1", true],
        ]);

        const second = cli([
          "--months",
          "--tenant-id",
          fx.A.tenant,
          "--batch-size",
          "1",
        ]);

        expect(second.status, second.output).toBe(0);
        expect(second.output).toContain(
          `organization ${fx.A.tenant}: rebuilt in 6 batches.`,
        );
        expect(second.output.trim().split(/\r?\n/).at(-1)).toBe(
          "coverage: complete",
        );
        expect(figures(await rows(fx.A.tenant))).toEqual(figures(rebuilt));
        const otherAfterBackfill = await rows(fx.B.tenant);

        expect(
          otherAfterBackfill,
          "the second organization's rows, updated_at included",
        ).toEqual(other);
      } finally {
        await cleanup(fx);
      }
    });

    it("stops part way on a signal without printing coverage: complete, and a run resumed with the printed cursor ends complete, the second organization untouched", async () => {
      let fx: Fixture | undefined;

      try {
        fx = await world();
        const other = await rows(fx.B.tenant);
        await emptyMonths(fx.A.tenant);

        const stopped = await inProcess(
          ["--months", "--tenant-id", fx.A.tenant, "--batch-size", "1"],
          {
            stopAfter: 2,
          },
        );

        expect(stopped.status, stopped.output).toBe(1);
        expect(stopped.output).not.toContain("coverage: complete");

        const cursor =
          /resume with --months --tenant-id [0-9a-f-]{36} --after-bucket (\S+), or run again\.$/.exec(
            stopped.lines.at(-1) ?? "",
          )?.[1];

        expect(cursor, stopped.output).toMatch(/^usd:2026-01-01:\d{1,2}$/);
        await expect(coverage(fx.A.tenant)).resolves.toMatchObject({
          complete: false,
          missing: 4,
        });

        const resumed = cli([
          "--months",
          "--tenant-id",
          fx.A.tenant,
          "--after-bucket",
          cursor ?? "",
        ]);

        expect(resumed.status, resumed.output).toBe(0);
        expect(resumed.output).toContain(
          `organization ${fx.A.tenant}: rebuilt in 1 batches.`,
        );
        expect(resumed.output.trim().split(/\r?\n/).at(-1)).toBe(
          "coverage: complete",
        );
        await expect(rows(fx.B.tenant)).resolves.toEqual(other);
      } finally {
        await cleanup(fx);
      }
    });

    it("meets 55P03 on a bucket another session holds, retries after that session ends and ends complete, the second organization untouched", async () => {
      let fx: Fixture | undefined;
      const holder = new Client({ connectionString: ADMIN_URL });

      try {
        fx = await world();
        const other = await rows(fx.B.tenant);
        await holder.connect();
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM private.giving_month WHERE tenant_id = $1 ORDER BY currency, month_start, shard LIMIT 1 FOR UPDATE",
          [fx.A.tenant],
        );

        const result = await inProcess(
          ["--months", "--tenant-id", fx.A.tenant, "--lock-timeout", "200"],
          { sleep: () => holder.query("COMMIT").then(() => undefined) },
        );

        expect(result.status, result.output).toBe(0);
        expect(result.lines).toContain(
          `organization ${fx.A.tenant}: batch after the start met SQLSTATE 55P03; retry 1 of 5.`,
        );
        expect(result.lines.at(-1)).toBe("coverage: complete");
        await expect(rows(fx.B.tenant)).resolves.toEqual(other);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end().catch(() => undefined);
        await cleanup(fx);
      }
    });

    describe.runIf(MEASURE)(
      "timing, only with MEASURE_GIVING_MONTH_BACKFILL_TIME=1 on a local database and never in CI: one organization keeps 3,000 posted gifts, and nothing in the schema changes @manual",
      { timeout: 1_800_000 },
      () => {
        it("reports calls, total time and slowest call of the --months mode at batch sizes 1 and 16 for one organization of 3,000 posted gifts in one currency over 12 months and all 16 shards, and asserts no duration", async () => {
          let fx: Fixture | undefined;

          try {
            expect(
              isLoopbackDatabaseUrl(ADMIN_URL),
              "the measurement writes only to a database on this machine",
            ).toBe(true);

            fx = await committed(async () => {
              await role(db, null);
              const seeded = await seedTwoTenants(db);
              const side = seeded.A;
              const shards = Array.from({ length: 160 }, (_, i) => i % 16);
              const ids = await donors(side, shards);

              const usd = {
                entity: side.entity,
                currency: "usd",
                fund: side.fund,
              };

              const gifts = Array.from({ length: 3000 }, (_, i) => ({
                donor: ids[i % ids.length] ?? "",
                day: `2025-${String((Math.floor(i / 16) % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
                amount: 500 + (i % 97) * 13,
              }));

              for (let i = 0; i < gifts.length; i += 500) {
                await give(side, usd, gifts.slice(i, i + 500));
              }

              return seeded;
            });

            const report: string[] = [];

            for (const size of ["1", "16"]) {
              await emptyMonths(fx.A.tenant);

              const run = await inProcess([
                "--months",
                "--tenant-id",
                fx.A.tenant,
                "--batch-size",
                size,
              ]);

              expect(run.status, run.output).toBe(0);
              expect(run.lines.at(-1)).toBe("coverage: complete");
              report.push(
                `batch size ${size}: ${run.calls.length} calls, ${Math.round(run.total)} ms in all, slowest call ${Math.round(Math.max(...run.calls))} ms`,
              );
            }

            console.log(report.join("\n"));
          } finally {
            await cleanup(fx);
          }
        });
      },
    );
  },
);
