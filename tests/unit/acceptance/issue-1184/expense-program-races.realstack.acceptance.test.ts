import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import { supportAssignment } from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  NOT_ELIGIBLE,
  STALE,
  ZONE,
  auditsOf,
  committedExpenseOrg,
  confirmEuros,
  dayIn,
  reviewerFor,
  save,
  saveArguments,
  setZone,
  setupOf,
  storedVersions,
  turningOn,
} from "./expense-program-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: expense setups saved at the same moment, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("waits for a finance demotion and denies the read before returning entities or reviewers", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "read_expense_program",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
          },
        );

        const wasBlocked = await blockedBy(db, pid);

        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
        expect(wasBlocked).toBe(true);
        await s2.query("ROLLBACK");
      });
    });

    it("saves nothing when the person loses finance work while the command waits", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          saveArguments(org, await dayIn(db, ZONE)),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("hides a command ID from another unreachable legal entity when both saves race", async () => {
      const users: string[] = [];

      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        await db.query("BEGIN");
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await setZone(db, second, ZONE);
        await supportAssignment(db, { ...org, entity: second }, "Assignment B");
        const onlyA = await staff(db, org, "finance");
        const reachesB = await reviewerFor(db, org);
        users.push(onlyA.user, reachesB.user);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants
             (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, onlyA.assignment, org.entity],
        );
        await db.query("COMMIT");

        const today = await dayIn(db, ZONE);
        const hiddenId = randomUUID();

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments({ ...org, entity: second }, today, {
              p_command_id: hiddenId,
            }),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 1 } });

        const waitingHidden = callFieldAccounts(
          s2,
          onlyA,
          "save_expense_program",
          saveArguments(org, today, { p_command_id: hiddenId }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waitingHidden).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
        await s2.query("ROLLBACK");

        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const sharedId = randomUUID();

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments({ ...org, entity: second }, today, {
              p_expected_version: 1,
              p_state: "off",
              p_starts_on: null,
              p_reviewer_id: null,
              p_expected_time_zone: null,
              p_expected_currency: null,
              p_command_id: sharedId,
            }),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 2 } });

        const waitingShared = callFieldAccounts(
          s2,
          reachesB,
          "save_expense_program",
          saveArguments(org, today, { p_command_id: sharedId }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waitingShared).resolves.toMatchObject({
          data: { outcome: "semantic_conflict", reason: "command_reused" },
          error: null,
        });
        await s2.query("ROLLBACK");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(2);
      });

      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to save in %s, where it could miss what another session did",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const quiet = await oneEntityTenant(db);
          const org = { ...quiet, reviewer: await reviewerFor(db, quiet) };
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "save_expense_program",
              saveArguments(org, await dayIn(db, ZONE)),
            ),
          ).resolves.toMatchObject({ error: { code: "25001" } });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it.each(["time zone", "currency"])(
      "waits for a concurrent %s change before pinning the first version",
      async (changed) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedExpenseOrg(db, quiet, users);
          const preview = await setupOf(s2, org.finance);
          expect(preview).toMatchObject({
            version: 0,
            timeZone: ZONE,
            currency: "usd",
          });

          const command = turningOn(org, await dayIn(db, ZONE, 3), {
            expectedTimeZone: preview.timeZone,
            expectedCurrency: preview.currency,
          });

          await (changed === "time zone"
            ? setZone(s1, org.entity, "Pacific/Kiritimati")
            : confirmEuros(s1, org.entity));

          const waiting = save(s2, org.finance, command);
          const blockedOnChange = await blockedBy(db, pid);
          await s1.query("COMMIT");
          await expect(waiting).resolves.toEqual(STALE);
          expect(blockedOnChange).toBe(true);
          await s2.query("COMMIT");
          await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
          await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("saves one of two different changes made at once, and tells the other that the page is old", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const today = await dayIn(db, ZONE);

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "save_expense_program",
            saveArguments(org, today),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          saveArguments(org, today),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual(STALE);
        await s2.query("COMMIT");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(1);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("answers a legal entity outside the person's scope without waiting for its lock", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2 }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const second = await addEntity(db, org.tenant);
        await setZone(db, second, ZONE);

        const args = saveArguments(org, await dayIn(db, ZONE), {
          p_legal_entity_id: second,
        });

        await expect(
          callFieldAccounts(s1, org.reviewer, "save_expense_program", args),
        ).resolves.toMatchObject({
          data: { outcome: "blocked", reason: "currency_not_confirmed" },
        });
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await expect(
          callFieldAccounts(s2, org.finance, "save_expense_program", args),
        ).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("makes one version of a command sent twice at once", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedExpenseOrg(db, quiet, users);
        const args = saveArguments(org, await dayIn(db, ZONE));

        await callFieldAccounts(s1, org.finance, "save_expense_program", args);

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "save_expense_program",
          args,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toMatchObject({ outcome: "exact_replay" });
        await s2.query("COMMIT");
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(1);
        await expect(auditsOf(db, org.tenant)).resolves.toHaveLength(1);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["reviewer", "finance"] as const)(
      "saves nothing when the membership of the %s ends while the command waits",
      async (leaver) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedExpenseOrg(db, quiet, users);
          const administrator = await staff(db, org, "admin");
          users.push(administrator.user);

          await expect(
            asCaller(
              s1,
              administrator,
              "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
              [org.tenant, org[leaver].assignment],
            ),
          ).resolves.toMatchObject({ ok: true });

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "save_expense_program",
            saveArguments(org, await dayIn(db, ZONE)),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject(
            leaver === "reviewer"
              ? { data: NOT_ELIGIBLE }
              : { error: { code: "42501" } },
          );
          await s2.query("ROLLBACK");
          await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );
  },
);
