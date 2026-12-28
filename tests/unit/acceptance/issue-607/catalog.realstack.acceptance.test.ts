import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { A, B, denied, migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const types = [
  ["board_member", "Board member of", "Has board member", ["org"], null, false],
  [
    "church_membership",
    "Belongs to",
    "Has member",
    ["org"],
    ["member", "attender"],
    false,
  ],
  [
    "family",
    "Family of",
    "Family of",
    ["person"],
    ["spouse", "child", "parent", "sibling"],
    false,
  ],
  [
    "reports_to",
    "Reports to",
    "Leads",
    ["person"],
    ["field_leader", "regional_leader"],
    false,
  ],
  ["sending_church", "Sent by", "Sends", ["org"], null, false],
  [
    "staff_assignment",
    "Assigned to",
    "Assigned staff",
    ["person", "household", "org"],
    ["donor_rep", "regional_rep", "church_relations", "mobilizer"],
    true,
  ],
  ["volunteer", "Volunteer of", "Has volunteer", ["org"], null, false],
];

describe.skipIf(!ADMIN_URL)("AL-607 catalog and storage", () => {
  const { db, rollback } = migrated();

  const catalog = async (tenant: string) =>
    (
      await db.query({
        text: `select key,forward_label,inverse_label,to_party_kinds,role_vocabulary,requires_staff_from,from_party_kinds,is_system
      from public.crm_relationship_types where tenant_id=$1 order by key collate "C"`,
        rowMode: "array",
        values: [tenant],
      })
    ).rows;

  it("seeds exactly seven system types with both labels, endpoints and extensible roles for every organization", () =>
    rollback(async () => {
      const ids = [randomUUID(), randomUUID()];
      await db.query(
        "insert into tenants(id,name,slug) select id,'Catalog',id::text from unnest($1::uuid[]) id",
        [ids],
      );

      for (const tenant of [A, B, ...ids]) {
        await expect(catalog(tenant)).resolves.toEqual(
          types.map((t) => [...t, ["person"], true]),
        );
      }

      await db.query("delete from tenants where id=$1", [ids[0]]);
      await db.query("set local session_replication_role=replica");
      await db.query("delete from tenants where id=$1", [ids[1]]);
      await db.query("set local session_replication_role=origin");

      for (const tenant of ids) {
        await expect(catalog(tenant)).resolves.toEqual([]);
      }

      await db.query(
        "update crm_relationship_types set role_vocabulary=array_append(role_vocabulary,'new_role') where tenant_id=$1 and requires_staff_from",
        [A],
      );
      expect((await catalog(A))[5]?.[4]).toContain("new_role");
      expect((await catalog(B))[5]?.[4]).not.toContain("new_role");
    }));

  it.each(["supports", "household_member", "org_contact"])(
    "blocks %s in the catalog even for the owner",
    (key) =>
      rollback(async () => {
        expect.assertions(1);
        await denied(
          db,
          "23514",
          "update crm_relationship_types set key=$2 where tenant_id=$1 and key='family'",
          [A, key],
          "crm_relationship_types_derived_key_check",
        );
      }),
  );

  it("checks labels, keys and both kind arrays, and refuses empty, null or blank roles", () =>
    rollback(async () => {
      expect.assertions(15);

      for (const set of [
        "key='Family'",
        "key=repeat('x',64)",
        "forward_label=E'\\t'",
        "inverse_label='  '",
        ...["from_party_kinds", "to_party_kinds"].flatMap((k) =>
          ["'{}'", "'{person,NULL}'", "'{group}'"].map((v) => `${k}=${v}`),
        ),
        "role_vocabulary='{}'",
        "role_vocabulary='{sibling,NULL}'",
        "role_vocabulary=array['sibling',' ']",
        "role_vocabulary=null,requires_staff_from=true",
      ]) {
        await denied(
          db,
          "23514",
          `update crm_relationship_types set ${set} where tenant_id=$1 and key='family'`,
          [A],
        );
      }

      await denied(
        db,
        "23505",
        "update crm_relationship_types set key='family' where tenant_id=$1 and key='volunteer'",
        [A],
      );
    }));

  it("forces RLS, composite keys and both endpoint indexes", async () => {
    expect(
      (
        await db.query(`select relname,relrowsecurity,relforcerowsecurity,pg_get_constraintdef(c.oid) pk from pg_class t
      join pg_constraint c on c.conrelid=t.oid and c.contype='p'
      where t.oid in ('public.crm_relationships'::regclass,'public.crm_relationship_types'::regclass) order by relname collate "C"`)
      ).rows,
    ).toEqual(
      ["crm_relationship_types", "crm_relationships"].map((relname) => ({
        relname,
        relrowsecurity: true,
        relforcerowsecurity: true,
        pk: "PRIMARY KEY (tenant_id, id)",
      })),
    );
    expect(
      (
        await db.query(`select pg_get_indexdef(indexrelid,2,true) endpoint from pg_index where indrelid='public.crm_relationships'::regclass
      and indnkeyatts=2 and pg_get_indexdef(indexrelid,1,true)='tenant_id' and indisvalid and indpred is null and not indisunique order by 1`)
      ).rows,
    ).toEqual([{ endpoint: "from_party_id" }, { endpoint: "to_party_id" }]);
  });

  it("seeds active examples of every type, one primary per assigned party, a partner tag and ended history", async () => {
    expect(
      (
        await db.query(
          `select distinct t.key from crm_relationships r join crm_relationship_types t on (t.tenant_id,t.id)=(r.tenant_id,r.relationship_type_id)
      where r.tenant_id=$1 and ended_at is null order by 1`,
          [A],
        )
      ).rows,
    ).toEqual(types.map(([key]) => ({ key })));
    expect(
      (
        await db.query(`select to_party_id from crm_relationships where staff_from and ended_at is null
      group by tenant_id,to_party_id having count(*) filter(where is_primary)<>1`)
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "select 1 from crm_relationships where ended_at is not null",
        )
      ).rowCount,
    ).toBeGreaterThan(0);
    expect(
      (
        await db.query(
          "select 1 from parties where party_kind='org' and 'partner'=any(tags)",
        )
      ).rowCount,
    ).toBeGreaterThan(0);
  });
});
