import { describe, expect, it, test } from "vitest";
import { migrated } from "../issue-570/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const names = [
  ["Gwendolyn", "gwendolyn"],
  ["Müller", "Muller"],
  ["Οδυσσεύς", "οδυσσεύσ"],
  ["أحمد", "أحمد"],
  ["می\u200Cخواهم", "میخواهم"],
  ["प्र\u200Dकाश", "प्रकाश"],
  ["대한민국", "대한민국"],
  ["John", "jhon"],
] as const;

describe.skipIf(!ADMIN_URL)("AL-619 indexed search", () => {
  const { db, rollback } = migrated();

  it("uses the same accent and sigma forms as list search, ignoring joiners on both sides", async () => {
    for (const [value, term] of [
      ...names.slice(0, -1),
      ["Mu\u0308ller", "Müller"],
      ["Οδυσσεύσ", "οδυσσεύς"],
    ]) {
      const rows = await db.query(
        `select authz.crm_search_fold($1)=authz.crm_search_fold($2) as same,
        authz.search_matches(translate($1,U&'\\200C\\200D',''),plain,pattern) as list
        from authz.search_term($2)`,
        [value, term],
      );

      expect(rows.rows, value).toEqual([{ same: true, list: true }]);
    }
  });

  it("limits the parsed search and projection to the three allowed relations and one union", async () => {
    const rows =
      await db.query(`select distinct d.refobjid::regclass::text as source from pg_depend d
      where d.classid='pg_proc'::regclass and d.refclassid='pg_class'::regclass
      and d.objid in ('private.crm_search_candidates(uuid,text,text[],text,integer)'::regprocedure,
        'public.search_crm_records(uuid,text,integer)'::regprocedure) order by 1`);

    expect(rows.rows).toEqual(
      ["donors", "org_profiles", "parties"].map((source) => ({ source })),
    );

    const sql =
      await db.query(`select p.prosecdef,pg_get_function_sqlbody(p.oid) as body
      from pg_proc p where p.oid in ('private.crm_search_candidates(uuid,text,text[],text,integer)'::regprocedure,'public.search_crm_records(uuid,text,integer)'::regprocedure)`);

    expect(sql.rows.map((row) => readColumn(row, "prosecdef"))).toEqual([
      false,
      false,
    ]);

    const body = sql.rows
      .map((row) => readText(readColumn(row, "body")))
      .join("\n");

    expect(body.match(/UNION ALL/gi)).toHaveLength(1);
    expect(body).not.toMatch(/giving|gift|donation|member_care|notes/i);
  });

  it(
    "uses the folded GIN indexes as signed-in staff among 100,000 parties",
    { timeout: 240_000 },
    () =>
      rollback(async () => {
        const id = fixtureIds();
        await db.query("set local enable_seqscan=off; discard plans");
        await db.query(fixtureSql(id));
        await db.query(
          `insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
      select $1,coalesce(($2::text[])[i], 'Example '||lpad(i::text,6,'0')),'person','staff'
      from generate_series(1,99995) i`,
          [id.TA, names.map(([name]) => name)],
        );
        await db.query("analyze public.parties; discard plans");
        await db.query(
          `insert into public.donors(tenant_id,party_id,email,phone)
      select tenant_id,id,case when display_name='John' then 'hello@orchard.test' else id||'@example.test' end,
      case when display_name='John' then '+1 (908) 221-6654' else '555000'||right(display_name,6) end
      from public.parties where tenant_id=$1 and party_kind_source='staff'
        and (display_name='John' or display_name like 'Example %0')`,
          [id.TA],
        );
        await db.query(
          `select pg_catalog.gin_clean_pending_list(index_name::regclass)
             from unnest(array['public.crm_search_party_name_idx','public.crm_search_donor_email_idx','public.crm_search_donor_phone_idx']) as index_name;
           analyze public.donors; set local enable_seqscan=default; discard plans`,
        );

        const population = await db.query(
          "select count(*)::integer as parties from public.parties where tenant_id=$1",
          [id.TA],
        );

        expect(population.rows).toEqual([{ parties: 100_000 }]);
        const as = keepAs(db, id);
        const staff = caller(id, "US", "mS", "TA");
        const plans: string[] = [];
        db.on("notice", (notice) => {
          if (
            notice.message?.includes("Seq Scan on parties") ||
            notice.message?.includes("Seq Scan on donors") ||
            notice.message?.includes("Bitmap Index Scan") ||
            notice.message?.includes("crm_search_candidates")
          ) {
            plans.push(notice.message);
          }
        });
        await db.query(`load 'auto_explain'; set local auto_explain.log_level='notice';
      set local auto_explain.log_nested_statements=on; set local auto_explain.log_analyze=on;
      set local auto_explain.log_buffers=on; set local auto_explain.log_timing=off;
      set local auto_explain.log_min_duration=0`);

        const probes = [
          ...names.map(([name, term]) => [name, term, "party_name"] as const),
          ["Οδυσσεύς", "οδυσσεύς", "party_name"],
          ["John", "jo", "party_name"],
          ["John", "orchard", "donor_email"],
          ["John", "908-221.6654", "donor_phone"],
        ] as const;

        for (const [name, term, index] of probes) {
          plans.length = 0;
          const query = `select * from public.search_crm_records('${id.TA}','${term}',20)`;
          const result = await as("authenticated", staff, query);
          expect(result.code, result.message).toBeNull();
          expect(result.rows, term).toContainEqual(
            expect.objectContaining({ display_name: name }),
          );
          const plan = plans.join("\n");
          expect(plan, term).not.toMatch(/Seq Scan on (?:parties|donors) /);
          expect(plan, term).toContain(
            `Bitmap Index Scan on crm_search_${index}_idx`,
          );
        }
      }),
  );
});
