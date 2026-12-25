import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import {
  accountOf,
  grantTo,
  memberOf,
  one,
  organization,
  tryAccount,
  tryGrant,
} from "./nhi-harness";
import type { AccountValues, GrantValues } from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2310: what the database refuses for a service account and its grants",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const both = async () => ({
      north: await organization(db),
      south: await organization(db),
    });

    it.each<{ name: string; values: AccountValues; refusal: object }>([
      {
        name: "no owner",
        values: { owner_membership_id: null },
        refusal: { ok: false, code: "23502" },
      },
      {
        name: "an owner that does not exist",
        values: { owner_membership_id: randomUUID() },
        refusal: {
          ok: false,
          code: "23503",
          constraint: "service_accounts_owner_fk",
        },
      },
      {
        name: "a sender constraint",
        values: { sender_constraint: "dpop" },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_sender_constraint_check",
        },
      },
      {
        name: "a negative credential epoch",
        values: { credential_epoch: -1 },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_credential_epoch_check",
        },
      },
      ...[
        {
          name: "a stop without a time",
          values: { is_active: false, stop_cause: "person" },
        },
        {
          name: "a stop without a cause",
          values: { is_active: false, stopped_at: "2027-01-01T00:00:00Z" },
        },
        {
          name: "a time and a cause while it is live",
          values: { stopped_at: "2027-01-01T00:00:00Z", stop_cause: "person" },
        },
      ].map((stop) => ({
        ...stop,
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_stopped_check",
        },
      })),
      {
        name: "a cause that is not one of the three",
        values: {
          is_active: false,
          stopped_at: "2027-01-01T00:00:00Z",
          stop_cause: "tired",
        },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_stop_cause_check",
        },
      },
      {
        name: "an empty name",
        values: { display_name: "" },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_display_name_check",
        },
      },
      {
        name: "a name of 121 characters",
        values: { display_name: "a".repeat(121) },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "service_accounts_display_name_check",
        },
      },
    ])(
      "an account with $name",
      async ({ values, refusal }) =>
        await inTx(db, async () => {
          const { owner } = await organization(db);
          await expect(tryAccount(db, owner, values)).resolves.toMatchObject(
            refusal,
          );
          await expect(
            tryAccount(db, owner, {
              display_name: "a".repeat(120),
              sender_constraint: null,
            }),
          ).resolves.toMatchObject({ ok: true });
        }),
    );

    it("an account with an owner of another organization, in either direction", () =>
      inTx(db, async () => {
        const { north, south } = await both();

        const refused = {
          ok: false,
          code: "23503",
          constraint: "service_accounts_owner_fk",
        };

        await expect(
          tryAccount(db, north.owner, {
            owner_membership_id: south.owner.assignment,
          }),
        ).resolves.toMatchObject(refused);
        await expect(
          tryAccount(db, north.owner, { tenant_id: south.tenant }),
        ).resolves.toMatchObject(refused);
      }));

    it.each(["donor", "missionary"] as const)(
      "nothing about an owner who is a %s: the tables do not limit the owner's class",
      async (memberRole) =>
        await inTx(db, async () => {
          const { tenant } = await organization(db);
          const member = await memberOf(db, tenant, memberRole);
          await expect(tryAccount(db, member)).resolves.toMatchObject({
            ok: true,
          });
        }),
    );

    it.each<{ name: string; values: GrantValues; refusal: object }>([
      {
        name: "nobody who gave it",
        values: { granted_by_assignment_id: null },
        refusal: { ok: false, code: "23502" },
      },
      ...[
        "security_clearance",
        "Security.clearance",
        "security.",
        ".clearance",
        "security..clearance",
        "security.clearance.*",
        "security.clearance\n",
        "1security.clearance",
        "",
      ].map((capability) => ({
        name: `the key ${JSON.stringify(capability)}`,
        values: { capability },
        refusal: {
          ok: false,
          code: "23514",
          constraint: "sa_grants_capability_check",
        },
      })),
    ])(
      "a grant with $name",
      async ({ values, refusal }) =>
        await inTx(db, async () => {
          const { owner, admin } = await organization(db);
          const account = await accountOf(db, owner);
          await expect(
            tryGrant(db, admin, account, values),
          ).resolves.toMatchObject(refusal);
          await expect(
            tryGrant(db, admin, account, { capability: "security.clearance" }),
          ).resolves.toMatchObject({ ok: true });
        }),
    );

    it("a grant given by, or made to, another organization", () =>
      inTx(db, async () => {
        const { north, south } = await both();
        const account = await accountOf(db, north.owner);

        await expect(
          tryGrant(db, north.admin, account, {
            granted_by_assignment_id: south.admin.assignment,
          }),
        ).resolves.toMatchObject({
          ok: false,
          code: "23503",
          constraint: "sa_grants_granted_by_fk",
        });
        await expect(tryGrant(db, south.admin, account)).resolves.toMatchObject(
          {
            ok: false,
            code: "23503",
            constraint: "sa_grants_service_account_fk",
          },
        );
      }));

    it.each(["infinity", "-infinity"])(
      "a grant that ends at %s, not one without an end or with a date",
      async (end) =>
        await inTx(db, async () => {
          const { owner, admin } = await organization(db);
          const account = await accountOf(db, owner);
          await expect(
            tryGrant(db, admin, account, { expires_at: end }),
          ).resolves.toMatchObject({
            ok: false,
            code: "23514",
            constraint: "sa_grants_expires_at_check",
          });
          await expect(
            tryGrant(db, admin, account, { expires_at: null }),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            tryGrant(db, admin, account, {
              capability: "admin.reports.view",
              expires_at: "2027-01-01T00:00:00Z",
            }),
          ).resolves.toMatchObject({ ok: true });
        }),
    );

    it("the same right twice for one account, not for two", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        const second = await accountOf(db, owner);
        await grantTo(db, admin, account);

        await expect(tryGrant(db, admin, account)).resolves.toMatchObject({
          ok: false,
          code: "23505",
          constraint: "sa_grants_account_capability_uq",
        });
        await expect(tryGrant(db, admin, second)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it("moving an account, a grant or a membership to another organization", () =>
      inTx(db, async () => {
        const { north, south } = await both();
        const account = await accountOf(db, north.owner);
        const grant = await grantTo(db, north.admin, account);
        const lonely = await accountOf(db, north.owner);

        const move = (table: string, id: string) =>
          attempt(db, `UPDATE ${table} SET tenant_id = $2 WHERE id = $1`, [
            id,
            south.tenant,
          ]);

        await expect(
          move("authz.service_accounts", lonely),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "service_accounts_owner_fk",
        });
        await expect(
          move("authz.service_accounts", account),
        ).resolves.toMatchObject({ code: "23503" });
        await expect(
          move("authz.service_account_capability_grants", grant),
        ).resolves.toMatchObject({ code: "23503" });
        await expect(
          move("authz.memberships", north.owner.assignment),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "service_accounts_owner_fk",
        });
        await expect(
          move("authz.memberships", north.admin.assignment),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "sa_grants_granted_by_fk",
        });
        await expect(
          attempt(
            db,
            "UPDATE authz.service_accounts SET owner_membership_id = $2 WHERE id = $1",
            [lonely, south.owner.assignment],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "service_accounts_owner_fk",
        });
        await expect(
          attempt(
            db,
            "UPDATE authz.service_accounts SET owner_membership_id = $2 WHERE id = $1",
            [lonely, north.admin.assignment],
          ),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("ends an account's grants with it, and no other account's", () =>
      inTx(db, async () => {
        const { owner, admin } = await organization(db);
        const account = await accountOf(db, owner);
        const kept = await accountOf(db, owner);
        await grantTo(db, admin, account);
        await grantTo(db, admin, kept);
        await db.query("DELETE FROM authz.service_accounts WHERE id = $1", [
          account,
        ]);

        await expect(
          one(
            db,
            `SELECT array_agg(service_account_id::text) AS accounts
               FROM authz.service_account_capability_grants WHERE tenant_id = $1`,
            [owner.tenant],
          ),
        ).resolves.toEqual({ accounts: [kept] });
      }));

    it("moves updated_at when an account changes", () =>
      inTx(db, async () => {
        const { owner } = await organization(db);
        const account = await accountOf(db, owner);

        await expect(
          one(
            db,
            `UPDATE authz.service_accounts
                SET credential_epoch = 1, updated_at = '2020-01-01T00:00:00Z'
              WHERE id = $1 RETURNING updated_at > now() AS moved`,
            [account],
          ),
        ).resolves.toEqual({ moved: true });
      }));

    it("moves updated_at by a microsecond when it lies in the future", () =>
      inTx(db, async () => {
        const { owner } = await organization(db);

        const account = await accountOf(db, owner, {
          updated_at: "2100-01-01T00:00:00Z",
        });

        await expect(
          one(
            db,
            `UPDATE authz.service_accounts SET credential_epoch = 1 WHERE id = $1
             RETURNING updated_at = '2100-01-01T00:00:00.000001Z' AS moved`,
            [account],
          ),
        ).resolves.toEqual({ moved: true });
      }));
  },
);
