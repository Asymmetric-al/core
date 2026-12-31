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
import { blockedOrSettled } from "../shared/postgres";
import { party } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const up = ["party_lifecycle", "party_merge_index", "validate_party_rules"].map(
  (suffix) => path.basename(migration(`al2278_${suffix}`)),
);

const down = up.toReversed().map((file) => `rollback_${file}`);

const unchanged = `select entry from (
  select concat(c.oid::regclass,c.relacl,c.relrowsecurity,c.relforcerowsecurity) entry from pg_class c
    where c.relnamespace in ('public'::regnamespace,'private'::regnamespace,'authz'::regnamespace) and relkind in ('r','p','v','m')
  union all select concat(attrelid::regclass,attname,attacl) from pg_attribute where attacl is not null
  union all select p::text from pg_policies p
  union all select p::text from pg_publication_tables p
  union all select typname from pg_type where typtype='e'
  union all select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    and tgname not in ('donor_merge_redirects_guard_kind','donors_guard_redirected_move','parties_guard_merge_survivor','import_person_touch_merged_into_party_id')
  union all select concat(oid::regprocedure,proacl) from pg_proc
    where proname not in ('staff_party_name','guard_donor_redirect_kind','guard_party_merge_survivor','guard_redirected_donor_move')
) inventory order by entry collate "C"`;

const catalog = `select entry from (
  select concat(attname,format_type(atttypid,atttypmod),attnotnull,pg_get_expr(adbin,adrelid),col_description(attrelid,attnum)) entry
    from pg_attribute left join pg_attrdef on attrelid=adrelid and attnum=adnum
    where attrelid='public.parties'::regclass and attnum>0 and not attisdropped
  union all select concat(conname,pg_get_constraintdef(oid),convalidated) from pg_constraint where conrelid='public.parties'::regclass
  union all select pg_get_indexdef(indexrelid) from pg_index where indrelid='public.parties'::regclass
  union all select pg_get_triggerdef(oid) from pg_trigger where tgname in ('donor_merge_redirects_guard_kind','donors_guard_redirected_move','parties_guard_merge_survivor','import_person_touch_merged_into_party_id')
  union all select concat(pg_get_functiondef(oid),proacl) from pg_proc
    where proname in ('staff_party_name','guard_donor_redirect_kind','guard_party_merge_survivor','guard_redirected_donor_move')
  union all select concat(field_key,surface,visible,editable,exportable,sensitivity_category) from field_policies where record_type='parties'
) inventory order by entry collate "C"`;

describe.skipIf(!ADMIN_URL)("AL-2278 migration replay", () => {
  let replay: Awaited<ReturnType<typeof openMailReplay>>;
  let db: Client;
  let before: unknown;
  let access: unknown;
  let after: unknown;

  const read = async (sql: string) =>
    (await db.query<{ entry: string }>(sql)).rows;

  function apply(files: string[]) {
    for (const file of files) {
      replay.apply(file);
    }
  }

  beforeAll(async () => {
    replay = await openMailReplay(ADMIN_URL, up[0]);
    db = new Client({ connectionString: replay.url });
    await db.connect();
    before = await read(catalog);
    access = await read(unchanged);
    apply(up);
    after = await read(catalog);
  }, 150_000);

  afterAll(async () => {
    await db?.end();
    await replay?.close();
  });

  it("preserves grants, policies, tables, enums and publications and limits execution to the name rule", async () => {
    await expect(read(unchanged)).resolves.toEqual(access);
    expect(
      (
        await db.query(`select proname,prosecdef,proconfig,proacl::text acl from pg_proc where proname in
      ('staff_party_name','guard_donor_redirect_kind','guard_party_merge_survivor','guard_redirected_donor_move') order by proname collate "C"`)
      ).rows,
    ).toEqual([
      ...[
        "guard_donor_redirect_kind",
        "guard_party_merge_survivor",
        "guard_redirected_donor_move",
      ].map((proname) => ({
        proname,
        prosecdef: true,
        proconfig: ['search_path=""'],
        acl: "{postgres=X/postgres}",
      })),
      {
        proname: "staff_party_name",
        prosecdef: false,
        proconfig: null,
        acl: "{postgres=X/postgres,authenticated=X/postgres,tenant_guard=X/postgres}",
      },
    ]);
    expect(
      (
        await db.query(`select a.attname from pg_attribute a where attrelid='public.parties'::regclass
      and attname in ('lifecycle_status','tags','merged_into_party_id')
      and (has_column_privilege('anon',attrelid,attnum,'SELECT,INSERT,UPDATE,REFERENCES')
        or has_column_privilege('authenticated',attrelid,attnum,'INSERT,UPDATE')
        or has_column_privilege('service_role',attrelid,attnum,'INSERT,UPDATE'))`)
      ).rows,
    ).toEqual([]);
  });

  it.each(["merged_into_party_id", "lifecycle_status", "tags"] as const)(
    "refuses to lose %s even when it is the only recorded change",
    async (field) => {
      const id = await party(db, "person");
      const survivor = await party(db, "person");

      const values = {
        merged_into_party_id: survivor,
        lifecycle_status: "inactive",
        tags: ["kept"],
      };

      await db.query(`update parties set ${field}=$2 where id=$1`, [
        id,
        values[field],
      ]);

      try {
        const sql = readFileSync(`supabase/migrations/${down.at(-1)}`, "utf-8");
        await expect(db.query(sql)).rejects.toMatchObject({ code: "55000" });
      } finally {
        await db.query("rollback");
      }

      expect(
        (await db.query(`select ${field} from parties where id=$1`, [id])).rows,
      ).toEqual([{ [field]: values[field] }]);
      await db.query("delete from parties where id in ($1,$2)", [id, survivor]);
    },
  );

  it("waits for a concurrent tag writer before refusing rollback", async () => {
    const writer = new Client({ connectionString: replay.url });
    const id = await party(db, "person");
    const sql = readFileSync(`supabase/migrations/${down.at(-1)}`, "utf-8");
    await writer.connect();

    try {
      const holder = await backendPid(writer);
      const waiter = await backendPid(db);
      await writer.query("begin");
      await writer.query("update parties set tags=array['kept'] where id=$1", [
        id,
      ]);
      const pending = db.query(sql);
      const blocked = await blockedOrSettled(writer, pending, waiter, holder);
      await writer.query("commit");
      await expect(pending).rejects.toMatchObject({ code: "55000" });
      expect(blocked).toBe(true);
      await db.query("rollback");
      expect(
        (await db.query("select tags from parties where id=$1", [id])).rows,
      ).toEqual([{ tags: ["kept"] }]);
      await expect(read(catalog)).resolves.toEqual(after);
    } finally {
      await writer.end();
      await db.query("rollback");
      await db.query("delete from parties where id=$1", [id]);
    }
  });

  it("restores the pre-migration catalog, then recreates the forward catalog on repeated runs", async () => {
    expect(after).not.toEqual(before);

    for (let i = 0; i < 2; i++) {
      apply(down);
      await expect(read(catalog)).resolves.toEqual(before);
      await expect(read(unchanged)).resolves.toEqual(access);
    }

    for (let i = 0; i < 2; i++) {
      apply(up);
      await expect(read(catalog)).resolves.toEqual(after);
      await expect(read(unchanged)).resolves.toEqual(access);
    }
  });

  it("seeds the same counts twice on the restored database", async () => {
    const seed = readFileSync("supabase/seed.sql", "utf-8");

    const counts = async () => {
      await db.query(seed);

      return (
        await db.query<
          Record<string, number>
        >(`select (select count(*)::int from parties) parties,(select count(*)::int from donors) donors,
        (select count(*)::int from households) households,(select count(*)::int from household_members) members,
        (select count(*)::int from org_profiles) organizations,(select count(*)::int from org_contacts) contacts,
        (select count(*)::int from donor_merge_candidates) candidates,(select count(*)::int from account_links) links,
        (select count(*)::int from profiles) profiles`)
      ).rows;
    };

    const first = await counts();
    await expect(counts()).resolves.toEqual(first);
    expect(first).toEqual([
      {
        parties: 35,
        donors: 18,
        households: 4,
        members: 4,
        organizations: 14,
        contacts: 3,
        candidates: 2,
        links: 4,
        profiles: 5,
      },
    ]);
  });

  it("leaves existing table and column rights alone on reapplication", async () => {
    await db.query("grant all on public.parties to anon, authenticated");
    const elevated = await read(unchanged);
    expect(elevated).not.toEqual(access);
    apply(up);
    await expect(read(unchanged)).resolves.toEqual(elevated);
    await expect(read(catalog)).resolves.toEqual(after);
  });
});
