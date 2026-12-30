import { assert, describe, expect, it, test } from "vitest";
import { z } from "zod";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  createDonor,
  createPair,
  duplicatesWorld,
  otherTenant,
  pairSql,
  tenant,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const planJsonSchema = z.object({
  "QUERY PLAN": z.array(
    z.object({
      "Execution Time": z.number(),
      Plan: z.object({
        "Actual Rows": z.number(),
        "Shared Hit Blocks": z.number().optional(),
        "Shared Read Blocks": z.number().optional(),
      }),
    }),
  ),
});

describe.skipIf(!ADMIN_URL)("AL-514 PostgREST-form scale plans", () => {
  const { db, read, setup } = duplicatesWorld();

  it("looks up creation receipts without scanning 100,000 unrelated commands", async () => {
    try {
      await setup(async () => {
        const left = await createDonor(db);
        const right = await createDonor(db);

        const pair = await createPair(db, {
          existingDonorId: left.donorId,
          incomingDonorId: right.donorId,
        });

        const blocksRead = async () => {
          const [row] = await read(
            `explain (analyze, buffers, format json) ${pairSql(pair)}`,
          );

          const [result] = planJsonSchema.parse(row)["QUERY PLAN"];
          assert.isDefined(result);

          return (
            (result.Plan["Shared Hit Blocks"] ?? 0) +
            (result.Plan["Shared Read Blocks"] ?? 0)
          );
        };

        await blocksRead();
        const before = await blocksRead();
        await db.query(
          `insert into public.crm_command_logs (tenant_id, actor_user_id, action, resource_type, resource_id, status)
           select $1, gen_random_uuid(), case when g % 10 = 0 then 'missionary.partner.create' else 'donor.update' end,
                  'donor', gen_random_uuid()::text, 'succeeded'
             from generate_series(1, 100000) g`,
          [tenant],
        );
        await db.query("analyze public.crm_command_logs");
        const after = await blocksRead();
        expect(after).toBeLessThan(before + 1000);
      });
    } finally {
      await db.query("vacuum analyze public.crm_command_logs");
    }
  }, 30_000);

  it("bounds dense pages, absent kinds and single reads at 20,000 open pairs and 100,000 people across two organizations", async () => {
    try {
      await setup(async () => {
        await db.query("set local session_replication_role = replica");

        await db.query(
          `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, security_level)
           select ('10000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  $1,
                  'Scale Person ' || g,
                  'person',
                  'staff',
                  'standard'
             from generate_series(1, 100000) g`,
          [tenant],
        );

        await db.query(
          `insert into public.donors (id, tenant_id, party_id, name, phone)
           select ('20000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  $1,
                  ('10000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  'Scale Person ' || g,
                  '+1-555-' || lpad(g::text, 7, '0')
             from generate_series(1, 100000) g`,
          [tenant],
        );

        await db.query(
          `insert into public.donor_merge_candidates (
             tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals, created_at
           )
           select $1,
                  ('20000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  ('20000000-0000-4000-8000-' || lpad((g + 20000)::text, 12, '0'))::uuid,
                  case when g <= 2000 then 'high'
                       when g <= 10000 then 'possible'
                       else 'low' end,
                  'open',
                  '["people_search","same_phone","same_name"]'::jsonb,
                  timestamptz '2026-12-01T00:00:00Z' + (g * interval '1 second')
             from generate_series(1, 20000) g`,
          [tenant],
        );

        await db.query(
          `insert into public.parties (id, tenant_id, display_name, party_kind, party_kind_source, security_level)
           select ('30000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  $1,
                  'Other Org ' || g,
                  'person',
                  'staff',
                  'standard'
             from generate_series(1, 10000) g`,
          [otherTenant],
        );

        await db.query(
          `insert into public.donors (id, tenant_id, party_id, name)
           select ('40000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  $1,
                  ('30000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  'Other Org ' || g
             from generate_series(1, 10000) g`,
          [otherTenant],
        );

        await db.query(
          `insert into public.donor_merge_candidates (
             tenant_id, existing_donor_id, incoming_donor_id, confidence, status, signals
           )
           select $1,
                  ('40000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
                  ('40000000-0000-4000-8000-' || lpad((g + 5000)::text, 12, '0'))::uuid,
                  'high',
                  'open',
                  '["people_search","same_mailbox","same_name"]'::jsonb
             from generate_series(1, 5000) g`,
          [otherTenant],
        );

        await db.query("set local session_replication_role = origin");
        await db.query(
          "analyze public.parties; analyze public.donors; analyze public.donor_merge_candidates",
        );

        const pgrstList = (payload: {
          p_tenant_id: string;
          p_limit: number;
          p_kinds?: string[];
          p_after_rank?: number;
          p_after_created_at?: string;
          p_after_id?: string;
        }) =>
          `explain (analyze, buffers, format json)
           with pgrst_source as (
             select pgrst_call.*
               from (select '${JSON.stringify(payload).replaceAll("'", "''")}'::jsonb as json_data) pgrst_payload,
                    lateral (
                      select p_tenant_id, p_donor_id, p_confidence, p_kinds,
                             p_after_rank, p_after_created_at, p_after_id, p_limit
                        from pg_catalog.jsonb_to_record(pgrst_payload.json_data)
                          as _(p_tenant_id uuid, p_donor_id uuid, p_confidence text[], p_kinds text[],
                               p_after_rank smallint, p_after_created_at timestamptz, p_after_id uuid, p_limit integer)
                       limit 1
                    ) pgrst_body,
                    lateral public.crm_duplicate_pairs(
                      p_tenant_id := pgrst_body.p_tenant_id,
                      p_donor_id := pgrst_body.p_donor_id,
                      p_confidence := pgrst_body.p_confidence,
                      p_kinds := pgrst_body.p_kinds,
                      p_after_rank := pgrst_body.p_after_rank,
                      p_after_created_at := pgrst_body.p_after_created_at,
                      p_after_id := pgrst_body.p_after_id,
                      p_limit := pgrst_body.p_limit
                    ) pgrst_call
           )
           select * from pgrst_source`;

        const [firstRow] = await read(
          pgrstList({ p_tenant_id: tenant, p_limit: 50 }),
        );

        const [firstResult] = planJsonSchema.parse(firstRow)["QUERY PLAN"];
        expect(firstResult).toBeDefined();
        expect(firstResult?.Plan["Actual Rows"]).toBe(51);

        const firstBlocks =
          (firstResult?.Plan["Shared Hit Blocks"] ?? 0) +
          (firstResult?.Plan["Shared Read Blocks"] ?? 0);

        expect(firstBlocks).toBeLessThan(10_000);

        const firstPage = await read(
          `select pair_id, confidence_rank, found_at from public.crm_duplicate_pairs('${tenant}', null, null, null, null, null, null, 50)`,
        );

        expect(firstPage).toHaveLength(51);

        const mid = await db.query<{
          id: string;
          created_at: Date;
        }>(
          `select id, created_at
             from public.donor_merge_candidates
            where tenant_id = $1 and confidence = 'possible'
            order by created_at desc, id desc
            offset 4000 limit 1`,
          [tenant],
        );

        const pivot = mid.rows[0];
        expect(pivot).toBeDefined();

        const [deepRow] = await read(
          pgrstList({
            p_tenant_id: tenant,
            p_after_rank: 2,
            p_after_created_at: pivot?.created_at.toISOString(),
            p_after_id: pivot?.id,
            p_limit: 50,
          }),
        );

        const [deepResult] = planJsonSchema.parse(deepRow)["QUERY PLAN"];
        expect(deepResult).toBeDefined();
        expect(deepResult?.Plan["Actual Rows"]).toBe(51);

        const deepBlocks =
          (deepResult?.Plan["Shared Hit Blocks"] ?? 0) +
          (deepResult?.Plan["Shared Read Blocks"] ?? 0);

        expect(deepBlocks).toBeLessThan(10_000);

        const [absentRow] = await read(
          pgrstList({ p_tenant_id: tenant, p_kinds: ["org"], p_limit: 50 }),
        );

        const [absent] = planJsonSchema.parse(absentRow)["QUERY PLAN"];
        expect(absent?.Plan["Actual Rows"]).toBe(0);
        expect(
          (absent?.Plan["Shared Hit Blocks"] ?? 0) +
            (absent?.Plan["Shared Read Blocks"] ?? 0),
        ).toBeLessThan(500_000);

        const samplePairId = String(firstPage[0]?.pair_id);

        const [singleRow] = await read(
          `explain (analyze, buffers, format json)
           with pgrst_source as (
             select pgrst_call as pair
               from (select '${JSON.stringify({ p_tenant_id: tenant, p_pair_id: samplePairId })}'::jsonb as json_data) pgrst_payload,
                    lateral (
                      select p_tenant_id, p_pair_id
                        from pg_catalog.jsonb_to_record(pgrst_payload.json_data)
                          as _(p_tenant_id uuid, p_pair_id uuid)
                       limit 1
                    ) pgrst_body,
                    lateral public.crm_duplicate_pair(
                      p_tenant_id := pgrst_body.p_tenant_id,
                      p_pair_id := pgrst_body.p_pair_id
                    ) pgrst_call
           )
           select * from pgrst_source`,
        );

        const [singleResult] = planJsonSchema.parse(singleRow)["QUERY PLAN"];
        expect(singleResult).toBeDefined();
        expect(singleResult?.Plan["Actual Rows"]).toBe(1);

        const singleBlocks =
          (singleResult?.Plan["Shared Hit Blocks"] ?? 0) +
          (singleResult?.Plan["Shared Read Blocks"] ?? 0);

        expect(singleBlocks).toBeLessThan(10_000);
      });
    } finally {
      await db.query(
        "vacuum analyze public.parties, public.donors, public.donor_merge_candidates",
      );
    }
  }, 120_000);
});
