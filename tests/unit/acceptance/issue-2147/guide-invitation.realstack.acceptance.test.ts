import assert from "node:assert/strict";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  disable,
  guideOrg,
  member,
  offered,
  publish,
  readMissionary,
  readStaff,
  save,
  stored,
  text,
} from "./starting-guide-harness";

const READ =
  "select public.starting_guide_invitation_hidden(p_tenant_id => $1) as r";

const SET =
  "select public.set_starting_guide_invitation_hidden(p_tenant_id => $1, p_hidden => $2) as r";

const TABLE = "private.hidden_guide_invitations";

async function hidden(db: Client, who: Staff, tenant = who.tenant) {
  const answer = await asCaller(db, who, READ, [tenant]);

  return answer.ok ? answer.rows[0]?.r : answer.code;
}

async function hide(
  db: Client,
  who: Staff,
  value: boolean | null,
  tenant = who.tenant,
) {
  const answer = await asCaller(db, who, SET, [tenant, value]);

  return answer.ok ? answer.rows[0]?.r : answer.code;
}

async function rows(db: Client, tenant: string) {
  await role(db, null);

  const { rows: found } = await db.query<{ user_id: string }>(
    `select user_id from ${TABLE} where tenant_id = $1 order by user_id`,
    [tenant],
  );

  return found.map((row) => row.user_id);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2147: a missionary hides the Home invitation to the starting guide and brings it back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const committed = {
      tenants: Array.of<string>(),
      users: Array.of<string>(),
    };

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await db.query(`delete from ${TABLE} where tenant_id = any($1)`, [
          committed.tenants,
        ]);
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    it("is shown until the person hides it, and shown again once they restore it; a repeat changes nothing (AC28-C41-02)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);

        await expect(hidden(db, missionary)).resolves.toBe(false);

        for (const value of [true, true, false, false, true]) {
          await expect(hide(db, missionary, value)).resolves.toBe(value);
          await expect(hidden(db, missionary)).resolves.toBe(value);
          await expect(rows(db, tenant)).resolves.toEqual(
            value ? [missionary.user] : [],
          );
        }

        await expect(hide(db, missionary, null)).resolves.toBe("22023");
        await expect(hidden(db, missionary)).resolves.toBe(true);
      });
    });

    it("stays hidden through edits, a new version, Disable and a new offer (AC28-C41-02, AC28-C45-05)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await hide(db, org.missionary, true);

        await save(db, org.curator, text("Second"), 2);
        await publish(db, org.curator, 3);
        await expect(hidden(db, org.missionary)).resolves.toBe(true);

        await disable(db, org.curator, 2);
        await expect(hidden(db, org.missionary)).resolves.toBe(true);

        await publish(db, org.curator, 5);
        await expect(hidden(db, org.missionary)).resolves.toBe(true);
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          { data: { outcome: "offered", guide: text("Second") } },
        );
      });
    });

    it("belongs to one person in one organization", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const other = await guideOrg(db);
        const colleague = await member(db, org.tenant, "missionary");
        await role(db, null);

        const { rows: added } = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, is_active)
           values ($1, $2, 'missionary', true) returning id`,
          [org.missionary.user, other.tenant],
        );

        const elsewhere = {
          user: org.missionary.user,
          tenant: other.tenant,
          assignment: added[0]?.id ?? "",
        };

        await hide(db, org.missionary, true);
        await expect(hidden(db, colleague)).resolves.toBe(false);
        await expect(hidden(db, elsewhere)).resolves.toBe(false);

        await hide(db, elsewhere, true);
        await hide(db, org.missionary, false);
        await expect(hidden(db, elsewhere)).resolves.toBe(true);
        await expect(rows(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("leaves no trace for staff: no audit entry, no other row, and the same answer to the curator (AC28-C41-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        const before = await stored(db, org.tenant);
        const standing = await readStaff(db, org.curator);
        await role(db, null);

        const written = async () =>
          new Map(
            (
              await db.query<{ name: string; writes: string }>(
                `select schemaname || '.' || relname as name,
                        n_tup_ins + n_tup_upd + n_tup_del as writes
                   from pg_catalog.pg_stat_xact_user_tables
                  where schemaname <> 'auth'`,
              )
            ).rows.map(({ name, writes }) => [name, Number(writes)]),
          );

        const earlier = await written();
        await expect(hide(db, org.missionary, true)).resolves.toBe(true);
        await role(db, null);

        expect(
          [...(await written())].flatMap(([name, writes]) => {
            const more = writes - (earlier.get(name) ?? 0);

            return more === 0 ? [] : [[name, more]];
          }),
        ).toEqual([[TABLE, 1]]);
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
        await expect(readStaff(db, org.curator)).resolves.toEqual(standing);
      });
    });

    it("answers a live missionary of the organization alone, and nobody reads the table", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const other = await guideOrg(db);
        const donor = await member(db, org.tenant, "donor");
        const left = await member(db, org.tenant, "missionary");
        await hide(db, org.missionary, true);
        await role(db, null);
        await db.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [left.assignment],
        );

        for (const who of [org.curator, donor, left]) {
          await expect(hidden(db, who)).resolves.toBe("42501");
          await expect(hide(db, who, true)).resolves.toBe("42501");
        }

        await expect(hidden(db, other.missionary, org.tenant)).resolves.toBe(
          "42501",
        );
        await expect(
          hide(db, other.missionary, false, org.tenant),
        ).resolves.toBe("42501");

        for (const denied of ["anon", "service_role"]) {
          await role(db, denied);
          expect((await attempt(db, READ, [org.tenant])).code).toBe("42501");
          expect((await attempt(db, SET, [org.tenant, true])).code).toBe(
            "42501",
          );
          expect((await attempt(db, `select * from ${TABLE}`)).code).toBe(
            "42501",
          );
        }

        for (const who of [org.missionary, org.curator]) {
          expect((await asCaller(db, who, `select * from ${TABLE}`)).code).toBe(
            "42501",
          );
        }

        await expect(rows(db, org.tenant)).resolves.toEqual([
          org.missionary.user,
        ]);
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [org.tenant],
        );
        await expect(hide(db, org.missionary, false)).resolves.toBe("42501");
      });
    });

    it("goes with the person's sign-in", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await hide(db, missionary, true);
        await role(db, null);
        await db.query("delete from authz.memberships where user_id = $1", [
          missionary.user,
        ]);
        await db.query("delete from auth.users where id = $1", [
          missionary.user,
        ]);
        await expect(rows(db, tenant)).resolves.toEqual([]);
      });
    });

    it("keeps one row when the same person hides it twice at the same time", async () => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);
      const org = await guideOrg(db);
      committed.tenants.push(org.tenant);
      committed.users.push(
        org.curator.user,
        org.colleague.user,
        org.missionary.user,
      );

      try {
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const pid = await pidOf(s2);
        await expect(hide(s1, org.missionary, true)).resolves.toBe(true);
        const waiting = hide(s2, org.missionary, true);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toBe(true);
        await s2.query("COMMIT");
        await expect(rows(db, org.tenant)).resolves.toEqual([
          org.missionary.user,
        ]);
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    });
  },
);
