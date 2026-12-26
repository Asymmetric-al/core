import type pg from "pg";
import { z } from "zod";

import type {
  ServiceAccountContextRef,
  ServiceAccountDeps,
} from "../../../../packages/api/src/principal/service-account";
import { CAPABILITY_REGISTRY } from "../../../../packages/auth/capabilities";
import type { Capability } from "../../../../packages/auth/context";
import { enterAs, role } from "../issue-2681/wp8a-rest1-harness";
import { one } from "./nhi-harness";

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

const rowOf = async (db: pg.Client, table: string, id: string) =>
  (
    await one(
      db,
      `SELECT (SELECT to_jsonb(t) FROM ${table} AS t WHERE t.id = $1) AS row`,
      [id],
    )
  ).row;

export const depsIn = (db: pg.Client, tenant: string): ServiceAccountDeps => ({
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
      assignmentRow.nullable().parse(await rowOf(db, "authz.memberships", id)),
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

export const refOf = (
  owner: { tenant: string; assignment: string },
  account: string,
): ServiceAccountContextRef => ({
  kind: "service",
  serviceAccountId: account,
  tenantId: owner.tenant,
  ownerAssignmentId: owner.assignment,
  credentialEpoch: 0,
});
