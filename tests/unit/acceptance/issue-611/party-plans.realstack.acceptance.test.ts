import { escapeLiteral } from "pg";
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
import {
  readColumn,
  readInteger,
  readRow,
  readText,
} from "../../../fixtures/pg-results";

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

function planNodes(value: unknown): ReturnType<typeof readRow>[] {
  const node = readRow(value);
  const children = node.Plans ?? [];

  if (!Array.isArray(children)) {
    throw new TypeError("Expected a list of child plans");
  }

  return [node, ...children.flatMap(planNodes)];
}

function expectBoundedLookups(value: unknown, query: string, size: number) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a PostgreSQL query plan");
  }

  const nodes = planNodes(readColumn(value[0], "Plan"));
  expect(nodes[1]?.["Actual Rows"], query).toBe(size);

  const scans = (name: string) =>
    nodes.filter((node) => node["Function Name"] === name);

  expect(scans("crm_party_rows"), query).toHaveLength(0);
  expect(
    scans("search_term").map((node) => node["Actual Loops"]),
    `${query} search_term`,
  ).toEqual([1]);

  const walks = scans("staff_named_merges").reduce(
    (total, node) => total + readInteger(node["Actual Loops"]),
    0,
  );

  expect(walks, `${query} staff_named_merges`).toBeLessThanOrEqual(1);

  for (const subplan of nodes.filter(
    (node) => node["Parent Relationship"] === "SubPlan",
  )) {
    const ownProfile = planNodes(subplan).some(
      (node) =>
        node["Relation Name"] === "org_profiles" &&
        node.Alias === "org" &&
        String(node["Index Cond"]).includes("id = p.id"),
    );

    expect(
      subplan["Actual Loops"],
      `${query} ${readText(subplan["Subplan Name"])}`,
    ).toBeLessThanOrEqual(ownProfile ? 10_000 : size);
  }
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

        async function explainRequest(
          query: string,
          term: string | null = null,
          joinTouch = false,
        ) {
          const payload = JSON.stringify({
            p_tenant_id: id.TA,
            p_term: term,
            ...(joinTouch && { p_join_touch: true }),
          });

          await db.query(`prepare party_page(json) as
            with pgrst_source as (
              select pgrst_call.* from (select $1 as json_data) pgrst_payload,
              lateral (select * from json_to_record(pgrst_payload.json_data)
                as _(p_tenant_id uuid, p_term text${joinTouch ? ", p_join_touch boolean" : ""}) limit 1) pgrst_body,
              lateral public.crm_party_rows(p_tenant_id := pgrst_body.p_tenant_id, p_term := pgrst_body.p_term
                ${joinTouch ? ", p_join_touch := pgrst_body.p_join_touch" : ""}) pgrst_call)
            select count(_postgrest_t),json_agg(_postgrest_t) from (
              select record.* from pgrst_source as record ${query} limit 51 offset 0
            ) _postgrest_t`);

          try {
            const result = await as(
              "authenticated",
              staff,
              `explain (analyze,timing off,format json) execute party_page(${escapeLiteral(payload)})`,
            );

            expect(result.code, result.message).toBeNull();
            expectBoundedLookups(
              readColumn(result.rows[0], "QUERY PLAN"),
              query,
              term ? 1 : 51,
            );
          } finally {
            await db.query("deallocate party_page");
          }
        }

        const byName = "order by display_name,party_id";
        await explainRequest(byName);
        await explainRequest(
          `where display_name > 'Example 000950' or (display_name = 'Example 000950' and party_id > '61100000-0000-4000-8000-000000000950') ${byName}`,
        );

        for (const flag of ["has_login", "is_worker"]) {
          const order = `order by ${flag},party_id`;
          await explainRequest(order);
          await explainRequest(
            `where ${flag}>false or (${flag}=false and party_id>'61100000-0000-4000-8000-000000000050') ${order}`,
          );
        }

        await explainRequest(
          `where party_kind='person' ${byName}`,
          "Example 099995",
        );
        await explainRequest(
          `where party_kind='org' ${byName}`,
          "Legal Example 099981",
        );
        await explainRequest(byName, "Example 099995");
        await explainRequest(
          "order by last_touch_at desc,party_id desc",
          null,
          true,
        );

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

          expect(search).toMatch(
            /Index Scan using org_profiles_.* on org_profiles org .*loops=10000\)/,
          );

          for (const source of ["parties", "donors"]) {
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
        await explainRequest(byName);
        expect(
          merged.match(
            /Function Scan on staff_named_merges .*actual rows=5000 loops=1/g,
          ),
        ).toHaveLength(1);
      }),
  );
});
