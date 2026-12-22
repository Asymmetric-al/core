import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../scripts/lib/psql.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { readPgFailure } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const DEMO = "00000000-0000-0000-0000-000000000001";
const HARBOR = "00000000-0000-0000-0000-000000000002";

const staff = randomUUID();
const colleague = randomUUID();
const staffCorrection = randomUUID();
const colleagueCorrection = randomUUID();

async function tx<T>(db: Client, fn: () => Promise<T>) {
  await db.query("begin");

  try {
    return await fn();
  } finally {
    await db.query("rollback");
  }
}

async function hardDelete(db: Client, user: string) {
  await db.query("savepoint hard_delete");

  try {
    await db.query("delete from auth.users where id = $1", [user]);
    await db.query("release savepoint hard_delete");

    return { code: null, constraint: null };
  } catch (error) {
    await db.query("rollback to savepoint hard_delete");
    const failure = readPgFailure(error);

    return {
      code: failure.code ?? null,
      constraint: failure.constraint ?? null,
    };
  }
}

async function plant(db: Client) {
  await db.query(
    "insert into auth.users (id, email) values ($1, $2), ($3, $4)",
    [
      staff,
      `fr32-staff-${staff}@example.test`,
      colleague,
      `fr32-colleague-${colleague}@example.test`,
    ],
  );
  await db.query(
    "delete from authz.memberships where user_id = any($1::uuid[])",
    [[staff, colleague]],
  );
  await db.query(
    "insert into authz.memberships (user_id, tenant_id, role, staff_role) values ($1, $3, 'staff', 'finance'), ($1, $4, 'staff', 'development'), ($2, $3, 'staff', 'finance')",
    [staff, colleague, DEMO, HARBOR],
  );

  const donation = await db.query<{ id: string }>(
    "select id from public.donations where tenant_id = $1 order by id limit 1",
    [DEMO],
  );

  expect(
    donation.rows,
    "the seeded demo organization holds a gift",
  ).toHaveLength(1);

  await db.query(
    "insert into public.contribution_corrections (id, tenant_id, donation_id, correction_type, reason, source_surface, actor_profile_id) values ($1, $3, $4, 'metadata_update', 'FR-32 staff correction', 'contribution_hub', $5), ($2, $3, $4, 'resend_receipt', 'FR-32 colleague correction', 'donor_crm_record', $6)",
    [
      staffCorrection,
      colleagueCorrection,
      DEMO,
      donation.rows[0]?.id,
      staff,
      colleague,
    ],
  );
}

async function memberships(db: Client, user: string) {
  return (
    await db.query<{
      tenant_id: string;
      role: string;
      staff_role: string | null;
      is_active: boolean;
    }>(
      "select tenant_id, role::text, staff_role::text, is_active from authz.memberships where user_id = $1 order by tenant_id",
      [user],
    )
  ).rows;
}

async function stamps(db: Client) {
  return (
    await db.query<{
      id: string;
      actor_profile_id: string | null;
      reason: string;
    }>(
      'select id, actor_profile_id, reason from public.contribution_corrections where id = any($1::uuid[]) order by reason collate "C"',
      [[staffCorrection, colleagueCorrection]],
    )
  ).rows;
}

async function logins(db: Client) {
  return (
    await db.query<{ id: string; has_profile: boolean }>(
      'select u.id, p.id is not null as has_profile from auth.users u left join public.profiles p on p.id = u.id where u.id = any($1::uuid[]) order by u.email collate "C"',
      [[staff, colleague]],
    )
  ).rows;
}

const BOTH_MEMBERSHIPS = [
  {
    tenant_id: DEMO,
    role: "staff",
    staff_role: "finance",
    is_active: true,
  },
  {
    tenant_id: HARBOR,
    role: "staff",
    staff_role: "development",
    is_active: true,
  },
].sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1));

const COLLEAGUE_MEMBERSHIP = [
  { tenant_id: DEMO, role: "staff", staff_role: "finance", is_active: true },
];

const STAMPS = [
  {
    id: colleagueCorrection,
    actor_profile_id: colleague,
    reason: "FR-32 colleague correction",
  },
  {
    id: staffCorrection,
    actor_profile_id: staff,
    reason: "FR-32 staff correction",
  },
];

const LOGINS = [
  { id: colleague, has_profile: true },
  { id: staff, has_profile: true },
];

describe.skipIf(!ADMIN_URL)(
  "FR-32: a login that is a member of an organization is never hard-deleted, so removing it never deletes history (plan 5.5 and 3.3; AL-2671)",
  () => {
    let db: Client;

    beforeAll(async () => {
      if (!isLoopbackDatabaseUrl(ADMIN_URL)) {
        throw new Error(
          "FR-32 deletes logins only on a database on this machine",
        );
      }

      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    it("refuses the hard delete of a staff login that holds memberships in two organizations with 23503 on memberships_user_id_fkey, and keeps both memberships and the actor stamp on the correction it wrote (red before the fix: the delete succeeds, the memberships are gone and the stamp is NULL)", () =>
      tx(db, async () => {
        await plant(db);
        expect({
          memberships: await memberships(db, staff),
          stamps: await stamps(db),
        }).toEqual({ memberships: BOTH_MEMBERSHIPS, stamps: STAMPS });

        const refused = await hardDelete(db, staff);

        expect({
          refused,
          memberships: await memberships(db, staff),
          colleague: await memberships(db, colleague),
          stamps: await stamps(db),
          logins: await logins(db),
        }).toEqual({
          refused: { code: "23503", constraint: "memberships_user_id_fkey" },
          memberships: BOTH_MEMBERSHIPS,
          colleague: COLLEAGUE_MEMBERSHIP,
          stamps: STAMPS,
          logins: LOGINS,
        });
      }));

    it("still refuses it after one organization removed its own membership of the login, while the other organization holds it, and keeps that membership and every actor stamp (red before the fix: the remaining membership is gone and the stamp is NULL)", () =>
      tx(db, async () => {
        await plant(db);
        await db.query(
          "delete from authz.memberships where user_id = $1 and tenant_id = $2",
          [staff, DEMO],
        );

        const refused = await hardDelete(db, staff);

        expect({
          refused,
          memberships: await memberships(db, staff),
          stamps: await stamps(db),
          logins: await logins(db),
        }).toEqual({
          refused: { code: "23503", constraint: "memberships_user_id_fkey" },
          memberships: BOTH_MEMBERSHIPS.filter(
            (membership) => membership.tenant_id === HARBOR,
          ),
          stamps: STAMPS,
          logins: LOGINS,
        });
      }));

    it("leaves account closure's order open: the login's memberships can be removed and the login soft-deleted, its row and the correction's actor stamp kept (deleted_at is added inside this rolled-back case where the plain image's auth.users lacks it)", () =>
      tx(db, async () => {
        await plant(db);
        await db.query(
          "alter table auth.users add column if not exists deleted_at timestamptz",
        );
        await db.query("delete from authz.memberships where user_id = $1", [
          staff,
        ]);
        await db.query(
          "update auth.users set deleted_at = now() where id = $1",
          [staff],
        );

        expect({
          memberships: await memberships(db, staff),
          colleague: await memberships(db, colleague),
          stamps: await stamps(db),
          logins: await logins(db),
          softDeleted: (
            await db.query(
              "select deleted_at is not null as soft_deleted from auth.users where id = $1",
              [staff],
            )
          ).rows,
        }).toEqual({
          memberships: [],
          colleague: COLLEAGUE_MEMBERSHIP,
          stamps: STAMPS,
          logins: LOGINS,
          softDeleted: [{ soft_deleted: true }],
        });
      }));
  },
);
