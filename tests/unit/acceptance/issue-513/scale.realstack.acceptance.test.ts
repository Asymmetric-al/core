import { describe, expect, it } from "vitest";

import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import { anchor, candidates, due, filed, organization, scan } from "./harness";

describe.skipIf(!ADMIN_URL)("AL-513 nightly search", () => {
  const { db, rollback } = migrated();

  it(
    "scans 40,000 people sharing mailboxes immediately after import with stale statistics",
    () =>
      rollback(async () => {
        const tenant = await organization(db);
        await db.query("set local session_replication_role=replica");
        await db.query(`with small as (
          insert into public.tenants(name,slug)
          select 'Small',gen_random_uuid()::text from generate_series(1,500) returning id
        ), people as (
          insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
          select id,i::text,'person','staff' from small cross join generate_series(1,6) i
          returning tenant_id,id,display_name
        ), donors as (
          insert into public.donors(tenant_id,party_id,type,name,email)
          select tenant_id,id,'individual',display_name,
            case when display_name='1' then 'family@example.org' end from people
          returning tenant_id,party_id,name
        )
        insert into public.crm_shared_mailboxes(tenant_id,party_id,email_normalized,identity,separate_from)
        select tenant_id,ids[2],'family@example.org',gen_random_uuid()::text,ids[1:1]
        from (select tenant_id,array_agg(party_id order by name) ids from donors group by tenant_id) families`);
        await db.query(
          "analyze public.donors; analyze public.parties; analyze public.crm_shared_mailboxes",
        );
        await db.query(
          `with people as (
            insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
            select $1,i::text,'person','staff' from generate_series(0,39999) i
            returning id,display_name::int as i
          ), families as (
            select id,i,i/4 as family,'family'||(i/4)||'@example.org' as email,
              array_agg(id) over (partition by i/4 order by i rows between unbounded preceding and 1 preceding) as earlier
            from people
          ), donors as (
            insert into public.donors(tenant_id,party_id,type,name,email,phone,address)
            select $1,id,'individual','Family '||family,case when i%4=0 then email end,
              '555'||lpad(family::text,7,'0'),jsonb_build_object('street','Street '||family,'zip','001')
            from families
          )
          insert into public.crm_shared_mailboxes(tenant_id,party_id,email_normalized,identity,separate_from)
          select $1,id,email,gen_random_uuid()::text,earlier from families where i%4<>0`,
          [tenant],
        );
        await db.query("set local session_replication_role=origin");
        await due(db);
        const id = await anchor(db, tenant);
        await db.query("set local statement_timeout='60s'");
        await expect(scan(db, id)).resolves.toEqual(filed());
      }),
    150_000,
  );

  it(
    "files one pair among 20,000 people in under five seconds with another 20,000 in a second organization",
    () =>
      rollback(async () => {
        const a = await organization(db);
        const b = await organization(db);
        await db.query("set local session_replication_role=replica");
        await db.query(
          `with people as (
      insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
      select t.id,'Person '||i,'person','staff' from (values($1::uuid),($2::uuid)) as t(id) cross join generate_series(1,20000) as i
      returning id,tenant_id,display_name
    )
    insert into public.donors(tenant_id,party_id,name,type,phone,address,email)
    select tenant_id,id,case when display_name='Person 2' then 'Person 1' else display_name end,
      'individual','555'||lpad(split_part(display_name,' ',2),7,'0'),
      jsonb_build_object('street',case when display_name='Person 2' then 'Person 1' else display_name end,'zip','00000'),
      replace(display_name,' ','')||'@example.org' from people`,
          [a, b],
        );
        await db.query("set local session_replication_role=origin");
        await db.query("analyze public.donors; analyze public.parties");
        await due(db);
        const id = await anchor(db, a);
        const start = performance.now();
        const result = await scan(db, id);
        const elapsed = performance.now() - start;
        expect(result).toEqual(filed(0, 0, 1));
        expect(elapsed).toBeLessThan(5000);
        await expect(candidates(db, b)).resolves.toEqual([]);
      }),
    90_000,
  );

  it.each(["couples", "switchboards", "unique contacts", "decided pairs"])(
    "scans %s within one bounded statement",
    (distribution) =>
      rollback(async () => {
        const tenant = await organization(db);
        const size = distribution === "switchboards" ? 4000 : 20_000;
        await db.query("set local session_replication_role=replica");

        if (distribution === "couples") {
          await db.query(`with small as (
            insert into public.tenants(name,slug)
            select 'Small',gen_random_uuid()::text from generate_series(1,200) returning id
          ), records as (
            insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
            select id,'Unique','person','staff' from small returning tenant_id,id
          )
          insert into public.donors(tenant_id,party_id,name,type)
          select tenant_id,id,'Unique','individual' from records`);
        }

        await db.query(
          `with people as (
           insert into public.parties (tenant_id,display_name,party_kind,party_kind_source)
           select $1,i::text,'person','staff' from generate_series(0,$2::int-1) i
           returning id,display_name
         ), numbered as (select id,display_name::int i from people)
         insert into public.donors(tenant_id,party_id,name,type,phone,address)
         select $1,id,case when $3='decided pairs' then 'Sam '||(i/2) else 'Person'||i||' Family'||(i/2) end,
                'individual',case when $3='switchboards' then '555'||lpad((i/50)::text,7,'0') end,
                case when $3<>'switchboards' then jsonb_build_object(
                  'street','Street '||(case when $3='unique contacts' then i else i/2 end),'zip','001') end
           from numbered`,
          [tenant, size, distribution],
        );

        if (distribution === "decided pairs") {
          await db.query(
            `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence)
           select $1,(members)[1],(members)[2],'low' from (
             select array_agg(id) as members from public.donors where tenant_id=$1 group by name
           ) groups`,
            [tenant],
          );
        }

        await db.query(
          "set local session_replication_role=origin; analyze public.donors; analyze public.parties; analyze public.donor_merge_candidates",
        );
        await due(db);
        const id = await anchor(db, tenant);
        await db.query("set local statement_timeout='20s'");
        await expect(scan(db, id)).resolves.toEqual(filed());
      }),
    120_000,
  );
});
