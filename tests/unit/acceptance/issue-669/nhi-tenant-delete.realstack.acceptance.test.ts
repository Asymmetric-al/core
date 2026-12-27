import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import {
  changeStaffRole,
  endAssignment,
} from "../issue-3581/assignment-legal-entities-harness";
import { allowed, exchange, issued } from "./agent-exchange-harness";
import {
  TABLES,
  accountOf,
  grantTo,
  newTenant,
  one,
  organization,
} from "./nhi-harness";

const HELD_BY_OWNER = {
  ok: false,
  code: "23503",
  constraint: "service_accounts_owner_fk",
};

const HELD_BY_GRANTER = {
  ok: false,
  code: "23503",
  constraint: "sa_grants_granted_by_fk",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: ending memberships, people and organizations beside service accounts",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const deleteMembership = (id: string) =>
      attempt(db, "DELETE FROM authz.memberships WHERE id = $1", [id]);

    const deleteMembershipsOf = (tenant: string) =>
      attempt(db, "DELETE FROM authz.memberships WHERE tenant_id = $1", [
        tenant,
      ]);

    const deleteTenant = (tenant: string) =>
      attempt(db, "DELETE FROM public.tenants WHERE id = $1", [tenant]);

    const clearAudit = (tenant: string) =>
      db.query("DELETE FROM public.audit_logs WHERE tenant_id = $1", [tenant]);

    it("starts with both tables empty, so no key of theirs holds anything today", async () => {
      for (const table of TABLES) {
        await expect(
          one(db, `SELECT count(*)::int AS rows FROM ${table}`),
        ).resolves.toEqual({ rows: 0 });
      }
    });

    it("has no command yet that deletes a membership or an organization: the first one must end the person's agents before it does", async () => {
      const { rows } = await db.query(
        `SELECT p.oid::regprocedure::text AS command
           FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND p.prosrc ~* 'delete\\s+from\\s+(only\\s+)?(authz\\.memberships|public\\.tenants)\\M'`,
      );

      expect(readRows(rows)).toEqual([]);
    });

    it("lets the present commands end and change a membership that owns an agent or gave one a right", () =>
      inTx(db, async () => {
        const { admin, owner } = await organization(db);
        const account = await accountOf(db, owner);
        await grantTo(db, owner, account);

        const moved = await changeStaffRole(
          db,
          admin,
          owner.assignment,
          "mobilizer",
        );

        expect(moved).not.toBe(owner.assignment);
        await endAssignment(db, admin, moved);

        await expect(
          one(
            db,
            `SELECT count(*) FILTER (WHERE m.is_active)::int AS live,
                    (SELECT count(*)::int FROM authz.service_accounts AS s
                      WHERE s.id = $2 AND s.owner_membership_id = $3) AS accounts
               FROM authz.memberships AS m WHERE m.user_id = $1`,
            [owner.user, account, owner.assignment],
          ),
        ).resolves.toEqual({ live: 0, accounts: 1 });
      }));

    it("removes a person without an agent as ADR-0239 orders it: memberships first, then the soft delete of the login", () =>
      inTx(db, async () => {
        const { owner } = await organization(db);
        await expect(deleteMembership(owner.assignment)).resolves.toMatchObject(
          { ok: true },
        );
        await expect(
          attempt(
            db,
            "UPDATE auth.users SET email = NULL WHERE id = $1 RETURNING id",
            [owner.user],
          ),
        ).resolves.toMatchObject({ ok: true, rows: [{ id: owner.user }] });
      }));

    it("keeps the membership of an owner until the agent ends, and of a granter until the grant does", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        const grant = await grantTo(db, admin, account);

        await expect(deleteMembership(owner.assignment)).resolves.toMatchObject(
          HELD_BY_OWNER,
        );
        await expect(deleteMembership(admin.assignment)).resolves.toMatchObject(
          HELD_BY_GRANTER,
        );

        await db.query(
          "DELETE FROM authz.service_account_capability_grants WHERE id = $1",
          [grant],
        );
        await expect(deleteMembership(admin.assignment)).resolves.toMatchObject(
          {
            ok: true,
          },
        );

        await db.query("DELETE FROM authz.service_accounts WHERE id = $1", [
          account,
        ]);
        await expect(deleteMembership(owner.assignment)).resolves.toMatchObject(
          {
            ok: true,
          },
        );
      }));

    it("deletes an organization that has no agent, and keeps one that has until the agent ends", () =>
      inTx(db, async () => {
        const { tenant, owner, admin } = await organization(db);
        const bystander = await newTenant(db);
        const account = await accountOf(db, owner);
        await grantTo(db, admin, account);
        await clearAudit(tenant);

        await expect(deleteTenant(bystander)).resolves.toMatchObject({
          ok: true,
        });
        await expect(deleteMembershipsOf(tenant)).resolves.toMatchObject({
          ok: false,
          code: "23503",
        });
        await expect(deleteTenant(tenant)).resolves.toMatchObject({
          ok: false,
          code: "23503",
        });
        await expect(
          one(
            db,
            `SELECT (SELECT count(*)::int FROM public.tenants WHERE id = $1) AS tenants,
                    (SELECT count(*)::int FROM authz.memberships WHERE tenant_id = $1) AS memberships,
                    (SELECT count(*)::int FROM authz.service_accounts WHERE tenant_id = $1) AS accounts,
                    (SELECT count(*)::int FROM authz.service_account_capability_grants WHERE tenant_id = $1) AS grants`,
            [tenant],
          ),
        ).resolves.toEqual({
          tenants: 1,
          memberships: 2,
          accounts: 1,
          grants: 1,
        });

        await db.query(
          "DELETE FROM authz.service_accounts WHERE tenant_id = $1",
          [tenant],
        );
        await expect(deleteMembershipsOf(tenant)).resolves.toMatchObject({
          ok: true,
        });
        await expect(deleteTenant(tenant)).resolves.toMatchObject({ ok: true });
      }));

    it("holds the agent and its owner while the connection or its request remains", () =>
      inTx(db, async () => {
        const w = await allowed(db);
        await expect(exchange(db, w)).resolves.toMatchObject(issued);

        const removeAgent = () =>
          attempt(db, "DELETE FROM authz.service_accounts WHERE tenant_id=$1", [
            w.tenant,
          ]);

        const held = { ok: false, code: "23503" };
        await expect(deleteTenant(w.tenant)).resolves.toMatchObject(held);
        await expect(deleteMembershipsOf(w.tenant)).resolves.toMatchObject(
          held,
        );
        await expect(
          attempt(db, "DELETE FROM authz.agent_connections WHERE id=$1", [
            w.id,
          ]),
        ).resolves.toMatchObject(held);
        await db.query(
          "DELETE FROM authz.agent_tokens WHERE connection_id=$1",
          [w.id],
        );
        await db.query("DELETE FROM authz.agent_connections WHERE id=$1", [
          w.id,
        ]);
        await expect(removeAgent()).resolves.toMatchObject(held);
        await db.query(
          "DELETE FROM authz.agent_authorization_requests WHERE id=$1",
          [w.id],
        );
        await expect(removeAgent()).resolves.toMatchObject({ ok: true });
      }));

    it("restricts every key to a membership or an organization, and only an account takes its grants with it", async () => {
      const { rows } = await db.query(
        `SELECT conname::text AS key, confdeltype::text AS on_delete, confupdtype::text AS on_update, convalidated AS valid
           FROM pg_constraint
          WHERE contype = 'f' AND conrelid = ANY ($1::regclass[])
          ORDER BY conname COLLATE "C"`,
        [`{${TABLES.join(",")}}`],
      );

      const key = (name: string, onDelete: string) => ({
        key: name,
        on_delete: onDelete,
        on_update: "a",
        valid: true,
      });

      expect(readRows(rows)).toEqual([
        key("sa_grants_granted_by_fk", "r"),
        key("sa_grants_service_account_fk", "c"),
        key("sa_grants_tenant_fk", "r"),
        key("service_accounts_owner_fk", "r"),
        key("service_accounts_tenant_fk", "r"),
      ]);
    });
  },
);
