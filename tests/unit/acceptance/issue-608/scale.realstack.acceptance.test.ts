import { assert, describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { z } from "zod";
import { graph, tenant, worker, today, list } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const plan = z.object({
  "QUERY PLAN": z.array(
    z.object({
      "Execution Time": z.number(),
      Plan: z.object({
        "Actual Rows": z.number(),
        "Node Type": z.string(),
        "Shared Hit Blocks": z.number(),
      }),
    }),
  ),
});

describe.skipIf(!ADMIN_URL)("AL-608 support scale", () => {
  const { db, read, setup } = graph();

  it(
    "returns a worker page from 100,000 parties and 24,000 gifts to 2,000 givers within 500 ms",
    () =>
      setup(async () => {
        await db.query("set local session_replication_role=replica");
        await db.query(
          `insert into public.parties(tenant_id,id,display_name,party_kind,party_kind_source,security_level)
select $1,md5('608 party '||n)::uuid,'Example '||n,'person','staff','standard' from generate_series(1,100000) n`,
          [tenant],
        );
        await db.query("analyze public.parties");
        await db.query(
          `insert into public.donors(tenant_id,id,party_id,name)
select $1,md5('608 donor '||n)::uuid,md5('608 party '||n)::uuid,'Example '||n from generate_series(1,2000) n`,
          [tenant],
        );
        await db.query(
          `insert into public.donations(tenant_id,donor_id,missionary_id,status,amount,gift_date,intake_format)
select $1,md5('608 donor '||n)::uuid,$2,'completed',100,${today}-i,'legacy_header'
from generate_series(1,2000) n cross join generate_series(1,12) i`,
          [tenant, worker],
        );
        await db.query("set local session_replication_role=origin");
        await db.query("analyze public.donors; analyze public.donations");
        const sql = list(worker);

        const [row] = await read(
          `explain (analyze,buffers,format json) ${sql}`,
          "finance",
        );

        const [result] = plan.parse(row)["QUERY PLAN"];
        assert.isDefined(result);
        expect(result.Plan["Actual Rows"]).toBe(51);
        expect(result["Execution Time"], JSON.stringify(result)).toBeLessThan(
          500,
        );

        const tail = await db.query<{ id: string }>(
          `select party_id id from public.donors where tenant_id=$1 and name like 'Example %' order by party_id desc limit 2`,
          [tenant],
        );

        const [last, previous] = tail.rows;
        assert.isDefined(last);
        assert.isDefined(previous);
        await expect(
          read(
            list(worker, { key: `supports:${previous.id}:${worker}` }),
            "finance",
          ),
        ).resolves.toMatchObject([{ from_party_id: last.id }]);
      }),
    180_000,
  );
});
