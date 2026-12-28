import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { A, B, migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2278 demo seed", () => {
  const { db } = migrated();

  it("keeps donor tags, all three non-active states in both organizations and the original staff link", async () => {
    expect(
      (
        await db.query(
          `select tenant_id, array_agg(distinct lifecycle_status order by lifecycle_status) states
      from parties where tenant_id in ($1,$2) and lifecycle_status <> 'active' group by tenant_id order by tenant_id`,
          [A, B],
        )
      ).rows,
    ).toEqual(
      [A, B].map((tenant_id) => ({
        tenant_id,
        states: ["archived", "deceased", "inactive"],
      })),
    );
    expect(
      (
        await db.query(
          `select count(*)::int donors, count(*) filter (where p.tags <> coalesce(d.tags,'{}'))::int mismatches,
      count(*) filter (where cardinality(p.tags)>0)::int tagged, count(*) filter (where d.type='church' and o.org_type='church')::int churches
      from donors d join parties p on (d.tenant_id,d.party_id)=(p.tenant_id,p.id)
      left join org_profiles o on (o.tenant_id,o.id)=(p.tenant_id,p.id)
      where d.tenant_id=$1 and d.id::text ~ '^(30000000|31000000)-0000-0000-0000-'`,
          [A],
        )
      ).rows,
    ).toEqual([{ donors: 18, mismatches: 0, tagged: 15, churches: 6 }]);
    expect(
      (
        await db.query(
          `select d.id from donors d join account_links a using(tenant_id,party_id)
      where a.tenant_id=$1 and a.user_id='11111111-1111-1111-1111-111111111111'`,
          [A],
        )
      ).rows,
    ).toEqual([{ id: "30000000-0000-0000-0000-000000000001" }]);
  });

  it("keeps active household and organization examples beside the inactive and archived ones", async () => {
    expect(
      (
        await db.query(
          `select p.party_kind,p.lifecycle_status from parties p
       left join households h on h.id=p.id left join org_profiles o on o.id=p.id
       where p.tenant_id=$1 and p.merged_into_party_id is null and (h.id is not null or o.id is not null)
       order by 1,2`,
          [B],
        )
      ).rows,
    ).toEqual([
      { party_kind: "household", lifecycle_status: "active" },
      { party_kind: "household", lifecycle_status: "inactive" },
      { party_kind: "org", lifecycle_status: "active" },
      { party_kind: "org", lifecycle_status: "archived" },
    ]);
  });

  it("leaves no open tasks on archived or deceased donor records", async () => {
    expect(
      (
        await db.query(
          `select p.id from parties p join donors d on (p.tenant_id,p.id)=(d.tenant_id,d.party_id)
       join missionary_tasks t on (t.tenant_id,t.donor_id)=(d.tenant_id,d.id)
       where p.lifecycle_status in ('archived','deceased') and t.status in ('pending','in_progress')`,
        )
      ).rows,
    ).toEqual([]);
  });

  it("offers one person and one church pair for review with only a name variation and a shared phone", async () => {
    expect(
      (
        await db.query(
          `select e.id,p.party_kind,i.type
      from donor_merge_candidates c
      join donors e on (e.tenant_id,e.id)=(c.tenant_id,c.existing_donor_id)
      join donors i on (i.tenant_id,i.id)=(c.tenant_id,c.incoming_donor_id)
      join parties p on (p.tenant_id,p.id)=(c.tenant_id,i.party_id)
      join parties original on (original.tenant_id,original.id)=(c.tenant_id,e.party_id)
      where c.tenant_id=$1 and c.status='open' and c.confidence='possible' and c.signals='[{"signal":"name_phone"}]'::jsonb
      and i.email is null and i.phone=e.phone and i.name<>e.name and i.type=e.type and p.party_kind=original.party_kind
      and p.merged_into_party_id is null and original.merged_into_party_id is null order by e.id`,
          [A],
        )
      ).rows,
    ).toEqual([
      {
        id: "30000000-0000-0000-0000-000000000004",
        party_kind: "person",
        type: "individual",
      },
      {
        id: "30000000-0000-0000-0000-000000000005",
        party_kind: "org",
        type: "church",
      },
    ]);
  });

  it("keeps one merged record without a donor per kind, each pointing to a live party of its own kind", async () => {
    expect(
      (
        await db.query(
          `select p.party_kind,s.party_kind survivor,d.id donor,s.lifecycle_status,s.merged_into_party_id,
      (select count(*)::int from household_members m where m.household_id=s.id and m.ended_at is null) members
      from parties p join parties s on (s.tenant_id,s.id)=(p.tenant_id,p.merged_into_party_id)
      left join donors d on (d.tenant_id,d.party_id)=(p.tenant_id,p.id)
      where p.tenant_id=$1 order by p.party_kind`,
          [A],
        )
      ).rows,
    ).toEqual(
      ["household", "org", "person"].map((party_kind) => ({
        party_kind,
        survivor: party_kind,
        donor: null,
        lifecycle_status: "active",
        merged_into_party_id: null,
        members: party_kind === "household" ? 2 : 0,
      })),
    );
  });
});
