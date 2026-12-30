import { assert, describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { z } from "zod";
import { graph, id, tenant, worker, today, list } from "./harness";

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
from generate_series(1,2000) n cross join generate_series(1,6) i`,
          [tenant, worker],
        );
        await db.query(
          `insert into posted_gifts(tenant_id,id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode)
select $1,md5('gift '||n||' '||i)::uuid,'gift '||n||' '||i,'manual',md5('608 donor '||n)::uuid,$2,100,'usd',${today}-i,'eligible','human'
from generate_series(1,2000) n cross join generate_series(1,6) i`,
          [tenant, id.entity],
        );
        await db.query(
          `insert into posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,amount,missionary_id)
select $1,md5('gift '||n||' '||i)::uuid,$2,'usd',1,100,$3
from generate_series(1,2000) n cross join generate_series(1,6) i`,
          [tenant, id.entity, worker],
        );
        await db.query(
          `insert into recurring_groups(tenant_id,id,party_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
select $1,md5('group '||n)::uuid,$2,$2,$3,$4,'acct_al3552',false,'usd','monthly',false,'card',false,'donor_account','key'||n,'req'||n,false,'active',1
from generate_series(1,5000) n`,
          [tenant, id.donorRecord, id.entity, id.binding],
        );
        await db.query(
          `insert into recurring_lines(tenant_id,group_id,legal_entity_id,line_num,missionary_id,is_fee_cover,status)
select $1,md5('group '||n)::uuid,$2,1,$3,false,'active' from generate_series(1,5000) n`,
          [tenant, id.entity, id.workerRecord],
        );
        await db.query(
          `insert into recurring_cohorts(tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
select $1,md5('cohort '||n)::uuid,md5('group '||n)::uuid,$2,'acct_al3552',false,'managed',1 from generate_series(1,5000) n`,
          [tenant, id.binding],
        );
        await db.query(
          `insert into recurring_execution_legs(tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,p_status,is_current)
select $1,md5('cohort '||n)::uuid,1,1,'acct_al3552',false,'sub_scale'||n,'active',true from generate_series(1,5000) n`,
          [tenant],
        );
        await db.query(
          `insert into recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
select $1,md5('cohort '||n)::uuid,1,'monthly','UTC',${today},15,${today} from generate_series(1,5000) n`,
          [tenant],
        );
        await db.query("set local session_replication_role=origin");
        await db.query(
          "analyze public.donors; analyze public.donations; analyze public.posted_gifts; analyze public.posted_gift_lines; analyze public.recurring_groups; analyze public.recurring_cohorts; analyze public.recurring_lines; analyze public.recurring_execution_legs; analyze public.recurring_schedule_epochs",
        );

        const keys = await db.query<{ id: string }>(
          `select party_id id from donors where tenant_id=$1 and name like 'Example %' order by party_id`,
          [tenant],
        );

        expect(keys.rows).toHaveLength(2000);

        const cursor = (position: number) =>
          `supports:${keys.rows[position - 1]?.id}:${worker}`;

        for (const [label, options, count] of [
          ["first", {}, 51],
          ["second", { key: cursor(50) }, 51],
          ["twentieth", { key: cursor(950) }, 51],
          ["hit", { term: "Example 12" }, 51],
          ["miss", { term: "Nobody" }, 0],
        ] as const) {
          const [row] = await read(
            `explain (analyze,buffers,format json) ${list(worker, options)}`,
            "finance",
          );

          const [result] = plan.parse(row)["QUERY PLAN"];
          assert.isDefined(result);
          expect(result.Plan["Actual Rows"], label).toBe(count);
          expect(
            result["Execution Time"],
            JSON.stringify({ label, result }),
          ).toBeLessThan(500);
        }

        await expect(
          read(list(worker, { key: cursor(1999) }), "finance"),
        ).resolves.toMatchObject([{ from_party_id: keys.rows.at(-1)?.id }]);
      }),
    180_000,
  );

  it(
    "reads posted_gifts in proportion to the worker's gifts rather than the organization's",
    () =>
      setup(async () => {
        await db.query("set local session_replication_role=replica");
        await db.query(
          `insert into posted_gifts(tenant_id,id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode)
select $1,md5('org gift '||n)::uuid,'org gift '||n,'manual',$2,$3,100,'usd',${today}-(n%300),'eligible','human'
from generate_series(1,30000) n`,
          [tenant, id.donorRecord, id.entity],
        );
        await db.query(
          `insert into posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,amount,missionary_id)
select $1,md5('org gift '||n)::uuid,$2,'usd',1,100,$3 from generate_series(1,30000) n`,
          [tenant, id.entity, id.workerRecord],
        );
        await db.query(
          `insert into posted_gifts(tenant_id,id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode)
select $1,md5('worker gift '||n)::uuid,'worker gift '||n,'manual',$2,$3,100,'usd',${today}-n,'eligible','human'
from generate_series(1,5) n`,
          [tenant, id.otherDonorRecord, id.entity],
        );
        await db.query(
          `insert into posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,amount,missionary_id)
select $1,md5('worker gift '||n)::uuid,$2,'usd',1,100,$3 from generate_series(1,5) n`,
          [tenant, id.entity, worker],
        );
        await db.query("set local session_replication_role=origin");
        await db.query(
          "analyze public.posted_gifts; analyze public.posted_gift_lines",
        );

        const readCount = async () => {
          const { rows } = await db.query<{ reads: string }>(
            "select (seq_tup_read+idx_tup_fetch)::text reads from pg_stat_xact_user_tables where relname='posted_gifts'",
          );

          return Number(rows[0]?.reads ?? 0);
        };

        const before = await readCount();

        await expect(
          read(list(worker, { types: ["supports"] }), "finance"),
        ).resolves.toMatchObject([
          { from_party_id: id.otherDonorRecord, to_party_id: worker },
        ]);

        const after = await readCount();
        expect(after - before).toBeLessThan(500);
      }),
    120_000,
  );
});
