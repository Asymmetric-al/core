import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import type { Client as Database } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  currentGrantVersion,
  WORKER_NAME,
  adding,
  missionary,
  peopleOrg,
  supportAssignment,
} from "../issue-1133/people-harness";
import { reviewerFor } from "../issue-1184/expense-program-harness";
import { committed } from "../issue-1144/support-sources-harness";
import {
  caller as signedUp,
  revoke,
  suspend,
} from "../issue-2681/eve-human-commands-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  savePerson,
  supportRoles,
  withPeopleSessions,
  withdrawAccess,
} from "./support-roles-harness";
import {
  ALL_OFF,
  ALL_ON,
  changedBetween,
  choosing,
  factsOf,
  saveUpdates,
} from "./support-updates-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const ANY_TIME: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

const NO_MAIL = {
  gift: { inApp: true, email: false },
  giftReversal: { inApp: true, email: false },
};

const REVERSALS_ONLY = {
  gift: { inApp: false, email: false },
  giftReversal: { inApp: true, email: true },
};

const savingArguments = (
  tenant: string,
  supportAssignmentId: string,
  membershipId: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: tenant,
  p_support_id: supportAssignmentId,
  p_membership_id: membershipId,
  p_expected_version: 0,
  p_gift_in_app: false,
  p_gift_email: false,
  p_gift_reversal_in_app: false,
  p_gift_reversal_email: false,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1139 which updates a login gets", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  const updatesOf = async (who: FieldAccountCaller, id: string) =>
    await fieldAccountsFor(db, who).service.readSupportUpdates({
      supportAssignmentId: id,
    });

  const save = async (who: FieldAccountCaller, body: JsonObject) =>
    await fieldAccountsFor(db, who).service.saveSupportUpdates(body);

  async function auditsOf(tenant: string) {
    await role(db, null);

    return readRows(
      (
        await db.query(
          `SELECT user_id, action, resource_type, resource_id, details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'field_support_updates_changed'
            ORDER BY (details->>'version')::int`,
          [tenant],
        )
      ).rows,
    );
  }

  async function versionsOf(tenant: string, session: Database = db) {
    await role(session, null);

    return (
      await session.query<{ version: number }>(
        `SELECT version::int AS version FROM private.field_support_update_choices
          WHERE tenant_id = $1 ORDER BY version`,
        [tenant],
      )
    ).rows.map(({ version }) => version);
  }

  it("shows every login with access and nobody else, all updates chosen until somebody says otherwise, and none offered yet", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      const read = await updatesOf(org.finance, org.x);
      expect(JSON.stringify(read)).not.toContain(WORKER_NAME);
      expect(read).toEqual({
        outcome: "found",
        answer: {
          offered: ALL_OFF,
          choices: [
            {
              membershipId: org.reader.assignment,
              version: 0,
              updates: ALL_ON,
              changedAt: null,
            },
          ],
          observedAt: ANY_TIME,
        },
      });
      await expect(updatesOf(org.finance, org.y)).resolves.toMatchObject({
        answer: { choices: [{ membershipId: org.teammate.assignment }] },
      });
    });
  });

  it("keeps each choice as a new version, shows the last one, and leaves every other login's choice alone", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await savePerson(
        db,
        org.finance,
        adding(org.x, org.spouse.worker, { associate: false }),
      );

      await expect(
        save(
          org.finance,
          choosing(org.x, org.reader.assignment, { updates: NO_MAIL }),
        ),
      ).resolves.toEqual({
        outcome: "applied",
        version: 1,
        superseded: false,
      });
      await expect(
        save(
          org.finance,
          choosing(org.x, org.reader.assignment, {
            updates: REVERSALS_ONLY,
            expectedVersion: 1,
          }),
        ),
      ).resolves.toEqual({
        outcome: "applied",
        version: 2,
        superseded: false,
      });

      const read = await updatesOf(org.finance, org.x);
      const choices = read.outcome === "found" ? read.answer.choices : [];
      expect(choices).toHaveLength(2);
      expect(choices).toContainEqual({
        membershipId: org.reader.assignment,
        version: 2,
        updates: REVERSALS_ONLY,
        changedAt: ANY_TIME,
      });
      expect(choices).toContainEqual({
        membershipId: org.spouse.assignment,
        version: 0,
        updates: ALL_ON,
        changedAt: null,
      });
      await expect(versionsOf(org.tenant)).resolves.toEqual([1, 2]);
    });
  });

  it("saves nothing over a newer choice", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await saveUpdates(
        db,
        org.finance,
        choosing(org.x, org.reader.assignment),
      );
      const before = await factsOf(db, org.tenant);

      for (const expectedVersion of [0, 2]) {
        await expect(
          save(
            org.finance,
            choosing(org.x, org.reader.assignment, {
              updates: ALL_ON,
              expectedVersion,
            }),
          ),
        ).resolves.toEqual({ outcome: "stale" });
      }

      expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual([]);
    });
  });

  it("answers the same command again with what it did, also after a newer choice and after access was withdrawn", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      const command = choosing(org.x, org.reader.assignment);
      await saveUpdates(db, org.finance, command);

      await expect(save(org.finance, command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 1,
        superseded: false,
      });
      await saveUpdates(
        db,
        org.finance,
        choosing(org.x, org.reader.assignment, {
          updates: ALL_ON,
          expectedVersion: 1,
        }),
      );
      await withdrawAccess(db, org.finance, org.x, org.reader);
      await expect(save(org.finance, command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 1,
        superseded: true,
      });
      await expect(versionsOf(org.tenant)).resolves.toEqual([1, 2]);
      await expect(auditsOf(org.tenant)).resolves.toHaveLength(2);
    });
  });

  it("refuses a used command ID for anything else, and tells nobody else that it was used", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await savePerson(
        db,
        org.finance,
        adding(org.x, org.spouse.worker, { associate: false }),
      );
      const command = choosing(org.x, org.reader.assignment);
      await saveUpdates(db, org.finance, command);
      const before = await factsOf(db, org.tenant);

      for (const changes of [
        { updates: NO_MAIL },
        { expectedVersion: 1 },
        { membershipId: org.spouse.assignment },
        {
          supportAssignmentId: org.y,
          membershipId: org.teammate.assignment,
        },
      ]) {
        await expect(
          save(org.finance, { ...command, ...changes }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
      }

      const colleague = await reviewerFor(db, org);
      await expect(save(colleague, command)).resolves.toEqual(NOT_FOUND);

      const branch = { ...org, entity: await addEntity(db, org.tenant) };
      await grantAllEntities(db, org.finance);
      const z = await supportAssignment(db, branch, "Branch work");
      await savePerson(
        db,
        org.finance,
        adding(z, org.reader.worker, { associate: false }),
      );
      await expect(
        save(org.finance, { ...command, supportAssignmentId: z }),
      ).resolves.toEqual(NOT_FOUND);
      expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual([
        "access",
      ]);
    });
  });

  it("lets finance staff choose, the administrator look, and nobody else do either", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      const administrator = await staff(db, org, "admin");
      await db.query(
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        [administrator.assignment],
      );

      const others = [
        administrator,
        await staff(db, org, "development"),
        await staff(db, org, "member_care"),
        org.reader,
        await signedUp(db, org.tenant, "donor"),
      ];

      const before = await factsOf(db, org.tenant);

      for (const other of others) {
        await expect(
          save(other, choosing(org.x, org.reader.assignment)),
        ).resolves.toEqual(NOT_FOUND);
      }

      await expect(updatesOf(administrator, org.x)).resolves.toMatchObject({
        outcome: "found",
      });

      for (const other of others.slice(1)) {
        await expect(updatesOf(other, org.x)).resolves.toEqual(NOT_FOUND);
      }

      expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual([]);
      await suspend(db, org.tenant);
      await expect(updatesOf(org.finance, org.x)).resolves.toEqual(NOT_FOUND);
    });
  });

  it("answers every foreign, unknown or malformed identity alike, with no effect", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      const other = await peopleOrg(db);
      const stranger = await missionary(db, other);
      await savePerson(db, other.finance, adding(other.x, stranger.worker));
      const branch = { ...org, entity: await addEntity(db, org.tenant) };
      const admin = await staff(db, org, "admin");
      await grantAllEntities(db, admin);

      const z = await supportAssignment(
        db,
        { ...branch, finance: admin },
        "Branch work",
      );

      await savePerson(
        db,
        admin,
        adding(z, org.reader.worker, { associate: false }),
      );

      const before = [
        await factsOf(db, org.tenant),
        await factsOf(db, other.tenant),
      ];

      for (const [supportAssignmentId, membershipId] of [
        [other.x, stranger.assignment],
        [org.x, stranger.assignment],
        [other.x, org.reader.assignment],
        [z, org.reader.assignment],
        [org.y, org.reader.assignment],
        [org.x, org.spouse.assignment],
        [org.x, org.former.assignment],
        [org.x, org.finance.assignment],
        [org.x, randomUUID()],
        [randomUUID(), org.reader.assignment],
        ["not-an-id", org.reader.assignment],
        [org.x, "not-an-id"],
      ] as const) {
        await expect(
          save(org.finance, choosing(supportAssignmentId, membershipId)),
        ).resolves.toEqual(NOT_FOUND);
      }

      for (const id of [other.x, z, randomUUID(), "not-an-id"]) {
        await expect(updatesOf(org.finance, id)).resolves.toEqual(NOT_FOUND);
      }

      const abroad = fieldAccountsFor(db, org.finance, {
        tenantId: other.tenant,
      }).service;

      await expect(
        abroad.saveSupportUpdates(choosing(other.x, stranger.assignment)),
      ).resolves.toEqual(NOT_FOUND);
      expect([
        await factsOf(db, org.tenant),
        await factsOf(db, other.tenant),
      ]).toEqual(before);
    });
  });

  it("holds the same limits in the database", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);

      for (const changes of [
        { p_expected_version: -1 },
        { p_expected_version: null },
        { p_gift_in_app: null },
        { p_gift_email: null },
        { p_gift_reversal_in_app: null },
        { p_gift_reversal_email: null },
        { p_command_id: null },
        { p_correlation_id: null },
      ]) {
        await expect(
          callFieldAccounts(
            db,
            org.finance,
            "save_field_support_updates",
            savingArguments(org.tenant, org.x, org.reader.assignment, changes),
          ),
        ).resolves.toMatchObject({ error: { code: "22023" } });
      }

      await expect(versionsOf(org.tenant)).resolves.toEqual([]);
    });
  });

  it("writes one audit row for each choice, with identities and never a name", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);

      const command = choosing(org.x, org.reader.assignment, {
        updates: NO_MAIL,
      });

      await saveUpdates(db, org.finance, command);
      await save(org.finance, command);

      const audits = await auditsOf(org.tenant);
      expect(audits).toEqual([
        {
          user_id: org.finance.user,
          action: "field_support_updates_changed",
          resource_type: "field_support_assignment",
          resource_id: org.x,
          details: {
            assignment_id: org.finance.assignment,
            legal_entity_id: org.entity,
            membership_id: org.reader.assignment,
            command_id: command.commandId,
            correlation_id: ANY_ID,
            version: 1,
            gift_in_app: true,
            gift_email: false,
            gift_reversal_in_app: true,
            gift_reversal_email: false,
            effective_at: ANY_TIME,
          },
        },
      ]);
      expect(JSON.stringify(audits)).not.toContain(WORKER_NAME);
    });
  });

  it("keeps nothing of a choice whose audit row can't be written", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await role(db, null);
      await db.query(
        `CREATE FUNCTION pg_temp.no_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'audit is full' USING ERRCODE = '53100'; END $$`,
      );
      await db.query(
        `CREATE TRIGGER no_audit BEFORE INSERT ON public.audit_logs
           FOR EACH ROW EXECUTE FUNCTION pg_temp.no_audit()`,
      );

      await expect(
        save(org.finance, choosing(org.x, org.reader.assignment)),
      ).resolves.toMatchObject({ outcome: "unconfirmed" });
      await expect(versionsOf(org.tenant)).resolves.toEqual([]);
    });
  });

  it("never changes or removes a choice, for the owner of the table either", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await saveUpdates(
        db,
        org.finance,
        choosing(org.x, org.reader.assignment),
      );
      await role(db, null);

      for (const sql of [
        "UPDATE private.field_support_update_choices SET gift_email = true",
        "DELETE FROM private.field_support_update_choices",
        "TRUNCATE private.field_support_update_choices",
      ]) {
        await expect(attempt(db, sql)).resolves.toMatchObject({ ok: false });
      }
    });
  });

  it("lets no request role near the table or, but for signed-in people, the commands", async () => {
    await inTx(db, async () => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT r.name, r.name = 'authenticated' AS signed_in,
                has_table_privilege(r.name, 'private.field_support_update_choices', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS any_table,
                bool_or(has_function_privilege(r.name, f.oid, 'EXECUTE')) FILTER (WHERE f.schema <> 'private') AS commands,
                bool_or(has_function_privilege(r.name, f.oid, 'EXECUTE')) FILTER (WHERE f.schema = 'private') AS helpers
           FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(name)
          CROSS JOIN (SELECT p.oid, n.nspname AS schema FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
                       WHERE p.proname IN ('read_field_support_updates', 'save_field_support_updates',
                                           'field_support_notice_offered_since', 'field_support_notice_objection')) AS f
          GROUP BY r.name ORDER BY r.name`,
      );

      expect(rows).toEqual(
        ["anon", "authenticated", "service_role"].map((name) => ({
          name,
          signed_in: name === "authenticated",
          any_table: false,
          commands: name === "authenticated",
          helpers: false,
        })),
      );
    });
  });

  it.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "refuses to save in %s, where it could miss what another session did",
    async (level) => {
      await db.query(`BEGIN ISOLATION LEVEL ${level}`);

      try {
        const org = await oneEntityTenant(db);
        await expect(
          callFieldAccounts(
            db,
            org.finance,
            "save_field_support_updates",
            savingArguments(org.tenant, randomUUID(), randomUUID()),
          ),
        ).resolves.toMatchObject({ error: { code: "25001" } });
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  describe("two sessions at once", () => {
    it("keeps one of two choices made from the same version, and tells the other person to look again", async () => {
      await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
        const first = await callFieldAccounts(
          s1,
          org.finance,
          "save_field_support_updates",
          savingArguments(org.tenant, org.x, org.who.assignment),
        );

        expect(first.data).toMatchObject({ outcome: "applied", version: 1 });

        const second = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_updates",
          savingArguments(org.tenant, org.x, org.who.assignment, {
            p_gift_in_app: true,
          }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await second).data).toEqual({ outcome: "stale" });
        await s2.query("COMMIT");
        await expect(versionsOf(org.tenant)).resolves.toEqual([1]);
      });
    });

    it("gives one command that is sent twice at once one effect and the same version", async () => {
      await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
        const args = savingArguments(org.tenant, org.x, org.who.assignment);
        await callFieldAccounts(
          s1,
          org.finance,
          "save_field_support_updates",
          args,
        );

        const again = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_updates",
          args,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await again).data).toEqual({
          outcome: "exact_replay",
          version: 1,
          superseded: false,
        });
        await s2.query("COMMIT");
        await expect(versionsOf(org.tenant)).resolves.toEqual([1]);
      });
    });

    it.each(["the person who chooses", "the login it is about"])(
      "saves nothing when %s loses their membership while the command waits",
      async (whose) => {
        await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
          const leaving =
            whose === "the login it is about" ? org.who : org.finance;

          await expect(
            asCaller(
              s1,
              org.administrator,
              "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
              [org.tenant, leaving.assignment],
            ),
          ).resolves.toMatchObject({ ok: true });

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "save_field_support_updates",
            savingArguments(org.tenant, org.x, org.who.assignment),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");

          const { data, error } = await waiting;
          expect(error?.code ?? data).toEqual(
            whose === "the login it is about"
              ? { outcome: "not_found" }
              : "42501",
          );
          await s2.query("ROLLBACK");
          await expect(versionsOf(org.tenant)).resolves.toEqual([]);
        });
      },
    );

    it("saves nothing for access that is withdrawn while the command waits", async () => {
      await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
        await expect(
          callFieldAccounts(s1, org.finance, "save_field_support_person", {
            p_tenant_id: org.tenant,
            p_request: {
              action: "withdraw_access",
              support_assignment_id: org.x,
              membership_id: org.who.assignment,
              grant_version: await currentGrantVersion(
                s1,
                org.x,
                org.who.assignment,
              ),
            },
            p_command_id: randomUUID(),
            p_correlation_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ data: { access: "withdrawn" } });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_updates",
          savingArguments(org.tenant, org.x, org.who.assignment),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({ outcome: "not_found" });
        await s2.query("ROLLBACK");
        await expect(versionsOf(org.tenant)).resolves.toEqual([]);
      });
    });

    it("answers not_found when two sessions race the same command ID across different legal entities", async () => {
      await withPeopleSessions(db, async (org, { s1, s2, pid }) => {
        const branchAssignment = await committed(db, async () => {
          const branchEntity = await addEntity(db, org.tenant);
          await grantAllEntities(db, org.finance);

          const branch = await supportAssignment(
            db,
            { ...org, entity: branchEntity },
            "Branch updates work",
          );

          await savePerson(
            db,
            org.finance,
            adding(branch, org.who.worker, { associate: false }),
          );

          return branch;
        });

        const sharedCommandId = randomUUID();

        await expect(
          callFieldAccounts(s1, org.finance, "save_field_support_updates", {
            ...savingArguments(org.tenant, org.x, org.who.assignment),
            p_command_id: sharedCommandId,
          }),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 1 } });

        const racing = callFieldAccounts(
          s2,
          org.finance,
          "save_field_support_updates",
          {
            ...savingArguments(
              org.tenant,
              branchAssignment,
              org.who.assignment,
            ),
            p_command_id: sharedCommandId,
          },
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await racing).data).toEqual({ outcome: "not_found" });
        await s2.query("ROLLBACK");
        await expect(versionsOf(org.tenant)).resolves.toEqual([1]);
      });
    });
  });

  it("keeps the choice of a login that ended and is live again, and gives no access with it", async () => {
    await inTx(db, async () => {
      const org = await supportRoles(db);
      await saveUpdates(
        db,
        org.finance,
        choosing(org.x, org.reader.assignment),
      );
      await role(db, null);
      await revoke(db, org.reader);
      await db.query(
        "UPDATE authz.memberships SET is_active = true, revoked_at = NULL WHERE id = $1",
        [org.reader.assignment],
      );
      await expect(updatesOf(org.finance, org.x)).resolves.toMatchObject({
        answer: { choices: [] },
      });
      await savePerson(
        db,
        org.finance,
        adding(org.x, org.reader.worker, { associate: false }),
      );
      await expect(updatesOf(org.finance, org.x)).resolves.toMatchObject({
        answer: { choices: [{ version: 1, updates: ALL_OFF }] },
      });
    });
  });
});
