import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { HOSTED_DEFAULTS } from "../issue-2674/privileges-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, backendPid } from "../issue-2678/harness";
import {
  commitImportRpc,
  issueImportUploadRpc,
  readImportBatchRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "../issue-2686/wp13-0-harness";
import { applyUntilSettled, claimFor, ok } from "../issue-2686/wp13-3-harness";
import { blockedOrSettled, tx } from "../shared/postgres";
import {
  denied,
  donor,
  household,
  joinHousehold,
  kindOf,
  party,
  setKind,
  worker,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const migrations = readdirSync("supabase/migrations")
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();

const files = migrations.filter((f) =>
  /_al570_(?:party_kind(?:_index)?|households_and_organizations)\.sql$/.test(f),
);

const down = files.toReversed().map((f) => `rollback_${f}`);
const fill = "select * from private.fill_party_kinds($1,$2)";

const disable = `alter table public.donors disable trigger donors_record_party_kind;
  alter table private.import_bindings disable trigger import_bindings_record_party_kind;
  alter table public.missionaries disable trigger missionaries_record_party_kind`;

const enable = `alter table public.donors enable trigger donors_record_party_kind;
  alter table private.import_bindings enable trigger import_bindings_record_party_kind;
  alter table public.missionaries enable trigger missionaries_record_party_kind`;

describe.skipIf(!ADMIN_URL)(
  "AL-570 migration, undo, concurrent writers and fill on a private database",
  () => {
    const database = `acc570_${randomUUID().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: ADMIN_URL });
    let db: Client;
    let url: string;
    let tenant: string;

    function replay(names: string[], bootstrap = false) {
      const { connection, env } = psqlConnection(url);

      const input = names
        .map((name) => {
          const include = `\\i supabase/migrations/${name}\n`;

          return name.endsWith("_foundation_1_schema.sql")
            ? `begin;\n${include}commit;\n`
            : `${include}reset role; discard all;\n`;
        })
        .join("");

      const result = spawnSync(
        process.env.PSQL_BIN || "psql",
        [connection, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
        {
          env,
          encoding: "utf-8",
          input:
            (bootstrap
              ? "\\i scripts/sql/supabase-compat-bootstrap.sql\n"
              : "") + input,
          stdio: ["pipe", "ignore", "pipe"],
          timeout: 120_000,
          maxBuffer: 8_000_000,
        },
      );

      return { status: result.status, error: result.stderr?.slice(-600) };
    }

    function apply(names: string[], bootstrap = false) {
      const result = replay(names, bootstrap);
      expect(result.status, result.error).toBe(0);
    }

    async function catalog() {
      return (
        await db.query<{ entry: string }>(`with tables as (
      select oid,relname,relacl,relrowsecurity,relforcerowsecurity from pg_class where relnamespace='public'::regnamespace
        and relname in ('parties','missionaries','donors','donations','households','household_members','org_profiles','org_contacts')
    )
    select entry from (
      select concat(relname,relacl,relrowsecurity,relforcerowsecurity) entry from tables
      union all select concat(relname,attname,atttypid::regtype,attnotnull,attacl,attgenerated,pg_get_expr(adbin,adrelid))
        from tables t join pg_attribute a on attrelid=t.oid left join pg_attrdef d on adrelid=t.oid and adnum=attnum where attnum>0 and not attisdropped
      union all select concat(relname,conname,pg_get_constraintdef(c.oid),convalidated) from tables t join pg_constraint c on conrelid=t.oid
      union all select pg_get_indexdef(indexrelid) from tables join pg_index on indrelid=oid
      union all select pg_get_triggerdef(g.oid) from tables t join pg_trigger g on tgrelid=t.oid where not tgisinternal
      union all select p::text from pg_policies p join tables t on tablename=t.relname where schemaname='public'
      union all select concat(pg_get_functiondef(p.oid),proacl) from pg_proc p where proname like '%party_kind%' or proname in ('household_members_no_overlap','import_states_individual')
      union all select pg_get_triggerdef(oid) from pg_trigger where tgrelid='private.import_bindings'::regclass and not tgisinternal
      union all select concat(record_type,field_key,surface,visible,editable,exportable,sensitivity_category) from field_policies where record_type in(select relname from tables)
      union all select typname from pg_type where typtype='e'
    ) entries order by entry collate "C"`)
      ).rows;
    }

    let baseline: unknown;

    beforeAll(async () => {
      await admin.connect();
      await admin.query(`create database ${database} template template0`);
      const target = new URL(ADMIN_URL);
      target.pathname = `/${database}`;
      url = target.toString();
      db = new Client({ connectionString: url });
      await db.connect();
      apply(
        migrations.filter((f) => !files[0] || f < files[0]),
        true,
      );
      baseline = await catalog();
      apply(files);
      tenant = randomUUID();
      await db.query(
        "insert into tenants(id,name,slug) values($1,'Example','example570')",
        [tenant],
      );
      await db.query(
        "insert into legal_entities(tenant_id,name,country_code,currency,legal_name) values($1,'Example','US','usd','Example')",
        [tenant],
      );
    }, 150_000);

    afterAll(async () => {
      await db?.end();
      await admin.query(`drop database if exists ${database} with (force)`);
      await admin.end();
    });

    it("restores both catalogs, including donation keys, enum inventory, grants and policies, and fails a duplicate apply without changing anything", async () => {
      expect(files).toHaveLength(3);
      const before = await catalog();
      const id = await party(db, null, tenant);
      await db.query(donor, [tenant, id, "Church", null]);
      expect(replay(files).status).toBe(3);
      expect(replay(files.slice(-1)).status).toBe(3);
      await expect(catalog()).resolves.toEqual(before);
      apply(down);
      await expect(catalog()).resolves.toEqual(baseline);
      await db.query("delete from public.donors where party_id=$1", [id]);
      await db.query("delete from public.parties where id=$1", [id]);
      await db.query(readFileSync(HOSTED_DEFAULTS, "utf-8"));
      await db.query(`alter default privileges grant all on tables to public,tenant_guard;
        alter default privileges in schema private grant execute on functions to public,anon,authenticated,service_role,tenant_guard`);
      apply(files.slice(0, 2));
      apply(files.slice(1));
      await expect(catalog()).resolves.toEqual(before);
    });

    function refuses(word: string) {
      const result = replay(down);
      expect(result.status).toBe(3);
      expect(result.error).toContain(word);
    }

    it.each([
      "ein='123456789'",
      "is_matching_gift_company=true",
      "updated_at=created_at+interval '1 second'",
    ])(
      "keeps a profile that the fill cannot restore because of %s",
      async (change) => {
        const id = await party(db, null, tenant);
        await db.query(donor, [tenant, id, "Church", null]);
        await db.query(`update org_profiles set ${change} where id=$1`, [id]);
        refuses("profile");
        expect(
          (
            await db.query(
              `select 1 from org_profiles where id=$1 and ${change}`,
              [id],
            )
          ).rowCount,
        ).toBe(1);
        await db.query(
          "update org_profiles set ein=null,is_matching_gift_company=false,updated_at=created_at where id=$1",
          [id],
        );
      },
    );

    it("stops rollback when a creation receipt names an organization", async () => {
      const id = await party(db, null, tenant);
      await db.query(donor, [tenant, id, "Organization", null]);
      await db.query(
        `insert into public.crm_person_receipts(tenant_id,identity,values_digest,party_id)
          values ($1,'crm/' || gen_random_uuid(),repeat('a',64),$2)`,
        [tenant, id],
      );
      refuses("A creation receipt names an organization");
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: "org", party_kind_source: "donor_type" },
      ]);
      await db.query(
        "update public.crm_person_receipts set party_id=null,values_digest=null,erased_at=now() where party_id=$1",
        [id],
      );
    });

    it("keeps a staff decision even without a relationship", async () => {
      const id = await party(db, "person", tenant);
      refuses("Staff");
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "staff" },
      ]);
    });

    it("stops rollback for households, members and contacts without losing a row", async () => {
      const home = await household(db, tenant);
      const person = await party(db, "person", tenant);
      const org = await party(db, "org", tenant);

      refuses("household");
      await db.query(joinHousehold, [
        tenant,
        home,
        person,
        "2020-01-01",
        null,
        null,
      ]);
      refuses("member");
      await db.query("delete from household_members where household_id=$1", [
        home,
      ]);
      await db.query("delete from households where id=$1", [home]);
      await db.query("insert into org_profiles(tenant_id,id) values($1,$2)", [
        tenant,
        org,
      ]);
      await db.query(
        "insert into org_contacts(tenant_id,org_party_id,contact_party_id) values($1,$2,$3)",
        [tenant, org, person],
      );
      refuses("contact");
      expect(
        (
          await db.query("select 1 from org_contacts where org_party_id=$1", [
            org,
          ])
        ).rowCount,
      ).toBe(1);
    });

    async function race<T, U>(
      hold: () => Promise<T>,
      wait: (other: Client) => Promise<U>,
    ) {
      const other = new Client({ connectionString: url });
      await other.connect();

      try {
        const holder = await backendPid(db);
        const waiter = await backendPid(other);
        await db.query("begin");
        await hold();

        const settle = async () => {
          try {
            return { value: await wait(other) };
          } catch (error) {
            return { error };
          }
        };

        const attempt = settle();
        const blocked = await blockedOrSettled(db, attempt, waiter, holder);
        await db.query("commit");
        const answer = await attempt;
        expect(blocked, "the second writer must wait for the first").toBe(true);

        return answer;
      } finally {
        await db.query("rollback");
        await other.end();
      }
    }

    it.each([true, false])(
      "serializes worker versus organization, worker first %s",
      async (first) => {
        const id = await party(db, null, tenant);
        const ministry = (c: Client) => c.query(worker, [id, tenant]);
        const organization = (c: Client) => c.query(setKind, [id, "org"]);

        const outcome = await race(
          () => (first ? ministry(db) : organization(db)),
          first ? organization : ministry,
        );

        expect(outcome).toMatchObject({ error: { code: "23514" } });
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: first ? "person" : "org" },
        ]);
        expect(
          (await db.query("select 1 from missionaries where party_id=$1", [id]))
            .rowCount,
        ).toBe(first ? 1 : 0);
      },
    );

    it("the worker foreign key alone blocks a change of kind until the guard can see the new worker", async () => {
      const id = await party(db, null, tenant);
      await db.query(disable);

      try {
        const outcome = await race(
          () => db.query(worker, [id, tenant]),
          (other) => other.query(setKind, [id, "org"]),
        );

        expect(outcome).toMatchObject({ error: { code: "23514" } });
        await expect(kindOf(db, id)).resolves.toMatchObject([
          { party_kind: null },
        ]);
      } finally {
        await db.query(enable);
        await db.query(
          "update public.missionaries set party_id=party_id where party_id=$1",
          [id],
        );
      }
    });

    it("locks a member across households even for two overlapping closed intervals", async () => {
      const one = await household(db, tenant);
      const two = await household(db, tenant);
      const id = await party(db, "person", tenant);

      const insert = (c: Client, home: string) =>
        c.query(joinHousehold, [
          tenant,
          home,
          id,
          "2000-01-01",
          "2010-01-01",
          null,
        ]);

      await expect(
        race(
          () => insert(db, one),
          (other) => insert(other, two),
        ),
      ).resolves.toMatchObject({ error: { code: "23P01" } });
      expect(
        (
          await db.query(
            "select household_id from household_members where member_party_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ household_id: one }]);
    });

    it("refuses a repeatable-read writer whose snapshot misses an overlapping open membership", async () => {
      const one = await household(db, tenant);
      const two = await household(db, tenant);
      const member = await party(db, "person", tenant);
      const other = new Client({ connectionString: url });
      await other.connect();

      const visible =
        "select 1 from public.household_members where member_party_id=$1";

      try {
        await other.query("begin isolation level repeatable read");
        expect((await other.query(visible, [member])).rowCount).toBe(0);
        await db.query(joinHousehold, [
          tenant,
          one,
          member,
          "2024-01-01",
          null,
          null,
        ]);
        expect((await other.query(visible, [member])).rowCount).toBe(0);
        await denied(other, "25001", joinHousehold, [
          tenant,
          two,
          member,
          "2024-02-01",
          "2024-03-01",
          null,
        ]);
      } finally {
        await other.query("rollback");
        await other.end();
      }

      expect((await db.query(visible, [member])).rowCount).toBe(1);
    });

    it("bounds each fill, gives workers precedence and only counts a concurrent fill once", async () => {
      const id = await party(db, null, tenant);
      await db.query(disable);

      try {
        await db.query(worker, [id, tenant]);
        await db.query(donor, [tenant, id, "church", "Not printed"]);
      } finally {
        await db.query(enable);
      }

      const first = async () =>
        expect((await db.query(fill, [null, 100])).rows).toMatchObject([
          { filled: 1 },
        ]);

      const other = await race(first, (c) => c.query(fill, [null, 100]));
      expect(other).toMatchObject({ value: { rows: [{ filled: 0 }] } });
      await expect(kindOf(db, id)).resolves.toMatchObject([
        { party_kind: "person", party_kind_source: "ministry" },
      ]);
      expect(
        (await db.query("select 1 from org_profiles where id=$1", [id])).rows,
      ).toEqual([]);
    });

    async function attemptJob(
      args: string[] = [],
      release?: () => Promise<void>,
    ) {
      const child = spawn(
        process.execPath,
        ["scripts/db/fill-party-kinds.mjs", ...args],
        {
          env: { ...process.env, BACKFILL_DATABASE_URL: url },
          timeout: 30_000,
        },
      );

      let stdout = "";
      let stderr = "";
      let released: Promise<void> | undefined;
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
        stderr += chunk;

        if (stderr.includes("retry") && !released) {
          released = release?.();
        }
      });
      await once(child, "close");
      await released;

      return {
        status: child.exitCode,
        stderr: stderr.trim(),
        lines: stdout.trim().split("\n"),
      };
    }

    async function runJob() {
      const out = await attemptJob();
      expect(out.status, out.stderr).toBe(0);

      return out.lines;
    }

    async function legacyOrganizations() {
      await db.query(disable);
      const ids: string[] = [];

      try {
        for (const type of ["church", "Foundation", "Organization"]) {
          const id = await party(db, null, tenant);
          ids.push(id);
          await db.query(donor, [tenant, id, type, " Secret legal name "]);
        }
      } finally {
        await db.query(enable);
      }

      return ids.toSorted();
    }

    it("prints only counts and IDs, defaults to one record per transaction, and stops immediately on an empty rerun", async () => {
      const ids = await legacyOrganizations();
      const result = await runJob();
      expect(result).toEqual([
        ...ids.map((id) => `through=${id} read=1 filled=1 skipped=0 refused=0`),
        "read=3 filled=3 skipped=0 refused=0",
      ]);
      await expect(runJob()).resolves.toEqual([
        "read=0 filled=0 skipped=0 refused=0",
      ]);
      expect(
        (
          await db.query(
            "select org_type,legal_name from org_profiles where id=any($1) order by org_type",
            [ids],
          )
        ).rows,
      ).toEqual(
        ["church", "foundation", null].map((org_type) => ({
          org_type,
          legal_name: "Secret legal name",
        })),
      );
      await tx(db, async () => {
        await expect(db.query(fill, [null, 0])).rejects.toMatchObject({
          code: "22023",
        });
      });
    });

    const shortWait = ["--lock-timeout", "50"];

    it("retries the same batch after a lock timeout and finishes when the holder lets go", async () => {
      const [first, locked] = await legacyOrganizations();
      await db.query("begin");

      try {
        await db.query("select 1 from parties where id=$1 for update", [
          locked,
        ]);

        const out = await attemptJob(shortWait, async () => {
          await db.query("commit");
        });

        expect(out.stderr).toContain(`55P03 after=${first} retry=1`);
        expect(out.status).toBe(0);
        expect(out.lines.at(-1)).toBe("read=3 filled=3 skipped=0 refused=0");
      } finally {
        await db.query("rollback");
      }
    });

    it("reports only SQLSTATE and the last commit when retries run out, then finishes the rest on rerun", async () => {
      const [first, locked] = await legacyOrganizations();
      await tx(db, async () => {
        await db.query("select 1 from parties where id=$1 for update", [
          locked,
        ]);
        const out = await attemptJob([...shortWait, "--max-retries", "2"]);
        expect(out).toEqual({
          status: 1,
          lines: [`through=${first} read=1 filled=1 skipped=0 refused=0`],
          stderr: [
            `SQLSTATE=55P03 after=${first} retry=1`,
            `SQLSTATE=55P03 after=${first} retry=2`,
            `SQLSTATE=55P03 after=${first} stopped`,
          ].join("\n"),
        });
      });
      expect((await runJob()).at(-1)).toBe(
        "read=2 filled=2 skipped=0 refused=0",
      );
    });

    it("aborts the whole batch on a foreign key violation in the middle and reports its SQLSTATE", async () => {
      const ids = await legacyOrganizations();
      await db.query(
        "create table private.allowed_profiles(id uuid primary key)",
      );
      await db.query("insert into private.allowed_profiles values ($1),($2)", [
        ids[0],
        ids[2],
      ]);
      await db.query(
        "alter table org_profiles add constraint allowed_profile_fk foreign key(id) references private.allowed_profiles(id) not valid",
      );

      try {
        await expect(db.query(fill, [null, 3])).rejects.toMatchObject({
          code: "23503",
          constraint: "allowed_profile_fk",
        });
        await expect(attemptJob(["--batch-size", "3"])).resolves.toEqual({
          status: 1,
          stderr: "SQLSTATE=23503 after=start stopped",
          lines: [""],
        });
        expect(
          (
            await db.query(
              `select p.id from parties p left join org_profiles o using (tenant_id,id)
              where p.id=any($1) and p.party_kind is null and p.party_kind_source is null and o.id is null order by p.id`,
              [ids],
            )
          ).rows,
        ).toEqual(ids.map((id) => ({ id })));
      } finally {
        await db.query(`alter table org_profiles drop constraint allowed_profile_fk;
          drop table private.allowed_profiles`);
      }

      expect((await runJob()).at(-1)).toBe(
        "read=3 filled=3 skipped=0 refused=0",
      );
    });

    it("retries the same batch after a deadlock and a serialization failure", async () => {
      await legacyOrganizations();
      await db.query(`create sequence private.fill_attempt;
        create function private.fail_two_fill_attempts() returns trigger language plpgsql as $$
        begin
          case nextval('private.fill_attempt')
            when 1 then raise exception 'deadlock' using errcode='40P01';
            when 2 then raise exception 'serialization failure' using errcode='40001';
            else return new;
          end case;
        end;
        $$;
        create trigger fail_two_attempts before insert on org_profiles
          for each row execute function private.fail_two_fill_attempts()`);

      try {
        const out = await attemptJob([
          "--batch-size",
          "3",
          "--max-retries",
          "2",
        ]);

        expect(out.stderr.split("\n")).toEqual([
          "SQLSTATE=40P01 after=start retry=1",
          "SQLSTATE=40001 after=start retry=2",
        ]);
        expect(out.status).toBe(0);
        expect(out.lines.at(-1)).toBe("read=3 filled=3 skipped=0 refused=0");
      } finally {
        await db.query(`drop trigger fail_two_attempts on org_profiles;
          drop function private.fail_two_fill_attempts();
          drop sequence private.fill_attempt`);
      }
    });

    it("counts a record that an existing check refuses and continues to the next record", async () => {
      const ids = await legacyOrganizations();
      const refused = ids[1];
      await db.query("alter table parties disable trigger parties_alias_check");

      try {
        await db.query(
          "update parties set security_level='restricted' where id=$1",
          [refused],
        );
      } finally {
        await db.query(
          "alter table parties enable trigger parties_alias_check",
        );
      }

      const snapshot = () =>
        db.query<{ version: string }>(
          "select xmin::text version from parties where id=$1",
          [refused],
        );

      const before = await snapshot();
      expect(before.rowCount).toBe(1);
      await tx(db, async () => {
        expect((await db.query(fill, [null, 3])).rows).toEqual([
          { last_id: ids[2], rows_read: 3, filled: 2, skipped: 0, refused: 1 },
        ]);
        expect((await snapshot()).rows).toEqual(before.rows);
      });
      const out = await attemptJob();
      expect(out).toEqual({
        status: 1,
        stderr: "",
        lines: [
          `through=${ids[0]} read=1 filled=1 skipped=0 refused=0`,
          `through=${refused} read=1 filled=0 skipped=0 refused=1`,
          `through=${ids[2]} read=1 filled=1 skipped=0 refused=0`,
          "read=3 filled=2 skipped=0 refused=1",
        ],
      });
      expect((await snapshot()).rows).toEqual(before.rows);
      expect(
        (
          await db.query(
            "select party_kind, o.id is not null profile from parties p left join org_profiles o using(tenant_id,id,party_kind) where p.id=any($1) order by p.id",
            [ids],
          )
        ).rows,
      ).toEqual([
        { party_kind: "org", profile: true },
        { party_kind: null, profile: false },
        { party_kind: "org", profile: true },
      ]);
      await db.query(
        "update parties set security_level='standard' where id=$1",
        [refused],
      );
      expect((await runJob()).at(-1)).toBe(
        "read=1 filled=1 skipped=0 refused=0",
      );
    });

    it.each(["insert", "touched", "archived"])(
      "keeps the original WP13 donor default unknown on %s",
      async (step) => {
        const { A } = await seedImportWorld(db);

        const { batch_id } = ok(
          await issueImportUploadRpc(db, A.admin, {
            p_source: "legacy-crm",
            p_request_id: randomUUID(),
          }),
        );

        await tx(db, async () => {
          const id = randomUUID();
          const target = randomUUID();
          await db.query(
            "update private.import_batches set state='validating',phase='validate' where id=$1",
            [batch_id],
          );
          await db.query(
            `insert into private.import_rows(tenant_id,batch_id,row_no,kind,external_id,payload,row_hash)
              values ($1,$2,1,'donor','original',$3,repeat('a',64))`,
            [
              A.tenant,
              batch_id,
              {
                kind: "donor",
                source: "legacy-crm",
                external_id: "original",
                id: target,
                name: "Test",
              },
            ],
          );
          await db.query(
            `insert into public.parties(id,tenant_id,display_name,import_batch_id,created_at,updated_at)
              values ($1,$2,'Test',$3,now(),now())`,
            [id, A.tenant, batch_id],
          );

          if (step !== "insert") {
            await db.query(disable);
          }

          const stored = await db.query(
            `insert into public.donors(id,tenant_id,party_id,ministry_assignment_id,name,email,status,import_batch_id,created_at,updated_at)
              values ($1,$2,$3,null,'Test',null,'active',$4,now(),now()) returning type`,
            [target, A.tenant, id, batch_id],
          );

          expect(stored.rows).toEqual([{ type: "individual" }]);
          await db.query(
            `insert into public.external_identifiers(tenant_id,source,external_id,target_type,target_id,donor_id,import_batch_id)
              values ($1,'legacy-crm','original','donor',$2,$2,$3)`,
            [A.tenant, target, batch_id],
          );
          await db.query(
            `insert into private.import_bindings(tenant_id,source,external_id,kind,row_hash,batch_id,row_no,target_id,party_id)
              values ($1,'legacy-crm','original','donor',repeat('a',64),$2,1,$3,$4)`,
            [A.tenant, batch_id, target, id],
          );
          await db.query(enable);
          const unknown = [{ party_kind: null, party_kind_source: null }];
          await expect(kindOf(db, id)).resolves.toMatchObject(unknown);
          expect((await db.query(fill, [null, 1000])).rows).toMatchObject([
            { filled: 0, skipped: 1 },
          ]);

          if (step === "insert") {
            return;
          }

          if (step === "touched") {
            await db.query(
              "update public.donors set status=status where id=$1",
              [target],
            );
          } else {
            await db.query(
              "update private.import_bindings set archived_at=now() where target_id=$1",
              [target],
            );
            await db.query(
              "update public.parties set import_archived_at=now() where id=$1",
              [id],
            );
            await db.query(
              "update public.donors set status='archived' where id=$1",
              [target],
            );
          }

          const result = await db.query(fill, [null, 1000]);
          await expect(kindOf(db, id)).resolves.toMatchObject(unknown);
          expect(result.rows).toMatchObject([{ filled: 0, skipped: 0 }]);
        });
      },
    );

    it.each([false, true])(
      "reverses a whole import without touching a binding, including before the triggers existed %s",
      async (legacy) => {
        const { A } = await seedImportWorld(db);
        const source = "legacy-crm";

        const people = [
          {
            kind: "worker",
            source,
            external_id: "worker",
            legal_name: "Fixture",
            legal_entity_id: A.entity,
          },
          ...[
            "individual",
            "church",
            "foundation",
            "organization",
            undefined,
          ].map((type) => ({
            kind: "donor",
            source,
            external_id: type ?? "unknown",
            name: "Test",
            type,
          })),
        ];

        const { batch_id } = ok(
          await issueImportUploadRpc(db, A.admin, {
            p_source: source,
            p_request_id: randomUUID(),
          }),
        );

        ok(await startImportDryRunRpc(db, A.admin, { p_batch_id: batch_id }));

        const bytes = Buffer.from(
          people.map((row) => `${JSON.stringify(row)}\n`).join(""),
        );

        ok(
          await stageImportChunkRpc(
            db,
            parseImportChunk(await claimFor(db, "validate", batch_id), {
              bytes,
              eof: true,
            }),
          ),
        );

        const ready = ok(
          await readImportBatchRpc(db, A.admin, {
            p_batch_id: batch_id,
            p_after: 0,
          }),
        );

        expect(ready).toMatchObject({ state: "ready", errors: [] });
        ok(
          await commitImportRpc(db, A.admin, {
            p_batch_id: batch_id,
            p_digest: ready.digest,
            p_expected: ready.expected,
            p_reason: "Checked the file",
          }),
        );

        if (legacy) {
          await db.query(disable);
        }

        try {
          const { ticks } = await applyUntilSettled(db, batch_id);
          expect(ticks.map(ok).at(-1)?.state).toBe("committed");
        } finally {
          await db.query(enable);
        }

        const facts = async () =>
          (
            await db.query<Record<string, string | null>>(
              `select b.external_id,p.party_kind,p.party_kind_source,o.org_type from private.import_bindings b
      join parties p on p.id=b.party_id left join org_profiles o on o.id=p.id where b.batch_id=$1 order by b.external_id`,
              [batch_id],
            )
          ).rows;

        const expected = [
          ["church", "org", "import", "church"],
          ["foundation", "org", "import", "foundation"],
          ["individual", "person", "import", null],
          ["organization", "org", "import", null],
          ["unknown", null, null, null],
          ["worker", "person", "ministry", null],
        ];

        await expect(facts()).resolves.toEqual(
          expected.map(([external_id, kind, sourceKind, type]) => ({
            external_id,
            party_kind: legacy ? null : kind,
            party_kind_source: legacy ? null : sourceKind,
            org_type: legacy ? null : type,
          })),
        );
        const result = (await db.query(fill, [null, 1000])).rows;
        expect(result).toMatchObject([{ filled: 0, skipped: legacy ? 6 : 1 }]);
        await tx(db, async () => {
          const other = await party(db, null, A.tenant);

          const moved = await db.query(
            "update public.donors set party_id=$2 where import_batch_id=$1 and type='individual'",
            [batch_id, other],
          );

          expect(moved.rowCount).toBe(1);
          await db.query(fill, [null, 1000]);
          await expect(kindOf(db, other)).resolves.toMatchObject([
            { party_kind: null, party_kind_source: null },
          ]);
        });
        await tx(db, async () => {
          await db.query(
            "update private.import_batches set purge_at=now()-interval '1 day' where id=$1",
            [batch_id],
          );

          const removed = await db.query(
            "delete from private.import_rows where batch_id=$1 and external_id='individual'",
            [batch_id],
          );

          expect(removed.rowCount).toBe(1);
          await db.query(
            "update public.donors set status=status where import_batch_id=$1 and type='individual'",
            [batch_id],
          );
          expect((await db.query(fill, [null, 1000])).rows).toMatchObject([
            { filled: 0, skipped: legacy ? 5 : 1 },
          ]);
          expect(
            (await facts()).find((row) => row.external_id === "individual"),
          ).toMatchObject({
            party_kind: legacy ? null : "person",
            party_kind_source: legacy ? null : "import",
          });
        });
        await tx(db, async () => {
          const receipt = await db.query(
            `insert into public.crm_person_receipts(tenant_id,identity,values_digest,party_id)
              select tenant_id,'import/' || batch_id || '/row/6',repeat('a',64),party_id
              from private.import_bindings where batch_id=$1 and external_id='unknown'`,
            [batch_id],
          );

          expect(receipt.rowCount).toBe(1);
          expect((await db.query(fill, [null, 1000])).rows).toEqual(result);
        });

        const bindings = async () =>
          (
            await db.query<{ touched: boolean; archived: boolean }>(
              "select touched_at is not null touched,archived_at is not null archived from private.import_bindings where batch_id=$1",
              [batch_id],
            )
          ).rows;

        expect((await runJob()).at(-1)).toMatch(
          legacy
            ? /^read=\d+ filled=0 skipped=6 refused=0$/
            : /^read=\d+ filled=0 skipped=1 refused=0$/,
        );
        await tx(db, async () => {
          await db.query(
            `update public.org_profiles set legal_name='Edited'
            where id=(select party_id from private.import_bindings where batch_id=$1 and external_id='church')`,
            [batch_id],
          );
          expect(
            (await bindings()).filter((b) => b.touched),
            "editing an imported profile counts as use",
          ).toHaveLength(legacy ? 0 : 1);
        });
        await tx(db, async () => {
          const use = legacy
            ? "update public.donors set status=status where import_batch_id=$1 and type is not null"
            : `insert into public.org_contacts(tenant_id,org_party_id,contact_party_id)
              select o.tenant_id,o.party_id,p.party_id from private.import_bindings o
              join private.import_bindings p on p.batch_id=o.batch_id and p.tenant_id=o.tenant_id
              where o.batch_id=$1 and o.external_id='church' and p.external_id='individual'`;

          await db.query(use, [batch_id]);
          expect((await bindings()).filter((b) => b.touched)).toHaveLength(
            legacy ? 4 : 2,
          );
          expect((await db.query(fill, [null, 1000])).rows).toMatchObject([
            legacy ? { filled: 4, skipped: 2 } : { filled: 0, skipped: 1 },
          ]);
        });

        await expect(bindings()).resolves.toEqual(
          people.map(() => ({ touched: false, archived: false })),
        );
        ok(
          await reverseImportRpc(db, A.admin, {
            p_batch_id: batch_id,
            p_action: "reverse",
            p_reason: "Wrong file",
          }),
        );
        let state = "reversing";

        for (
          let i = 0;
          i < people.length + 1 && state === "reversing";
          i += 1
        ) {
          const claim = await claimFor(db, "reverse", batch_id);
          state = ok(
            await reverseImportChunkRpc(db, {
              p_batch_id: batch_id,
              p_attempt: claim.attempt,
            }),
          ).state;
        }

        expect(state).toBe("reversed");
        expect((await db.query(fill, [null, 1000])).rows).toMatchObject([
          { filled: legacy ? 5 : 0, skipped: 0, refused: 0 },
        ]);
        await expect(facts()).resolves.toEqual(
          expected.map(
            ([external_id, party_kind, party_kind_source, org_type]) => ({
              external_id,
              party_kind,
              party_kind_source,
              org_type,
            }),
          ),
        );
        await tx(db, async () => {
          const person = (
            await db.query<{ party_id: string }>(
              "select party_id from private.import_bindings where batch_id=$1 and external_id='individual'",
              [batch_id],
            )
          ).rows[0]?.party_id;

          const home = await household(db, A.tenant);
          const org = await party(db, "org", A.tenant);
          await db.query(
            "insert into org_profiles(tenant_id,id) values($1,$2)",
            [A.tenant, org],
          );
          await denied(db, "55000", joinHousehold, [
            A.tenant,
            home,
            person,
            "2026-01-01",
            null,
            null,
          ]);
          await denied(
            db,
            "55000",
            "update households set head_party_id=$2 where id=$1",
            [home, person],
          );
          await denied(
            db,
            "55000",
            "insert into org_contacts(tenant_id,org_party_id,contact_party_id) values ($1,$2,$3)",
            [A.tenant, org, person],
          );
        });
        await expect(bindings()).resolves.toEqual(
          people.map(() => ({ touched: false, archived: true })),
        );
      },
    );
  },
);
