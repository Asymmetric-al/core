import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { household, party } from "../issue-570/harness";
import {
  graph,
  mergedGiver,
  tenant,
  worker,
  giver,
  id,
  list,
  legacy,
  links,
  today,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-608 visible pairs before pagination", () => {
  const { db, setup, read } = graph();

  const checks = {
    [giver]: async (org: string, home: string, hidden: string) => {
      for (const endpoint of [giver, worker, home]) {
        await expect(
          read(
            list(endpoint, {
              types: ["supports", "family", "household_member"],
            }),
            "finance",
          ),
        ).resolves.toEqual([]);
      }

      await expect(
        read(list(org, { term: "otherDonorRecord" })),
      ).resolves.toEqual([]);
      await expect(read(list(org))).resolves.toMatchObject([
        { from_name: hidden },
      ]);
    },
    [worker]: async (_org: string, _home: string, hidden: string) => {
      await expect(
        read(list(giver, { term: "otherWorkerRecord" })),
      ).resolves.toEqual([]);
      await expect(
        read(list(worker, { types: ["supports"] })),
      ).resolves.toMatchObject([{ to_name: hidden }]);
    },
  };

  it.each(["source", "survivor", "middle"] as const)(
    "omits kinship and giving in both directions for a protected merge %s",
    (where) =>
      setup(async () => {
        const { home, org } = await links(db);
        await legacy(db);
        const kin = ["family", "household_member"];
        const all = await read(list(giver));
        expect(all).toHaveLength(4);

        for (const [source, kind] of [
          [giver, "person"],
          [worker, "person"],
          [home, "household"],
        ] as const) {
          const create = () =>
            kind === "person" ? party(db, kind, tenant) : household(db, tenant);

          const middle = await create();
          const survivor = await create();
          await db.query(
            "update parties set merged_into_party_id=$1 where id=$2",
            [middle, source],
          );
          await db.query(
            "update parties set merged_into_party_id=$1 where id=$2",
            [survivor, middle],
          );
          await expect(read(list(giver))).resolves.toEqual(all);
          const restricted = { source, middle, survivor }[where];
          await db.query(
            "update parties set security_level='restricted',security_level_source='manual',public_alias='Safe alias' where id=$1",
            [restricted],
          );

          const types =
            source === giver
              ? kin
              : [source === worker ? "family" : "household_member"];

          for (const endpoint of [source, giver, null]) {
            await expect(read(list(endpoint, { types }))).resolves.toEqual([]);
          }

          const hidden = where === "source" ? "Safe alias" : "Name withheld";
          await checks[source]?.(org, home, hidden);
          await db.query(
            "update parties set security_level='standard',public_alias=null where id=$1",
            [restricted],
          );
        }
      }),
    30_000,
  );

  it.each(["login", "circle", "missing"] as const)(
    "keeps a visible chain despite a protected predecessor, then hides giving from both ends (%s)",
    (ending) =>
      setup(async () => {
        await legacy(db);
        const hide = await mergedGiver(db, ending);

        for (const endpoint of [giver, worker]) {
          await expect(read(list(endpoint), "finance")).resolves.toMatchObject([
            { type_key: "supports" },
          ]);
        }

        await hide();

        for (const endpoint of [giver, worker]) {
          await expect(read(list(endpoint), "finance")).resolves.toEqual([]);
        }
      }),
  );

  async function generate() {
    await db.query("set local session_replication_role=replica");
    await db.query(
      `insert into parties(tenant_id,id,party_kind,party_kind_source,display_name,security_level,security_level_source,public_alias)
    select $1,('00000000-0608-4000-9000-'||lpad(n::text,12,'0'))::uuid,'person','staff',
    case when n>=8 then 'Matched ' else 'Page ' end||n,case when n=1 then 'restricted' else 'standard' end,'manual',
    case when n=1 then 'Private alias' end from generate_series(1,17) n`,
      [tenant],
    );
    await db.query(
      `update parties set merged_into_party_id='00000000-0608-4000-9000-000000000001'
     where tenant_id=$1 and display_name in ('Page 2','Page 3')`,
      [tenant],
    );
    await db.query(
      `insert into donors(tenant_id,id,party_id,name) select tenant_id,id,id,'Graph example'
    from parties where tenant_id=$1 and id::text like '00000000-0608-%'`,
      [tenant],
    );
    await db.query(
      "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
      [worker, id.fund],
    );
    await db.query(
      `insert into posted_gifts(tenant_id,id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode,is_anonymous)
     select $1,id,'page '||id,'manual',id,$2,100,'usd',${today},'eligible','human',right(id::text,2)='04'
     from donors where tenant_id=$1 and id::text like '00000000-0608-%' and right(id::text,2)::int<=8`,
      [tenant, id.entity],
    );
    await db.query(
      `insert into posted_gift_lines(tenant_id,id,posted_gift_id,legal_entity_id,currency,line_number,amount,missionary_id)
     select $1,id,id,$2,'usd',1,100,case when right(id::text,2)='08' then $3::uuid else $4::uuid end
     from posted_gifts where tenant_id=$1 and id::text like '00000000-0608-%'`,
      [tenant, id.entity, id.workerRecord, worker],
    );
    await db.query(
      `insert into posted_gift_successors(tenant_id,posted_gift_id,posted_gift_line_id,revision,action,fund_id,reason,command_id,actor_user_id,actor_assignment_id,command_digest)
     select $1,id,id,1,'fund_correction',$2,'Transfer to fund',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),sha256('transfer'::bytea)
     from posted_gifts where tenant_id=$1 and id='00000000-0608-4000-9000-000000000008'`,
      [tenant, id.fund],
    );
    await db.query(
      `insert into donations(tenant_id,id,donor_id,missionary_id,status,amount,refund_amount,gift_date,intake_format)
    select $1,id,id,case when right(id::text,2) in ('09','10','17') then $2::uuid else $3::uuid end,'completed',100,
      case when right(id::text,2)='11' then 100 else 0 end,${today},'legacy_header'
    from donors where tenant_id=$1 and id::text like '00000000-0608-%' and right(id::text,2)::int in (9,10,11,12,13,14,15,17)`,
      [tenant, id.workerRecord, worker],
    );
    await db.query(
      `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
    select $1,id,'edit','Move gift','api','applied',case right(id::text,2)
      when '09' then jsonb_build_object('missionaryId',$2::uuid)
      when '10' then jsonb_build_object('missionaryId',null,'fundId',$3::uuid)
      when '17' then jsonb_build_object('designationLines',jsonb_build_array(
        jsonb_build_object('missionaryId',$2::uuid,'amountCents',40),
        jsonb_build_object('missionaryId',$4::uuid,'amountCents',60)
      ))
      else jsonb_build_object('missionaryId',$4::uuid) end
    from donations where tenant_id=$1 and id::text like '00000000-0608-%' and right(id::text,2) in ('09','10','12','17')`,
      [tenant, worker, id.fund, id.workerRecord],
    );
    await db.query(
      `update recurring_groups set donor_id='00000000-0608-4000-9000-000000000016',party_id='00000000-0608-4000-9000-000000000016',needs_proof=false where id=$1`,
      [id.recurring],
    );
    await db.query(
      "update recurring_lines set missionary_id=$1 where group_id=$2",
      [worker, id.recurring],
    );
    await db.query(
      "update recurring_execution_legs set p_status='active' where id=$1",
      [id.recurringLeg],
    );
    await db.query("set local session_replication_role=origin");
  }

  it(
    "matches a full fold of generated gifts through every visible page and filtered page",
    () =>
      setup(async () => {
        await generate();

        const plain = await db.query<{ key: string; matched: boolean }>(
          `with facts as (
    select donor_id,missionary_id,fund_id from private.posted_gift_current_lines where tenant_id=$1 and effective_amount_cents>0 and is_anonymous is false
    union all
    select donor_id,missionary_id,fund_id from private.staff_report_legacy_lines($1,array(select id from donations where tenant_id=$1 and intake_format='legacy_header')) where cents>0
    union all
    select g.donor_id,l.missionary_id,l.fund_id from recurring_groups g join recurring_lines l on l.tenant_id=g.tenant_id and l.group_id=g.id
    where g.tenant_id=$1 and g.commitment_status='active' and l.status='active' and not l.is_fee_cover
  )
  select distinct 'supports:'||p.id||':'||$2::uuid as key,
      authz.staff_party_name(p.display_name,p.public_alias,p.security_level) like 'Matched %' matched
    from facts a join donors d on d.tenant_id=$1 and d.id=a.donor_id
    join parties p on p.tenant_id=d.tenant_id and p.id=d.party_id
    left join funds f on f.tenant_id=$1 and f.id=a.fund_id
    where coalesce(a.missionary_id,f.missionary_id)=$2 and not public.donor_is_restricted_party(d)
      and p.merged_into_party_id is null order by key`,
          [tenant, worker],
        );

        expect(plain.rows).toHaveLength(11);

        for (const term of [undefined, "Matched", "otherWorkerRecord"]) {
          const expected = plain.rows
            .filter((r) => term !== "Matched" || r.matched)
            .map((r) => r.key);

          for (const sort of ["startedAt", "type"]) {
            for (const limit of [1, 2, 50]) {
              const seen = [];
              let key: string | undefined;

              do {
                const rows = await read(
                  list(worker, {
                    sort,
                    term,
                    limit,
                    key,
                    value: key && sort === "type" ? "Supports" : null,
                  }),
                );

                expect(rows.map((r) => r.edge_key)).toEqual(
                  expected.slice(seen.length, seen.length + limit + 1),
                );
                seen.push(...rows.slice(0, limit).map((r) => r.edge_key));
                const last = rows[limit - 1];
                key = rows.length > limit ? String(last?.edge_key) : undefined;
              } while (key && seen.length <= expected.length);

              expect(seen).toEqual(expected);
            }
          }
        }
      }),
    60_000,
  );

  it("walks a giver page across several supported workers at limit 1 behind the cursor", () =>
    setup(async () => {
      const third = await party(db, "person", tenant);
      await db.query(
        "insert into missionaries(tenant_id,id,party_id,legal_entity_id) values($1,$2,$2,$3)",
        [tenant, third, id.entity],
      );

      for (const target of [worker, id.workerRecord, third]) {
        await legacy(db, giver, target);
      }

      const expected = [worker, id.workerRecord, third]
        .map((target) => `supports:${giver}:${target}`)
        .sort();

      for (const sort of ["startedAt", "type"]) {
        const seen: string[] = [];
        let key: string | undefined;

        do {
          const rows = await read(
            list(giver, {
              types: ["supports"],
              sort,
              limit: 1,
              key,
              value: key && sort === "type" ? "Supports" : null,
            }),
          );

          expect(rows.map((r) => String(r.edge_key))).toEqual(
            expected.slice(seen.length, seen.length + 2),
          );
          seen.push(String(rows[0]?.edge_key));
          key = rows.length > 1 ? String(rows[0]?.edge_key) : undefined;
        } while (key && seen.length <= expected.length);

        expect(seen).toEqual(expected);
      }
    }));
});
