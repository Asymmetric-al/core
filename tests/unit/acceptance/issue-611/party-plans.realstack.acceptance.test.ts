import { describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

async function seedDirectory(
  db: ReturnType<typeof migrated>["db"],
  tenant: string,
) {
  await db.query("set local enable_seqscan=off; discard plans");
  await db.query(
    `insert into public.parties(tenant_id,id,display_name,party_kind,party_kind_source,tags,created_at)
     select $1, ('61100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
       'Example '||lpad(i::text,6,'0'),
       case i%20 when 1 then 'org' when 2 then 'org' when 3 then 'household' when 0 then null else 'person' end,
       case when i%20<>0 then 'staff' end,
       case when i%100=0 then array['sample'] else '{}'::text[] end,now()-i*interval '1 minute'
     from generate_series(1,99995) i`,
    [tenant],
  );
  await db.query("analyze public.parties");
  await db.query(
    `insert into public.org_profiles(tenant_id,id,org_type,legal_name)
     select tenant_id,id,case when right(id::text,1)='1' then 'church' else 'school' end, 'Legal '||display_name
     from public.parties where tenant_id=$1 and party_kind='org'`,
    [tenant],
  );
  await db.query(
    `insert into public.households(tenant_id,id)
     select tenant_id,id from public.parties where tenant_id=$1 and party_kind='household'`,
    [tenant],
  );
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.donors(tenant_id,party_id,email,phone,location)
     select tenant_id,id,id||'@example.test','555-'||right(id::text,7),'City'
     from public.parties where tenant_id=$1 and party_kind is distinct from 'household'
     on conflict (tenant_id,party_id) do nothing`,
    [tenant],
  );
  await db.query("set local session_replication_role = origin");
  await db.query(
    "analyze public.donors; analyze public.org_profiles; analyze public.households",
  );
  await db.query(
    `insert into public.household_members(tenant_id,household_id,member_party_id,started_at)
     select $1,('61100000-0000-4000-8000-'||lpad((3+20*i)::text,12,'0'))::uuid,
       ('61100000-0000-4000-8000-'||lpad((8+20*i)::text,12,'0'))::uuid,now()-interval '1 day'
     from generate_series(0,3999) i`,
    [tenant],
  );
  await db.query(
    "analyze public.household_members; set local enable_seqscan=default; discard plans",
  );
}

function expectPage(plan: string, query: string) {
  expect(plan.split("\n")[0], query).toContain("actual rows=51 loops=1");
  expect(plan, query).not.toContain("Function Scan on crm_party_rows");
  expect(plan, query).not.toMatch(/temp (?:read|written)|external merge/);
  expect(plan, query).toMatch(/Index .*Scan using donors_.* on donors /);
  expect(plan, query).toMatch(
    /Index .*Scan using household_members_.* on household_members /,
  );

  expect(plan, query).not.toMatch(
    /(?:Seq Scan|Bitmap Heap Scan) on (?:donors|household_members) /,
  );

  for (const [, loops] of plan.matchAll(
    /(?:Aggregate|Scan .*on (?:donors|account_links|org_contacts|household_members) )[^\n]*loops=(\d+)/g,
  )) {
    expect(Number(loops), query).toBeLessThanOrEqual(51);
  }
}

describe.skipIf(!ADMIN_URL)("AL-611 party plans", () => {
  const { db, rollback } = migrated();

  it(
    "limits donor and household lookups to a page among 100,000 parties with 95,000 donors",
    { timeout: 240_000 },
    () =>
      rollback(async () => {
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        await seedDirectory(db, id.TA);
        const as = keepAs(db, id);
        const staff = caller(id, "US", "mS", "TA");
        const from = `public.crm_party_rows('${id.TA}'`;
        const rows = `${from})`;
        await expect(
          as("authenticated", staff, `select count(*)::int n from ${rows}`),
        ).resolves.toMatchObject({ code: null, rows: [{ n: 100_000 }] });

        async function explain(query: string) {
          const result = await as(
            "authenticated",
            staff,
            `explain (analyze,buffers,timing off) select * from ${query} limit 51`,
          );

          expect(result.code, result.message).toBeNull();

          return result.rows
            .map((row) => readText(readColumn(row, "QUERY PLAN")))
            .join("\n");
        }

        const first = `${rows} order by display_name,party_id`;
        const unmerged = await explain(first);
        expectPage(unmerged, first);
        expect(unmerged).toMatch(
          /Function Scan on staff_named_merges .*never executed/,
        );
        expect(unmerged).not.toMatch(
          /Function Scan on staff_named_merges .*actual rows/,
        );

        for (const where of [
          "party_kind='person'",
          "party_kind='org'",
          "party_kind='org' and org_type='church'",
          "party_kind='household'",
          "tags && '{sample}'",
          "display_name > 'Example 000950' or (display_name = 'Example 000950' and party_id > '61100000-0000-4000-8000-000000000950')",
        ]) {
          const query = `${rows} where ${where} order by display_name,party_id`;
          expectPage(await explain(query), query);
        }

        for (const [order, index] of [
          ["party_kind asc nulls last,party_id asc", "crm_parties_kind_idx"],
          ["party_kind desc nulls last,party_id desc", "parties"],
          ["lifecycle_status asc,party_id asc", "parties"],
          ["lifecycle_status desc,party_id desc", "parties"],
          ["created_at asc,party_id asc", "crm_parties_created_idx"],
          ["created_at desc,party_id desc", "crm_parties_created_idx"],
          ["display_name desc,party_id desc", "parties"],
        ] as const) {
          const query = `${rows} order by ${order}`;
          const plan = await explain(query);
          expectPage(plan, query);
          expect(plan).toContain(index);
        }

        for (const flag of ["has_login", "is_worker"]) {
          const order = `order by ${flag},party_id`;
          const firstPage = `${rows} ${order}`;
          const secondPage = `${rows} where ${flag}>false or (${flag}=false and party_id>'61100000-0000-4000-8000-000000000050') ${order}`;
          expectPage(await explain(firstPage), firstPage);
          expectPage(await explain(secondPage), secondPage);
        }

        const touch = await explain(
          `${from},null,true) order by last_touch_at desc,party_id desc`,
        );

        expect(touch).not.toContain("Function Scan on crm_party_rows");
        expect(
          touch.match(/Seq Scan on donors .*actual rows=95000 loops=1/g),
        ).toHaveLength(1);

        for (const order of [
          "false) order by display_name,party_id",
          "true) order by last_touch_at desc,party_id desc",
        ]) {
          const search = await explain(`${from},'Example 099995',${order}`);
          expect(search.split("\n")[0]).toContain("actual rows=1 loops=1");
          expect(search).not.toMatch(/temp (?:read|written)|external merge/);
          expect(search).toContain("search_term");

          for (const source of ["parties", "org_profiles", "donors"]) {
            const scans = search
              .split("\n")
              .filter((line) => line.includes(`Seq Scan on ${source} `));

            expect(scans, source).toHaveLength(1);
            expect(scans[0]).toContain("loops=1");
          }
        }

        await db.query(
          `update public.parties set merged_into_party_id=('61100000-0000-4000-8000-'||lpad((i+1)::text,12,'0'))::uuid
           from generate_series(4,99984,20) i
           where tenant_id=$1 and id=('61100000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid`,
          [id.TA],
        );
        await db.query("analyze public.parties");
        const merged = await explain(first);
        expectPage(merged, first);
        expect(
          merged.match(
            /Function Scan on staff_named_merges .*actual rows=5000 loops=1/g,
          ),
        ).toHaveLength(1);
      }),
  );
});
