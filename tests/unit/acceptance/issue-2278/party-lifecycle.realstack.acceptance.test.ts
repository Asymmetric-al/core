import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { staffWorkerName } from "../../../../packages/api/src/shared/staff-worker-name";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import { A, B, denied, migrated, party } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const point = "update public.parties set merged_into_party_id=$2 where id=$1";
const kinds = ["person", "org", "household", null];
const statuses = ["active", "inactive", "archived", "deceased"];

describe.skipIf(!ADMIN_URL)("AL-2278 party lifecycle", () => {
  const { db, rollback } = migrated();

  it("adds just the lifecycle, tags and survivor, without contact, giving or cultivation fields or a tag table", async () => {
    const columns = (
      await db.query<{ name: string }>(`select attname as name from pg_attribute
      where attrelid='public.parties'::regclass and attnum>0 and not attisdropped order by attnum`)
    ).rows
      .map((r) => r.name)
      .join(" ");

    expect(columns).toBe(
      "id tenant_id display_name security_level security_level_source public_alias do_not_publish import_batch_id created_at updated_at import_archived_at party_kind party_kind_source lifecycle_status tags merged_into_party_id",
    );
    expect(columns).not.toMatch(
      /email|phone|mobile|address|street|city|postal|zip|country|website/i,
    );
    expect(columns).not.toMatch(
      /total|gift|amount|giving|last_|count|score|engagement|stage/i,
    );
    expect(
      (
        await db.query(`select string_agg(tablename, ' ' order by tablename collate "C") names from pg_tables
      where schemaname='public' and tablename like '%tag%'`)
      ).rows,
    ).toEqual([
      {
        names:
          "imports_migration_staged_rows staged_gift_allocations staged_gift_audit_events staged_gift_holds staged_gifts",
      },
    ]);
    expect(
      (
        await db.query(`select attname, format_type(atttypid,atttypmod) type, attnotnull,pg_get_expr(adbin,adrelid) def,attacl
      from pg_attribute left join pg_attrdef on attrelid=adrelid and attnum=adnum
      where attrelid='public.parties'::regclass and attname in ('lifecycle_status','tags','merged_into_party_id') order by attnum`)
      ).rows,
    ).toEqual([
      {
        attname: "lifecycle_status",
        type: "text",
        attnotnull: true,
        def: "'active'::text",
        attacl: null,
      },
      {
        attname: "tags",
        type: "text[]",
        attnotnull: true,
        def: "'{}'::text[]",
        attacl: null,
      },
      {
        attname: "merged_into_party_id",
        type: "uuid",
        attnotnull: false,
        def: null,
        attacl: null,
      },
    ]);
  });

  it("validates four rules against the kind key and indexes only merged rows", async () => {
    expect(
      (
        await db.query(`select conname,pg_get_constraintdef(oid) rule, nullif(conindid,0)::regclass::text target
      from pg_constraint where conrelid='public.parties'::regclass and convalidated
      and (conname like 'parties_merged_into_%' or conname='parties_lifecycle_status_check') order by conname collate "C"`)
      ).rows,
    ).toEqual([
      {
        conname: "parties_lifecycle_status_check",
        rule: "CHECK ((lifecycle_status = ANY (ARRAY['active'::text, 'inactive'::text, 'archived'::text, 'deceased'::text])))",
        target: null,
      },
      {
        conname: "parties_merged_into_fk",
        rule: "FOREIGN KEY (tenant_id, merged_into_party_id, party_kind) REFERENCES parties(tenant_id, id, party_kind)",
        target: "parties_tenant_id_id_kind_key",
      },
      {
        conname: "parties_merged_into_kind_check",
        rule: "CHECK (((merged_into_party_id IS NULL) OR (party_kind IS NOT NULL)))",
        target: null,
      },
      {
        conname: "parties_merged_into_not_self_check",
        rule: "CHECK (((merged_into_party_id IS NULL) OR (merged_into_party_id <> id)))",
        target: null,
      },
    ]);
    expect(
      (
        await db.query(
          "select pg_get_indexdef(indexrelid) def from pg_index where indexrelid='public.parties_merged_into_idx'::regclass and indisvalid",
        )
      ).rows,
    ).toEqual([
      {
        def: "CREATE INDEX parties_merged_into_idx ON public.parties USING btree (tenant_id, merged_into_party_id) WHERE (merged_into_party_id IS NOT NULL)",
      },
    ]);
  });

  it("accepts exactly four lifecycle values, never merged or a cultivation stage", () =>
    rollback(async () => {
      const id = await party(db, "person");

      const change =
        "update public.parties set lifecycle_status=$2 where id=$1 returning lifecycle_status";

      for (const status of [
        "merged",
        "Active",
        "",
        "prospect",
        "cultivation",
        "qualified",
        "major_donor",
      ]) {
        await denied(
          db,
          "23514",
          change,
          [id, status],
          "parties_lifecycle_status_check",
        );
      }

      await denied(db, "23502", change, [id, null]);

      for (const status of statuses) {
        expect((await db.query(change, [id, status])).rows).toEqual([
          { lifecycle_status: status },
        ]);
      }
    }));

  it("stores flat text tags and starts active without tags or a pointer", () =>
    rollback(async () => {
      const id = await party(db);
      expect(
        (
          await db.query(
            "select lifecycle_status,tags,merged_into_party_id from parties where id=$1",
            [id],
          )
        ).rows,
      ).toEqual([
        { lifecycle_status: "active", tags: [], merged_into_party_id: null },
      ]);
      const change = "update parties set tags=$2 where id=$1 returning tags";
      await denied(db, "23502", change, [id, null]);
      const tags = ["blue", "two words"];
      expect((await db.query(change, [id, tags])).rows).toEqual([{ tags }]);
    }));

  it("requires a known source and a matching target for every pair of kinds", () =>
    rollback(async () => {
      const accepted = [];

      for (const from of kinds) {
        const source = await party(db, from);

        for (const to of kinds) {
          const target = await party(db, to);

          if (from === null) {
            await denied(
              db,
              "23514",
              point,
              [source, target],
              "parties_merged_into_kind_check",
            );
          } else if (from === to) {
            await db.query(point, [source, target]);
            accepted.push(from);
          } else {
            await denied(
              db,
              "23503",
              point,
              [source, target],
              "parties_merged_into_fk",
            );
          }
        }
      }

      expect(accepted).toEqual(["person", "org", "household"]);
    }));

  it("rejects self pointers", () =>
    rollback(async () => {
      expect.assertions(1);
      const id = await party(db, "person");
      await denied(
        db,
        "23514",
        point,
        [id, id],
        "parties_merged_into_not_self_check",
      );
    }));

  it("requires an existing local survivor, permits a chain and protects the target from deletion", () =>
    rollback(async () => {
      const id = await party(db, "person");

      for (const target of [randomUUID(), await party(db, "person", B)]) {
        await denied(
          db,
          "23503",
          point,
          [id, target],
          "parties_merged_into_fk",
        );
      }

      const next = await party(db, "person");
      const last = await party(db, "person");
      await db.query(point, [id, next]);
      expect((await db.query(point, [next, last])).rowCount).toBe(1);
      await denied(
        db,
        "23503",
        "delete from parties where id=$1",
        [last],
        "parties_merged_into_fk",
      );
    }));

  it("keeps live, archived, deceased and merged rows readable only by the selected organization's staff", () =>
    rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      const as = keepAs(db, id);

      for (const tenant of [id.TA, id.TB]) {
        const survivor = await party(db, "person", tenant);
        await db.query(point, [await party(db, "person", tenant), survivor]);

        for (const status of statuses.slice(1)) {
          await db.query("update parties set lifecycle_status=$1 where id=$2", [
            status,
            await party(db, "person", tenant),
          ]);
        }
      }

      const query = `select tenant_id,array_agg(distinct lifecycle_status order by lifecycle_status) statuses,
      count(merged_into_party_id)::int merged from parties where tenant_id in ('${id.TA}','${id.TB}') group by tenant_id`;

      for (const [who, tenant] of [
        [caller(id, "US", "mS", "TA"), id.TA],
        [caller(id, "UBS", "mBS", "TB"), id.TB],
      ] as const) {
        await expect(as("authenticated", who, query)).resolves.toMatchObject({
          code: null,
          rows: [
            { tenant_id: tenant, statuses: [...statuses].sort(), merged: 1 },
          ],
        });
      }

      await expect(as("anon", {}, query)).resolves.toMatchObject({
        code: "42501",
      });

      for (const role of ["anon", "authenticated"]) {
        await db.query(`set local role ${role}`);

        for (const stmt of [
          `insert into parties(tenant_id,display_name) values('${A}','Test')`,
          "update parties set tags='{}'",
          "delete from parties",
        ]) {
          await denied(db, "42501", stmt);
        }

        await db.query("reset role");
      }
    }));

  it("matches staffWorkerName even for unknown levels, blank values and Unicode whitespace", async () => {
    const inputs = [null, "", "  ", "\t\n\u00A0", "\uFEFF Name \u3000"];

    const result = await db.query<{
      display_name: string | null;
      public_alias: string | null;
      security_level: string | null;
      label: string;
    }>(
      `select display_name,public_alias,security_level,
      authz.staff_party_name(display_name,public_alias,security_level) label from unnest($1::text[]) display_name
      cross join unnest($2::text[]) public_alias cross join unnest($3::text[]) security_level`,
      [
        inputs,
        [...inputs.slice(0, -1), "\t Alias \r"],
        [
          "standard",
          "sensitive",
          "restricted",
          "high_risk",
          "unknown",
          "Standard",
          "",
          null,
        ],
      ],
    );

    expect(result.rows).toHaveLength(200);

    for (const row of result.rows) {
      expect(row.label).toBe(staffWorkerName(row));
    }
  });

  it("inlines the staff name in a query and allows an expression index", () =>
    rollback(async () => {
      const expression =
        "authz.staff_party_name(display_name,public_alias,security_level)";

      const plan = await db.query(
        `explain (verbose,format json) select ${expression} from parties`,
      );

      expect(JSON.stringify(plan.rows)).toContain("CASE");
      expect(JSON.stringify(plan.rows)).not.toContain("staff_party_name");
      await db.query(
        `create index staff_name_test on parties ((${expression}))`,
      );
    }));
});
