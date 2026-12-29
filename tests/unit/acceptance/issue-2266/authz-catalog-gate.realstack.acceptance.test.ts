import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../../../fixtures/pg-results";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { tx } from "../shared/postgres";
import { createProviderSession } from "../shared/provider-session";

const adminUrl = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL;

test.runIf(IN_MIGRATE_JOB && !adminUrl)("migrate supplies its database", () =>
  expect(adminUrl).toBeTruthy(),
);

describe.skipIf(!adminUrl)("AL-2266 tenant tables outside public", () => {
  const db = new Client({ connectionString: adminUrl });
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  describe.each([
    ["20270357366615", "authz.memberships"],
    ["20270357366616", "private.donor_email_provenance"],
  ] as const)("%s owner precondition", (version, table) => {
    const check = () => {
      const directory = "supabase/migrations";

      const file = readdirSync(directory).find((name) =>
        name.startsWith(`${version}_`),
      );

      const block =
        file &&
        /-- precondition:begin([\s\S]+?)-- precondition:end/.exec(
          readFileSync(`${directory}/${file}`, "utf-8"),
        )?.[1];

      if (!block) {
        throw new Error(`Cannot run the owner check for ${table}`);
      }

      return db.query(block);
    };

    it.each([
      [table, `alter table ${table} owner to al2266_limited`],
      [
        "authz.al2266_reader",
        `create function authz.al2266_reader() returns bigint language sql security definer set search_path = '' as 'select count(*) from ${table}'; alter function authz.al2266_reader() owner to al2266_limited`,
      ],
      [
        "private.al2266_view",
        `create view private.al2266_view as select tenant_id from ${table}; alter view private.al2266_view owner to al2266_limited`,
      ],
    ])("rejects the non-bypassing owner of %s", async (name, sql) => {
      await tx(db, async () => {
        await db.query("create role al2266_limited nosuperuser nobypassrls");
        await db.query(sql);
        await expect(check()).rejects.toThrow(name);
      });
    });

    it("allows a security invoker view and the guard in its own schema", async () => {
      await tx(db, async () => {
        await db.query(`create role al2266_limited nosuperuser nobypassrls;
          create view private.al2266_view with (security_invoker=true) as select tenant_id from ${table};
          alter view private.al2266_view owner to al2266_limited;
          create function tenant_guard.al2266_reader() returns bigint language sql security definer set search_path = '' as 'select count(*) from ${table}';
          alter function tenant_guard.al2266_reader() owner to tenant_guard`);
        await expect(check()).resolves.toMatchObject({ command: "DO" });
      });
    });
  });

  it("forces both tables and retains the membership policies and grants", async () => {
    const result =
      await db.query(`select relrowsecurity and relforcerowsecurity as secured
      from pg_class where oid in ('authz.memberships'::regclass, 'private.donor_email_provenance'::regclass)`);

    expect(result.rows).toEqual([{ secured: true }, { secured: true }]);
    expect(
      (
        await db.query(
          `select polname from pg_policy where polrelid='authz.memberships'::regclass order by polname collate "C"`,
        )
      ).rows,
    ).toEqual([
      { polname: "authz memberships select own" },
      { polname: "authz memberships service role" },
      { polname: "tenant_guard_isolation" },
      { polname: "tenant_guard_own_assignments" },
    ]);
    expect(
      (
        await db.query(`select grantee::regrole::text as role, array_agg(privilege_type order by privilege_type) as rights
      from pg_class c, aclexplode(c.relacl) where c.oid='authz.memberships'::regclass and grantee<>relowner
      group by grantee order by 1`)
      ).rows,
    ).toEqual([
      { role: "authenticated", rights: ["SELECT"] },
      {
        role: "service_role",
        rights: [
          "DELETE",
          "INSERT",
          "MAINTAIN",
          "REFERENCES",
          "SELECT",
          "TRIGGER",
          "TRUNCATE",
          "UPDATE",
        ],
      },
      { role: "tenant_guard", rights: ["SELECT"] },
    ]);
  });

  it.each(["postgres", "al2266_owner"])(
    "preserves sign-up, membership and provenance with owner %s",
    async (owner) => {
      for (const force of [true, false]) {
        await tx(db, async () => {
          if (owner !== "postgres") {
            await db.query(`create role al2266_owner nologin nosuperuser bypassrls;
          grant usage on schema auth, authz, private, tenant_guard to al2266_owner;
          grant select on all tables in schema public, auth, private, authz to al2266_owner;
          grant insert, update on public.donors, authz.assignment_legal_entity_grants to al2266_owner;
          grant execute on all functions in schema auth, authz, private, public to al2266_owner;
          alter table authz.memberships owner to al2266_owner;
          alter table private.donor_email_provenance owner to al2266_owner;
          alter view tenant_guard.mail_gateway_anchors owner to al2266_owner`);

            for (const signature of [
              "authz.request_assignment()",
              "authz.caller_tenant_ids()",
              "authz.has_membership(uuid, authz.membership_role[])",
              "authz.has_staff_membership(uuid, authz.staff_role[])",
              "public.current_user_memberships(uuid)",
              "private.staff_session_is_current(uuid, uuid)",
              "private.grant_linked_donor_membership(uuid, uuid, uuid)",
              "private.give_staff_their_only_legal_entity()",
              "private.track_donor_email_provenance()",
              "private.insert_giver_donor(uuid, uuid, text, text, jsonb)",
              "private.account_claim_donor(uuid, text, uuid)",
              "private.account_claim_donor_by_id(uuid, uuid, uuid)",
              "private.recurring_proof_target(uuid, uuid, uuid)",
            ]) {
              await db.query(
                `alter function ${signature} owner to al2266_owner`,
              );
            }
          }

          if (!force) {
            await db.query(`alter table authz.memberships no force row level security;
          alter table private.donor_email_provenance no force row level security`);
          }

          const a = randomUUID();
          const b = randomUUID();
          const user = randomUUID();
          const other = randomUUID();

          await db.query(
            `insert into public.tenants(id,name,slug) values ($1,'A',$1::uuid::text),($2,'B',$2::uuid::text)`,
            [a, b],
          );
          await db.query(
            `insert into auth.users(id,email) values ($1,$2),($3,$4)`,
            [user, `${user}@example.test`, other, `${other}@example.test`],
          );
          expect(
            (
              await db.query(
                "select user_id from public.profiles where user_id=$1",
                [user],
              )
            ).rows,
          ).toEqual([{ user_id: user }]);
          await db.query(`set local role ${owner}`);
          await db.query(
            `insert into authz.memberships(user_id, tenant_id, role, staff_role, is_active)
        values ($1,$2,'staff','development',true), ($3,$4,'staff','development',true)`,
            [user, a, other, b],
          );

          const visible = async () =>
            readRows(
              (
                await db.query(
                  "select tenant_id from authz.memberships where tenant_id in ($1,$2)",
                  [a, b],
                )
              ).rows,
            );

          await expect(visible()).resolves.toHaveLength(2);
          await db.query("set local role service_role");
          await expect(visible()).resolves.toHaveLength(2);
          expect(
            (
              await db.query(
                "select distinct tenant_id from tenant_guard.mail_gateway_anchors where kind = 'membership' and tenant_id in ($1, $2)",
                [a, b],
              )
            ).rows,
          ).toEqual(
            expect.arrayContaining([{ tenant_id: a }, { tenant_id: b }]),
          );
          await db.query("reset role");
          const session = await createProviderSession(db, user, a);
          await db.query(
            `select set_config('request.jwt.claims',$1,true),set_config('request.jwt.claim.sub',$2,true),set_config('request.headers',$3,true)`,
            [
              JSON.stringify({
                role: "authenticated",
                sub: user,
                session_id: session,
              }),
              user,
              JSON.stringify({ "x-asym-tenant": a }),
            ],
          );
          await db.query("set local role authenticated");
          await expect(visible()).resolves.toEqual([{ tenant_id: a }]);

          for (const tenant of [a, b]) {
            expect(
              (
                await db.query(
                  `select authz.has_staff_membership($1,null) staff, authz.has_membership($1,null) member,
          exists(select from public.current_user_memberships($1) where role='staff' and tenant_id=$1) own`,
                  [tenant],
                )
              ).rows,
            ).toEqual([
              { staff: tenant === a, member: tenant === a, own: tenant === a },
            ]);
          }

          await db.query("reset role");
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            a,
          ]);
          await db.query(
            `select private.insert_giver_donor($1,public.donor_party_for_insert($1,null,'Giver',$2),'Giver',$2,null)`,
            [a, `${user}@example.test`],
          );

          const source = async () =>
            readRows(
              (
                await db.query(
                  "select email_source, email_revision::int from private.donor_email_provenance where tenant_id=$1",
                  [a],
                )
              ).rows,
            );

          await expect(source()).resolves.toEqual([
            { email_source: "giver", email_revision: 1 },
          ]);
          expect(
            (
              await db.query(
                "select email_source, email_revision::int from private.account_claim_donor($1,$2,$3)",
                [a, `${user}@example.test`, user],
              )
            ).rows,
          ).toEqual([{ email_source: "giver", email_revision: 1 }]);
          await db.query(
            "update public.donors set email=$2 where tenant_id=$1",
            [a, `${other}@example.test`],
          );
          await expect(source()).resolves.toEqual([
            { email_source: "unproven", email_revision: 2 },
          ]);
        });
      }
    },
  );
});
