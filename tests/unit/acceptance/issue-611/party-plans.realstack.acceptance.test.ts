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

describe.skipIf(!ADMIN_URL)("AL-611 party plans", () => {
  const { db, rollback } = migrated();

  it(
    "inlines pages of 51 for staff among 100,000 parties, probing membership and counts only for the page",
    { timeout: 120_000 },
    () =>
      rollback(async () => {
        const id = fixtureIds();
        await db.query(fixtureSql(id));
        await db.query(
          "insert into public.parties(tenant_id,display_name) select $1, 'Warmup '||i from generate_series(1,1000) i",
          [id.TA],
        );
        await db.query("analyze public.parties");
        await db.query(
          `insert into public.parties(tenant_id, display_name,party_kind,party_kind_source,tags,created_at)
        select $1, 'Example '||lpad(i::text,6,'0'),case i%10 when 0 then 'org' when 1 then 'household' else 'person' end,
          'staff',case when i%100=0 then array['sample'] else '{}'::text[] end,now()-i*interval '1 minute'
        from generate_series(1001,99995) i`,
          [id.TA],
        );
        await db.query("analyze public.parties");
        const as = keepAs(db, id);
        const staff = caller(id, "US", "mS", "TA");
        const from = `public.crm_party_rows('${id.TA}'`;
        await expect(
          as("authenticated", staff, `select count(*)::int n from ${from})`),
        ).resolves.toMatchObject({ code: null, rows: [{ n: 100_000 }] });

        for (const [query, expected] of [
          [`${from}) order by party_kind,party_id`, "crm_parties_kind_idx"],
          [
            `${from}) order by created_at desc,party_id desc`,
            "crm_parties_created_idx",
          ],
          [`${from}) order by display_name,party_id`, "parties"],
          [`${from}) order by lifecycle_status,party_id`, "parties"],
          [`${from}) order by last_touch_at desc,party_id desc`, "parties"],
          [
            `${from}) where tags && '{sample}' order by display_name,party_id`,
            "parties",
          ],
          [
            `${from},'Example 099995') order by display_name,party_id`,
            "search_term",
          ],
        ] as const) {
          const result = await as(
            "authenticated",
            staff,
            `explain (analyze,timing off) select * from ${query} limit 51`,
          );

          expect(result.code, result.message).toBeNull();

          const plan = result.rows
            .map((row) => readText(readColumn(row, "QUERY PLAN")))
            .join("\n");

          expect(plan).toContain(expected);
          expect(plan).not.toContain("Function Scan on crm_party_rows");
          expect(plan.split("\n")[0]).toContain(
            query.includes("099995")
              ? "actual rows=1 loops=1"
              : "actual rows=51 loops=1",
          );

          for (const [, loops] of plan.matchAll(
            /(?:Aggregate|Scan .*on (?:account_links|org_contacts|household_members) )[^\n]*loops=(\d+)/g,
          )) {
            expect(Number(loops), query).toBeLessThanOrEqual(51);
          }
        }
      }),
  );
});
