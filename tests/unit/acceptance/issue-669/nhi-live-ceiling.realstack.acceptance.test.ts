import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  resolveServiceAccountCeiling,
  resolveServiceAccountContext,
} from "../../../../packages/api/src/principal/service-account";
import type {
  ServiceAccountContextRef,
  ServiceAccountDeps,
} from "../../../../packages/api/src/principal/service-account";
import { CAPABILITY_REGISTRY } from "../../../../packages/auth/capabilities";
import type { Capability } from "../../../../packages/auth/context";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  enterAs,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  acceptAs,
  changeStaffRole,
  endAssignment,
} from "../issue-3581/assignment-legal-entities-harness";
import { accountOf, grantTo, memberOf, one, organization } from "./nhi-harness";

const isCapability = (name: unknown): name is Capability =>
  typeof name === "string" && Object.hasOwn(CAPABILITY_REGISTRY, name);

const capabilities = z.array(z.custom<Capability>(isCapability));

const accountRow = z.object({
  id: z.string(),
  tenant_id: z.string(),
  tenant_status: z.string(),
  owner_membership_id: z.string(),
  is_active: z.boolean(),
  credential_epoch: z.number(),
});

const assignmentRow = z.object({
  id: z.string(),
  user_id: z.string(),
  tenant_id: z.string(),
  is_active: z.boolean(),
  revoked_at: z.string().nullable(),
});

const grantRows = z.array(
  z.object({
    service_account_id: z.string(),
    tenant_id: z.string(),
    capability: z.string(),
    expires_at: z.string().nullable(),
  }),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: the ceiling over the database's own answer for the owner",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const rowOf = async (table: string, id: string) =>
      (
        await one(
          db,
          `SELECT (SELECT to_jsonb(t) FROM ${table} AS t WHERE t.id = $1) AS row`,
          [id],
        )
      ).row;

    const depsIn = (tenant: string): ServiceAccountDeps => ({
      reader: {
        readServiceAccount: async (id) =>
          accountRow.nullable().parse(
            (
              await one(
                db,
                `SELECT (SELECT to_jsonb(s) || jsonb_build_object('tenant_status', t.status)
                           FROM authz.service_accounts AS s
                           JOIN public.tenants AS t ON t.id = s.tenant_id
                          WHERE s.id = $1) AS row`,
                [id],
              )
            ).row,
          ),
        readAssignment: async (id) =>
          assignmentRow.nullable().parse(await rowOf("authz.memberships", id)),
        readOwnGrants: async (id, tenantId) =>
          grantRows.parse(
            (
              await one(
                db,
                `SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]') AS grants
                   FROM authz.service_account_capability_grants AS g
                  WHERE g.service_account_id = $1 AND g.tenant_id = $2`,
                [id, tenantId],
              )
            ).grants,
          ),
      },
      ownerCapabilities: {
        readAssignmentCapabilities: async (id) => {
          await enterAs(db, "tenant_guard", tenant);

          const { held } = await one(
            db,
            "SELECT authz.assignment_capabilities($1) AS held",
            [id],
          );

          await role(db, null);

          return capabilities.parse(held);
        },
      },
      clock: { now: () => new Date() },
    });

    const refOf = (
      owner: { tenant: string; assignment: string },
      account: string,
    ): ServiceAccountContextRef => ({
      kind: "service",
      serviceAccountId: account,
      tenantId: owner.tenant,
      ownerAssignmentId: owner.assignment,
      credentialEpoch: 0,
    });

    const ceiling = async (ref: ServiceAccountContextRef) =>
      [
        ...(await resolveServiceAccountCeiling(ref, depsIn(ref.tenantId))),
      ].sort();

    const context = (ref: ServiceAccountContextRef) =>
      resolveServiceAccountContext(
        ref.serviceAccountId,
        ref,
        depsIn(ref.tenantId),
      );

    it("shrinks when the owner stops being an administrator, and not to less than the owner still holds", () =>
      inTx(db, async () => {
        const { tenant, admin } = await organization(db);
        const owner = await staff(db, { tenant }, "admin");
        const account = await accountOf(db, owner);

        for (const capability of ["admin.crm.manage", "sites.manage"]) {
          await grantTo(db, admin, account, { capability });
        }

        const ref = refOf(owner, account);
        await expect(context(ref)).resolves.toMatchObject({ ok: true });
        await expect(ceiling(ref)).resolves.toEqual([
          "admin.crm.manage",
          "sites.manage",
        ]);

        await expect(
          changeStaffRole(db, admin, owner.assignment, "finance"),
        ).resolves.toBe(owner.assignment);
        await expect(ceiling(ref)).resolves.toEqual(["admin.crm.manage"]);
      }));

    it("is empty once the owner's membership is revoked", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        await grantTo(db, admin, account);
        const ref = refOf(owner, account);
        await expect(ceiling(ref)).resolves.toEqual(["admin.crm.manage"]);

        await endAssignment(db, admin, owner.assignment);
        await expect(context(ref)).resolves.toEqual({
          ok: false,
          reason: "owner_revoked",
        });
        await expect(ceiling(ref)).resolves.toEqual([]);
      }));

    it.each(["suspended", "closed"])(
      "is empty while the organization is %s, although the owner's own rights still read as before",
      async (status) =>
        await inTx(db, async () => {
          const { tenant, owner, admin } = await organization(db);
          const account = await accountOf(db, owner);
          await grantTo(db, admin, account);
          const ref = refOf(owner, account);
          await expect(ceiling(ref)).resolves.toEqual(["admin.crm.manage"]);

          await db.query(
            "UPDATE public.tenants SET status = $2 WHERE id = $1",
            [tenant, status],
          );
          await expect(context(ref)).resolves.toEqual({
            ok: false,
            reason: "tenant_inactive",
          });
          await expect(ceiling(ref)).resolves.toEqual([]);

          await role(db, null);
          await expect(
            one(
              db,
              "SELECT 'admin.crm.manage' = ANY (authz.assignment_capabilities($1)) AS held",
              [owner.assignment],
            ),
          ).resolves.toEqual({ held: true });
        }),
    );

    it("comes back with the owner's old team, because that is the same membership again", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        await grantTo(db, admin, account);
        const ref = refOf(owner, account);

        const moved = await changeStaffRole(
          db,
          admin,
          owner.assignment,
          "mobilizer",
        );

        await expect(ceiling(ref)).resolves.toEqual([]);
        await expect(
          changeStaffRole(db, admin, moved, "finance"),
        ).resolves.toBe(owner.assignment);
        await expect(ceiling(ref)).resolves.toEqual(["admin.crm.manage"]);

        await role(db, null);
        await db.query(
          "UPDATE authz.service_accounts SET credential_epoch = credential_epoch + 1 WHERE id = $1",
          [account],
        );
        await expect(context(ref)).resolves.toEqual({
          ok: false,
          reason: "epoch_mismatch",
        });
      }));

    it("comes back when a person who left accepts a new invitation to the old team", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        await grantTo(db, admin, account);
        const ref = refOf(owner, account);
        await endAssignment(db, admin, owner.assignment);
        await expect(ceiling(ref)).resolves.toEqual([]);

        const { email } = await one(
          db,
          "SELECT email FROM auth.users WHERE id = $1",
          [owner.user],
        );

        await expect(
          acceptAs(db, admin, { user: owner.user, email: readText(email) }),
        ).resolves.toBe(owner.assignment);
        await expect(ceiling(ref)).resolves.toEqual(["admin.crm.manage"]);
      }));

    it("is empty once the owner moves to another team, because that is another membership", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        await grantTo(db, admin, account);
        const ref = refOf(owner, account);

        await expect(
          changeStaffRole(db, admin, owner.assignment, "mobilizer"),
        ).resolves.not.toBe(owner.assignment);
        await expect(context(ref)).resolves.toEqual({
          ok: false,
          reason: "owner_revoked",
        });
        await expect(ceiling(ref)).resolves.toEqual([]);
      }));

    it("never holds a right the account was not given, whatever the owner may do", () =>
      inTx(db, async () => {
        const { admin } = await organization(db);
        const account = await accountOf(db, admin);
        const ref = refOf(admin, account);
        await expect(ceiling(ref)).resolves.toEqual([]);

        await grantTo(db, admin, account, { capability: "admin.reports.view" });
        await expect(ceiling(ref)).resolves.toEqual(["admin.reports.view"]);
      }));

    it("leaves out a right the owner's class does not have, and one that ran out", () =>
      inTx(db, async () => {
        const { tenant, admin } = await organization(db);
        const missionary = await memberOf(db, tenant, "missionary");
        const account = await accountOf(db, missionary);
        await grantTo(db, admin, account);
        await grantTo(db, admin, account, { capability: "partners.add" });
        const ref = refOf(missionary, account);
        await expect(ceiling(ref)).resolves.toEqual(["partners.add"]);

        await db.query(
          `UPDATE authz.service_account_capability_grants
              SET expires_at = now() - interval '1 minute' WHERE capability = 'partners.add'`,
        );
        await expect(ceiling(ref)).resolves.toEqual([]);
      }));

    it("answers not_found for an account that ended", () =>
      inTx(db, async () => {
        const { owner } = await organization(db);
        const account = await accountOf(db, owner);
        await db.query("DELETE FROM authz.service_accounts WHERE id = $1", [
          account,
        ]);
        await expect(context(refOf(owner, account))).resolves.toEqual({
          ok: false,
          reason: "not_found",
        });
      }));
  },
);
