import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  migration,
} from "../issue-2678/harness";
import { openMailReplay } from "../issue-2681/wp8b-mail-migration-replay";
import { A, party } from "../issue-570/harness";
import { blockedOrSettled } from "../shared/postgres";
import { added, commands, staff } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const up = path.basename(migration("al607_stored_relationships"));
const down = `rollback_${up}`;

const inventory = `with targets as (select oid from pg_class where relname in ('crm_relationship_types','crm_relationships') and relnamespace='public'::regnamespace)
select item from (
  select concat(relname,relacl,relrowsecurity,relforcerowsecurity) item from pg_class where oid in (select * from targets)
  union all select concat(attrelid::regclass,attname,format_type(atttypid,atttypmod),attnotnull,attacl,pg_get_expr(adbin,adrelid))
    from pg_attribute left join pg_attrdef on attrelid=adrelid and attnum=adnum where attrelid in (select * from targets) and attnum>0
  union all select concat(conname,pg_get_constraintdef(oid)) from pg_constraint where conrelid in (select * from targets)
  union all select pg_get_indexdef(indexrelid) from pg_index where indrelid in (select * from targets)
  union all select p::text from pg_policies p where tablename in ('crm_relationship_types','crm_relationships')
  union all select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal and (tgrelid in (select * from targets) or tgname like 'tenants_crm_relationship%')
  union all select concat(pg_get_functiondef(oid),proacl) from pg_proc where proname like '%crm_relationship%' or proname='crm_derived_relationship_kinds'
  union all select concat(record_type,field_key,surface,visible,editable,exportable,sensitivity_category) from field_policies where record_type like 'crm_relationship%'
) details order by item collate "C"`;

describe.skipIf(!ADMIN_URL)("AL-607 on an isolated migration replay", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let other: Client;

  const catalog = async () =>
    (await db.query<{ item: string }>(inventory)).rows;

  async function replayCatalog() {
    replay = await openMailReplay(ADMIN_URL, up);
    db = new Client({ connectionString: replay.url });
    other = new Client({ connectionString: replay.url });
    await db.connect();
    await other.connect();
    await db.query(
      "insert into tenants(name,slug) values ('Existing','existing-607')",
    );

    const before = await catalog();
    replay.apply(up);
    const after = await catalog();

    const types = await db.query(
      "select 1 from crm_relationship_types t join tenants n on t.tenant_id=n.id where n.slug='existing-607'",
    );

    replay.apply(down);
    const removed = await catalog();
    replay.apply(up);
    const restored = await catalog();
    const seed = readFileSync("supabase/seed.sql", "utf-8");
    const counts = [];

    for (let i = 0; i < 2; i++) {
      await db.query(seed);

      const { rows } = await db.query<{ types: number; edges: number }>(
        "select (select count(*)::int from crm_relationship_types) types, count(*)::int edges from crm_relationships",
      );

      counts.push(rows[0]);
    }

    return { before, after, removed, restored, types: types.rowCount, counts };
  }

  let replayed: Awaited<ReturnType<typeof replayCatalog>>;

  beforeAll(async () => {
    replayed = await replayCatalog();
  }, 150_000);

  afterAll(async () => {
    await other?.end();
    await db?.end();
    await replay?.close();
  });

  it("backfills existing organizations, restores the same catalog after rollback and reseeds twice", () => {
    expect(replayed.types).toBe(7);
    expect(replayed.after).not.toEqual(replayed.before);
    expect(replayed.removed).toEqual(replayed.before);
    expect(replayed.restored).toEqual(replayed.after);
    expect(replayed.counts).toEqual([
      { types: 14, edges: 11 },
      { types: 14, edges: 11 },
    ]);
  });

  it("refuses rollback when stored history exists", async () => {
    const sql = readFileSync(`supabase/migrations/${down}`, "utf-8");

    try {
      await expect(db.query(sql)).rejects.toMatchObject({ code: "55000" });
    } finally {
      await db.query("rollback");
    }

    expect(
      (
        await db.query(
          "select 1 from crm_relationships where ended_at is not null",
        )
      ).rows,
    ).toHaveLength(1);
  });

  async function contended<T, U>(
    first: () => Promise<T>,
    second: () => Promise<U>,
  ) {
    const holder = await backendPid(db);
    const waiter = await backendPid(other);
    await db.query("begin");
    await other.query("begin");

    try {
      const winner = await first();
      const pending = second();
      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("commit");
      const follower = await pending;
      expect(blocked).toBe(true);

      return [winner, follower] as const;
    } finally {
      await db.query("rollback");
      await other.query("rollback");
    }
  }

  it("serializes simultaneous copies and competing primaries on separate connections", async () => {
    const a = await party(db, "person");
    const b = await party(db, "person");
    await expect(
      contended(
        () => commands(db).add("family", a, b, "child"),
        () => commands(other).add("family", a, b, "child"),
      ),
    ).resolves.toMatchObject([
      { outcome: "added" },
      { outcome: "already_related" },
    ]);
    await expect(
      contended(
        () => commands(db).add("staff_assignment", staff, a, "donor_rep", true),
        () =>
          commands(other).add(
            "staff_assignment",
            staff,
            a,
            "regional_rep",
            true,
          ),
      ),
    ).resolves.toMatchObject([
      { outcome: "added" },
      { outcome: "other_primary" },
    ]);
  });

  it.each(["end", "change"])(
    "serializes a role change and an end with %s first",
    async (first) => {
      const a = await party(db, "person");

      const made = await contended(
        () => commands(db).add("family", staff, a, "child"),
        () => commands(other).add("family", a, staff, "parent"),
      );

      const { relationshipId: id } = added.parse(made[0]);

      const result = await contended(
        () =>
          first === "end"
            ? commands(db).end(id)
            : commands(db).change(id, "sibling"),
        () =>
          first === "end"
            ? commands(other).change(id, "sibling")
            : commands(other).end(id),
      );

      expect(result).toMatchObject(
        first === "end"
          ? [{ outcome: "ended" }, { outcome: "already_ended" }]
          : [{ outcome: "changed" }, { outcome: "ended" }],
      );
    },
  );

  it.each([
    "merged_into_party_id=$2",
    "lifecycle_status='archived'",
    "import_archived_at=now()",
  ])("waits for %s before validating either endpoint", async (set) => {
    const writer = db;
    const reader = commands(other);

    for (const left of [true, false]) {
      const a = await party(db, "person");
      const b = await party(db, "person");
      const values = set.includes("$2") ? [a, staff] : [a];

      const result = await contended(
        () =>
          writer.query(
            `update parties set ${set} where id=$1 and tenant_id='${A}'`,
            values,
          ),
        () => reader.add("family", left ? a : b, left ? b : a, "sibling"),
      );

      expect(result[1]).toEqual({ outcome: "party_not_present" });
    }
  });
});
