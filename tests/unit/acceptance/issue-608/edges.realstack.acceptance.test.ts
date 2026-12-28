import {
  DERIVED_RELATIONSHIP_KINDS,
  RELATIONSHIP_PROVENANCE,
} from "../../../../packages/api/src/admin/crm/relationship-edges/service";
import { assert, describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { z } from "zod";
import {
  graph,
  tenant,
  worker,
  id,
  giver,
  links,
  legacy,
  list,
} from "./harness";
import { party } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-608 the canonical graph", () => {
  const { db, read, run, setup } = graph();

  it("shows each source from both ends with its provenance and stops deriving closed facts", () =>
    setup(async () => {
      const { home, org } = await links(db);
      await legacy(db);
      const rows = await read(list(giver));
      expect(rows).toHaveLength(4);
      expect(rows.map((row) => String(row.provenance)).sort()).toEqual(
        [...RELATIONSHIP_PROVENANCE].sort(),
      );

      const derived = await db.query(
        "select private.crm_derived_relationship_kinds() kinds",
      );

      expect(derived.rows).toEqual([{ kinds: DERIVED_RELATIONSHIP_KINDS }]);

      const expected = [
        [worker, "family", "stored", "Family of", "Family of", "sibling"],
        [
          worker,
          "supports",
          "derived_supports",
          "Supports",
          "Supported by",
          null,
        ],
        [
          home,
          "household_member",
          "derived_household",
          "Belongs to",
          "Has member",
          "child",
        ],
        [
          org,
          "org_contact",
          "derived_org_contact",
          "Contact for",
          "Has contact",
          null,
        ],
      ] as const;

      for (const [to, type, provenance, forward, inverse, role] of expected) {
        const matching = rows.filter((row) => row.type_key === type);
        expect(matching).toMatchObject([
          {
            tenant_id: tenant,
            from_party_id: giver,
            to_party_id: to,
            from_kind: "person",
            type_label: forward,
            inverse_label: inverse,
            provenance,
            relationship_role: role,
            policy_id: type === "supports" ? "supports_policy_v1" : null,
            ended_at: null,
          },
        ]);
        await expect(read(list(to, { types: [type] }))).resolves.toEqual(
          matching,
        );
      }

      expect(rows.find((row) => row.type_key === "org_contact")).toMatchObject({
        to_kind: "org",
        to_org_type: "school",
      });
      expect(rows.find((row) => row.type_key === "supports")).toMatchObject({
        edge_key: `supports:${giver}:${worker}`,
        started_at: null,
      });
      await expect(read(list(null))).resolves.toEqual(
        rows.filter((row) => row.type_key !== "supports"),
      );
      await db.query(
        "update crm_relationships set ended_at=now() where tenant_id=$1",
        [tenant],
      );
      await db.query(
        "update household_members set ended_at=now()+interval '1 day' where tenant_id=$1",
        [tenant],
      );
      await db.query(
        "update org_contacts set started_at=now()-interval '1 day',ended_at=now() where tenant_id=$1",
        [tenant],
      );
      await expect(
        read(list(giver, { state: "ended" })),
      ).resolves.toMatchObject([{ provenance: "stored" }]);
      await expect(read(list(giver))).resolves.toHaveLength(2);
      await db.query(
        "update household_members set started_at=now()-interval '1 day',ended_at=now() where tenant_id=$1",
        [tenant],
      );
      await expect(read(list(home))).resolves.toEqual([]);
      await expect(read(list(org))).resolves.toEqual([]);
      await expect(read(list(worker, { state: "all" }))).resolves.toHaveLength(
        2,
      );
    }));

  it("uses the open interval for stored, household and contact rows and returns the primary flag", () =>
    setup(async () => {
      const { home, org } = await links(db);
      await db.query(
        "update household_members set started_at=now()+interval '1 day' where household_id=$1",
        [home],
      );
      await db.query(
        "update org_contacts set started_at=now()+interval '1 day' where org_party_id=$1",
        [org],
      );

      for (const endpoint of [home, org]) {
        await expect(read(list(endpoint, { state: "all" }))).resolves.toEqual(
          [],
        );
      }

      await expect(read(list(home))).resolves.toEqual([]);
      await expect(read(list(org))).resolves.toEqual([]);
      await db.query("set local session_replication_role=replica");
      await db.query(
        "update crm_relationships set ended_at=now()+interval '1 day' where tenant_id=$1",
        [tenant],
      );
      await db.query(
        `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role,is_primary)
      select tenant_id,$2,$3,id,true,'donor_rep',true from crm_relationship_types where tenant_id=$1 and key='staff_assignment'`,
        [tenant, giver, worker],
      );
      await db.query(
        `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role,started_at)
      select tenant_id,$2,$3,id,false,'field_leader',now()+interval '1 day' from crm_relationship_types where tenant_id=$1 and key='reports_to'`,
        [tenant, giver, worker],
      );
      await db.query("set local session_replication_role=origin");
      await db.query(
        "update parties set display_name='Graph origin' where id=$1",
        [giver],
      );
      const rows = await read(list(worker, { term: "Graph origin" }));
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.type_key === "staff_assignment")).toMatchObject(
        { is_primary: true },
      );
      await expect(read(list(worker, { state: "ended" }))).resolves.toEqual([]);
      await expect(
        read(list(worker, { state: "all", types: ["reports_to"] })),
      ).resolves.toMatchObject([{ type_key: "reports_to" }]);
    }));

  it("keeps derived facts out of the catalog and exposes only one authenticated definer", () =>
    setup(async () => {
      await legacy(db);

      const before = await db.query(
        "select 1 from crm_relationships where tenant_id=$1",
        [tenant],
      );

      await expect(read(list(giver))).resolves.toHaveLength(1);
      expect(before.rowCount).toBe(0);
      expect(
        (
          await db.query(
            "select 1 from crm_relationships where tenant_id=$1 or exists(select from crm_relationship_types where key=any(private.crm_derived_relationship_kinds()))",
            [tenant],
          )
        ).rows,
      ).toEqual([]);

      const functions =
        await db.query(`select proname,prosecdef,provolatile,pg_get_userbyid(proowner) owner,proconfig @> array['search_path=""'] as pinned,
array(select role from unnest(array['public','authenticated','anon','service_role','tenant_guard'])role where has_function_privilege(role,p.oid,'execute')) roles
from pg_proc p where proname in ('crm_giving_hidden','crm_relationship_list','crm_support_edges','crm_relationship_edges') order by proname`);

      expect(functions.rows).toEqual(
        [
          "crm_giving_hidden",
          "crm_relationship_edges",
          "crm_relationship_list",
          "crm_support_edges",
        ].map((proname) => ({
          proname,
          owner: "postgres",
          provolatile: "s",
          pinned: true,
          prosecdef: proname === "crm_relationship_list",
          roles: proname === "crm_relationship_list" ? ["authenticated"] : [],
        })),
      );
    }));

  it(
    "retains equally named parties, keeps sort ties and null times stable across every page",
    () =>
      setup(async () => {
        await links(db);
        await legacy(db);
        await legacy(db, giver, id.workerRecord);

        for (let n = 0; n < 4; n++) {
          const to = await party(db, "person", tenant);
          await db.query(
            `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,relationship_role,started_at,staff_from)
select tenant_id,$2,$3,id,'sibling',now()-interval '1 day',false from crm_relationship_types where tenant_id=$1 and key='family'`,
            [tenant, giver, to],
          );
        }

        const pageRows = z.array(
          z.object({
            edge_key: z.string(),
            type_label: z.string(),
            started_at: z.string().nullable(),
          }),
        );

        for (const sort of ["startedAt", "type"]) {
          for (const descending of [true, false]) {
            const page = async (
              limit: number,
              key?: string,
              value?: string | null,
            ) =>
              pageRows.parse(
                await read(
                  `select edge_key,type_label,started_at::text from (${list(giver, { sort, descending, key, value, limit })}) page`,
                ),
              );

            const all = await page(100);
            expect(new Set(all.map((r) => r.edge_key)).size).toBe(9);

            const times = all
              .filter((row) => row.started_at === null)
              .map((row) => row.edge_key);

            expect(times).toHaveLength(2);
            expect(
              sort === "startedAt"
                ? all.slice(-2).map((row) => row.edge_key)
                : times,
            ).toEqual(times);

            const seen = [];
            let chunk = await page(1);

            while (chunk.length && seen.length <= all.length) {
              const [row] = chunk;
              assert.isDefined(row);
              seen.push(row);

              if (chunk.length === 1) {
                break;
              }

              chunk = await page(
                1,
                row.edge_key,
                sort === "startedAt" ? row.started_at : row.type_label,
              );
            }

            expect(seen).toEqual(all);
          }
        }
      }),
    30_000,
  );

  it("rejects invalid filters and cursor inputs", () =>
    setup(async () => {
      for (const options of [
        { term: "a".repeat(101) },
        { state: "unknown" },
        { sort: "amount" },
        { value: "orphan" },
        { key: "x", value: "wrong" },
        { limit: 0 },
        { limit: 101 },
        { types: [" "] },
        { sort: "type", key: "x" },
      ]) {
        await expect(run(list(giver, options))).resolves.toMatchObject({
          code: "22023",
        });
      }
    }));
});
