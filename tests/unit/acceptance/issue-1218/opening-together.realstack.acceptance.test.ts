import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import {
  creationArguments,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  addReadyEntity,
  commitAsCaller,
  manifestsOf,
  preparation,
  prepared,
  saveArguments,
} from "./opening-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 two people at once", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const withAccounts = async (
    run: Parameters<typeof withTwoSessions>[1],
  ): Promise<void> =>
    await withTwoSessions(db, async (sessions) => {
      await committed(db, async () => {
        await setZone(db, sessions.org.entity, "America/Chicago");
        await openAccount(db, sessions.org, "Ana and Bo, Tirana");
      });
      await run(sessions);
    });

  it.each([
    { what: "the same command", same: true, outcome: "exact_replay" },
    { what: "another command", same: false, outcome: "stale" },
  ])("lets one of two win ($what)", ({ same, outcome }) =>
    withAccounts(async ({ org, s1, s2, pid }) => {
      const command = await preparation(s1, org);

      await expect(
        fieldAccountsFor(s1, org.finance).service.prepareOpening(command),
      ).resolves.toMatchObject({ outcome: "applied" });

      const waiting = fieldAccountsFor(s2, org.finance).service.prepareOpening({
        ...command,
        ...(!same && { commandId: randomUUID() }),
      });

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await commitAsCaller(s1);
      await expect(waiting).resolves.toMatchObject({ outcome });
      await commitAsCaller(s2);
      await expect(manifestsOf(db, org.tenant)).resolves.toHaveLength(1);
    }),
  );

  it("lets a command ID count once, even for two legal entities at the same moment", () =>
    withAccounts(async ({ org, s1, s2, pid }) => {
      const second = await committed(
        db,
        async () => await addReadyEntity(db, org),
      );

      const command = await preparation(s1, org);
      const elsewhere = await preparation(s2, { ...org, entity: second });

      await expect(
        fieldAccountsFor(s1, org.finance).service.prepareOpening(command),
      ).resolves.toMatchObject({ outcome: "applied" });

      const waiting = fieldAccountsFor(s2, org.finance).service.prepareOpening({
        ...elsewhere,
        commandId: command.commandId,
      });

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await commitAsCaller(s1);
      await expect(waiting).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });
      await commitAsCaller(s2);
      await expect(manifestsOf(db, org.tenant)).resolves.toHaveLength(1);
    }));

  it("sees an account that somebody opened in the meantime", () =>
    withAccounts(async ({ org, s1, s2, pid }) => {
      const command = await preparation(s2, org);

      await expect(
        callFieldAccounts(
          s1,
          org.finance,
          "create_field_support_assignment",
          creationArguments(org, {
            p_label: "Water project",
            p_currency_version: 1,
            p_confirm_currency: false,
          }),
        ),
      ).resolves.toMatchObject({ data: { outcome: "applied" } });

      const waiting = fieldAccountsFor(s2, org.finance).service.prepareOpening(
        command,
      );

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await commitAsCaller(s1);
      await expect(waiting).resolves.toEqual({ outcome: "stale" });
    }));

  it.each([
    {
      what: "assignment",
      sql: "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
    },
    {
      what: "legal entity",
      sql: "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
    },
  ])("waits for a person's $what that is being taken away", ({ sql }) =>
    withAccounts(async ({ org, s1, s2, pid }) => {
      const command = await preparation(s1, org);
      await s1.query("ROLLBACK");
      await s1.query("BEGIN");
      await s1.query(sql, [org.finance.assignment]);

      const waiting = fieldAccountsFor(s2, org.finance).service.prepareOpening(
        command,
      );

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(waiting).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });
      await commitAsCaller(s2);
      await expect(manifestsOf(db, org.tenant)).resolves.toEqual([]);
    }),
  );

  it.each(["REPEATABLE READ", "SERIALIZABLE"])(
    "refuses to save in %s, where it could miss what another session did",
    (level) =>
      withAccounts(async ({ org, s1, s2 }) => {
        const command = await preparation(s2, org);
        await s1.query(`SET TRANSACTION ISOLATION LEVEL ${level}`);

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_field_account_opening",
            saveArguments(org, command),
          ),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "25001", message: "read_committed_required" },
        });
      }),
  );

  it("withdraws over a connection that has prepared nothing itself", () =>
    withAccounts(async ({ org, s1, s2 }) => {
      await prepared(s1, org);
      await commitAsCaller(s1);

      await expect(
        fieldAccountsFor(s2, org.finance).service.withdrawOpening({
          legalEntityId: org.entity,
          currency: "usd",
          expectedVersion: 1,
          commandId: randomUUID(),
        }),
      ).resolves.toMatchObject({
        outcome: "applied",
        version: 2,
        state: "withdrawn",
      });
    }));

  it("adds no position to a manifest that is already written", () =>
    withAccounts(async ({ org, s1 }) => {
      const { manifestId } = await prepared(s1, org);
      await commitAsCaller(s1);
      await s1.query("BEGIN");

      await expect(
        attempt(
          s1,
          `INSERT INTO private.field_account_opening_manifest_positions
           SELECT tenant_id, legal_entity_id, currency, $1, gen_random_uuid(), 0
             FROM private.field_account_opening_manifests WHERE id = $1`,
          [manifestId],
        ),
      ).resolves.toMatchObject({
        ok: false,
        code: "23514",
        message: "field_account_opening_manifest_closed",
      });
    }));
});
