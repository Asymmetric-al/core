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

  it("starts every search GIN index with the tenant", async () => {
    const rows =
      await db.query(`select i.indexrelid::regclass::text as name from pg_index i
      join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
      join pg_class c on c.oid=i.indexrelid join pg_am am on am.oid=c.relam
      where a.attname='tenant_id' and am.amname='gin' and c.relname like 'crm_search_%' order by 1`);

    expect(rows.rows).toEqual(
      ["donor_email", "donor_phone", "party_name"].map((field) => ({
        name: `crm_search_${field}_idx`,
      })),
    );
  });

  it("limits the parsed search and projection to the three allowed relations and one union", async () => {
    const rows =
      await db.query(`select distinct d.refobjid::regclass::text as source from pg_depend d
      where d.classid='pg_proc'::regclass and d.refclassid='pg_class'::regclass
      and d.objid in ('private.crm_search_candidates(uuid,text,text[],text,integer,uuid[])'::regprocedure,
        'public.search_crm_records(uuid,text,integer,uuid[])'::regprocedure) order by 1`);

    expect(rows.rows).toEqual(
      ["donors", "org_profiles", "parties"].map((source) => ({ source })),
    );

    const sql =
      await db.query(`select p.prosecdef,pg_get_function_sqlbody(p.oid) as body
      from pg_proc p where p.oid in ('private.crm_search_candidates(uuid,text,text[],text,integer,uuid[])'::regprocedure,'public.search_crm_records(uuid,text,integer,uuid[])'::regprocedure)`);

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
        const other = crypto.randomUUID();
        await db.query(
          "insert into public.tenants(id,name,slug) values ($1::uuid,'Other',$1::uuid::text)",
          [other],
        );
        await db.query(
          `insert into public.parties(tenant_id,display_name)
           select $1::uuid, 'Small '||i from generate_series(1,19998) i
           union all select $2::uuid,'Quill '||i from generate_series(1,100000) i`,
          [id.TB, other],
        );
        await db.query("analyze public.parties; discard plans");
        await db.query("set local session_replication_role = replica");
        await db.query(
          `insert into public.donors(tenant_id,party_id,email,mobile)
           select tenant_id,id,id||'@quillmail.example','9818276654'
           from public.parties where tenant_id=$1
           union all
           select tenant_id,id,id||'@example.test','555111'||right(display_name,6)
           from public.parties where tenant_id=$2 and display_name like 'Small %'`,
          [other, id.TB],
        );
        await db.query("set local session_replication_role = origin");
        await db.query(
          `insert into public.donors(tenant_id,party_id,email,phone,mobile)
      select tenant_id,id,case when display_name='John' then 'hello@orchard.test' else id||'@example.test' end,
      case when display_name<>'John' then '555000'||right(display_name,6) end,
      case when display_name='John' then '+1 (908) 221-6654' end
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

        await db.query("set local statement_timeout = '2s'");

        for (const [tenant, actor] of [
          [id.TA, staff],
          [id.TB, caller(id, "UBS", "mBS", "TB")],
        ] as const) {
          for (const [term, index] of [
            ["quill", "party_name"],
            ["quilt", "party_name"],
            ["quillmail", "donor_email"],
            ["9818276654", "donor_phone"],
          ] as const) {
            plans.length = 0;

            const result = await as(
              "authenticated",
              actor,
              `select * from public.search_crm_records('${tenant}','${term}',20)`,
            );

            expect(result.code, `${term} ${result.message}`).toBeNull();
            expect(result.rows).toEqual([]);
            const plan = plans.join("\n");
            expect(plan, term).not.toMatch(/Seq Scan on (?:parties|donors) /);

            const scans = plan
              .split("\n")
              .filter((line) =>
                line.includes(`Bitmap Index Scan on crm_search_${index}_idx`),
              );

            const populationLabel = tenant === id.TA ? "100k" : "20k";
            expect(
              scans.length,
              `${term} in ${populationLabel}`,
            ).toBeGreaterThan(0);

            for (const scan of scans) {
              expect(scan, term).toContain("actual rows=0");
            }
          }
        }

        const termStats = await db.query(
          `select count(*)::integer as rows from pg_stats
           where tablename in ('crm_search_party_name_idx','crm_search_donor_email_idx','crm_search_donor_phone_idx')
             and attname <> 'tenant_id'`,
        );

        expect(termStats.rows).toEqual([{ rows: 0 }]);
      }),
  );

  it(
    "finds exact names and word prefixes within two seconds for common terms across 100,000 donors",
    { timeout: 240_000 },
    () =>
      rollback(async () => {
        const id = fixtureIds();
        const as = keepAs(db, id);
        const staff = caller(id, "US", "mS", "TA");
        const broad = ["com", "org", "gma", "ex", "an", "example", "000", "00"];

        const labels = [
          ...broad,
          "Zeta Compassion",
          "Zeta Annabelle",
          "Organic",
          "Gmail",
          "Annie",
        ];

        await db.query(fixtureSql(id));
        await db.query(
          `insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
           select $1,coalesce(($2::text[])[99996-i], 'Example '||lpad(i::text,6,'0')),'person','staff'
           from generate_series(1,99995) i`,
          [id.TA, labels],
        );
        await db.query(
          "analyze public.parties; set local session_replication_role = replica",
        );
        await db.query(
          `insert into public.donors(tenant_id,party_id,email,phone)
          select p.tenant_id,p.id,right(p.id::text,12)||'@angmail.example.com.org','555000'||right(p.display_name,6)
          from public.parties p where p.tenant_id=$1 and not exists
          (select from public.donors d where (d.tenant_id,d.party_id)=(p.tenant_id,p.id))`,
          [id.TA],
        );
        await db.query(
          `set local session_replication_role = origin;
          select pg_catalog.gin_clean_pending_list(index_name::regclass)
            from unnest(array['public.crm_search_party_name_idx','public.crm_search_donor_email_idx','public.crm_search_donor_phone_idx']) as index_name;
          analyze public.donors; discard plans`,
        );
        expect(
          (
            await db.query(
              `select count(*)::integer as donors, count(distinct p.id)::integer as parties,
               current_setting('session_replication_role') as triggers
               from public.donors d join public.parties p on (p.tenant_id,p.id)=(d.tenant_id,d.party_id)
               where d.tenant_id=$1`,
              [id.TA],
            )
          ).rows,
        ).toEqual([{ donors: 100_000, parties: 100_000, triggers: "origin" }]);
        await db.query("set local statement_timeout='2s'");

        for (const term of broad) {
          const result = await as(
            "authenticated",
            staff,
            `select * from public.search_crm_records('${id.TA}','${term}',20)`,
          );

          expect(result.code, `${term} ${result.message}`).toBeNull();
          expect(result.rows[0], term).toMatchObject({ display_name: term });

          for (const name of labels.slice(broad.length).filter((label) =>
            label
              .toLowerCase()
              .split(" ")
              .some((word) => word.startsWith(term)),
          )) {
            expect(result.rows, term).toContainEqual(
              expect.objectContaining({ display_name: name }),
            );
          }
        }
      }),
  );
});
