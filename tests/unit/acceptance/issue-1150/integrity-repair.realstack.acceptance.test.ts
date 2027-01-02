import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  balances,
  changedTables,
  flush,
  give,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import type { CycleOrg } from "../issue-1148/support-cycle-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  damage,
  missedGift,
  occurrencesOf,
  refusingGifts,
  retry,
  unseen,
} from "./integrity-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const SIGN_INS = "private.staff_session_proofs";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 lets finance count a missing gift", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const rival = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const missing = async () => {
    const started = await startedOrg(db, from);
    await give(db, started.org, started.ana.fund, 1000, "2026-01-05");
    const { gift } = await missedGift(db, started);

    await expect(check(db, started.org)).resolves.toMatchObject({
      opened: ["gift_not_counted"],
    });

    const [caseId] = await caseIds(db, started.org.tenant);

    return {
      ...started,
      gift,
      command: {
        caseId: readText(caseId),
        expectedVersion: 1,
        commandId: randomUUID(),
      },
    };
  };

  const repair = async (
    who: CycleOrg["finance"],
    command: Record<string, Json>,
    context = {},
  ) => {
    await flush(db);

    const answer = await fieldAccountsFor(
      db,
      who,
      context,
    ).service.repairIntegrityCase(command);

    await flush(db);

    return answer;
  };

  const changedBy = async (tenant: string, run: () => Promise<void>) =>
    (await changedTables(db, tenant, run)).filter(
      (table) => table !== SIGN_INS,
    );

  const audits = async (tenant: string) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT action, resource_type, resource_id, user_id, details
           FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'field_account_integrity%'`,
      [tenant],
    );

    return readRows(rows);
  };

  beforeAll(async () => {
    await Promise.all([db.connect(), rival.connect()]);
  });

  afterAll(async () => {
    await Promise.all([db.end(), rival.end()]);
  });

  it("counts it once, however often the command is sent, and leaves the case to the next check", () =>
    inTx(db, async () => {
      const { org, ana, water, gift, command } = await missing();
      const counted = { [ana.account]: "1700", [water.account]: "0" };

      await expect(balances(db, org.tenant)).resolves.toEqual({
        ...counted,
        [ana.account]: "1000",
      });
      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "applied",
        version: 2,
      });
      await expect(balances(db, org.tenant)).resolves.toEqual(counted);
      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 2,
      });
      await expect(check(db, org)).resolves.toMatchObject({
        opened: [],
        cleared: 1,
      });
      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 2,
      });

      await expect(balances(db, org.tenant)).resolves.toEqual(counted);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          subject: gift,
          events: [
            "opened gift_missing",
            "repaired gift_missing",
            "cleared gift_missing",
          ],
        },
      ]);
      const correlationId: unknown = expect.any(String);

      await expect(audits(org.tenant)).resolves.toEqual([
        {
          action: "field_account_integrity_repaired",
          resource_type: "field_account_integrity_case",
          resource_id: command.caseId,
          user_id: org.finance.user,
          details: {
            assignment_id: org.finance.assignment,
            command_id: command.commandId,
            correlation_id: correlationId,
            version: 2,
          },
        },
      ]);
    }));

  it("refuses a used command for anything else, and an old version, and writes nothing", () =>
    inTx(db, async () => {
      const started = await missing();
      const { org, command } = started;
      const colleague = await staff(db, org, "finance");
      const { gift } = await missedGift(db, started, 300, "2026-01-08");
      await check(db, org);

      const second = (await casesOf(db, org.tenant)).findIndex(
        ({ subject }) => subject === gift,
      );

      const other = readText((await caseIds(db, org.tenant))[second]);

      await expect(repair(org.finance, command)).resolves.toMatchObject({
        outcome: "applied",
      });

      const changed = await changedBy(org.tenant, async () => {
        for (const [changes, answer] of [
          [{ caseId: other }, { outcome: "semantic_conflict" }],
          [{ expectedVersion: 2 }, { outcome: "semantic_conflict" }],
          [{ commandId: randomUUID() }, { outcome: "stale" }],
          [
            { caseId: other, expectedVersion: 2, commandId: randomUUID() },
            { outcome: "stale" },
          ],
          [
            { expectedVersion: 2, commandId: randomUUID() },
            { outcome: "blocked", reason: "repaired" },
          ],
        ] as const) {
          await expect(
            repair(org.finance, { ...command, ...changes }),
          ).resolves.toEqual(answer);
        }

        await expect(repair(colleague, command)).resolves.toEqual({
          outcome: "semantic_conflict",
        });
      });

      expect(changed).toEqual([]);
    }));

  it("says why it added nothing, and takes the same command again when that is over", () =>
    inTx(db, async () => {
      const { org, ana, water, gift, command } = await missing();

      await inTx(rival, async () => {
        await rival.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
          [gift],
        );
        await expect(repair(org.finance, command)).resolves.toEqual({
          outcome: "blocked",
          reason: "gift_busy",
        });
      });

      await expect(
        refusingGifts(db, () => repair(org.finance, command)),
      ).resolves.toEqual({
        outcome: "blocked",
        reason: "error",
        code: "23514",
      });

      await startEntity(db, org, {
        from,
        positions: { [ana.account]: 0, [randomUUID()]: 5 },
      });
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["opening_differs"],
      });
      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "stale",
      });

      const seen = { ...command, expectedVersion: 2 };
      await expect(repair(org.finance, seen)).resolves.toEqual({
        outcome: "blocked",
        reason: "opening_differs",
      });
      await startEntity(db, org, { from });
      await check(db, org);

      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
      await expect(audits(org.tenant)).resolves.toEqual([]);
      await expect(repair(org.finance, seen)).resolves.toEqual({
        outcome: "applied",
        version: 3,
      });
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "1700",
        [water.account]: "0",
      });
    }));

  it("adds nothing to a gift that its own job has counted by now", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);

      const { gift } = await refusingGifts(db, () =>
        give(db, org, ana.fund, 700, "2026-01-07"),
      );

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      const command = {
        caseId: readText((await caseIds(db, org.tenant))[0]),
        expectedVersion: 1,
        commandId: randomUUID(),
      };

      await expect(retry(db, gift)).resolves.toBe("settled");
      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "blocked",
        reason: "gift_counted",
      });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      await expect(
        repair(org.finance, { ...command, expectedVersion: 2 }),
      ).resolves.toEqual({ outcome: "blocked", reason: "cleared" });
    }));

  it("leaves every other cause to Asym", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await cycles.closeNext();
      await damage(
        db,
        `UPDATE private.field_account_close_lines
            SET increase_minor = increase_minor + 1, closing_minor = closing_minor + 1 WHERE tenant_id = $1`,
        [org.tenant],
      );
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["close_differs"],
      });
      const [caseId] = await caseIds(db, org.tenant);

      const changed = await changedBy(org.tenant, async () => {
        await expect(
          repair(org.finance, {
            caseId: readText(caseId),
            expectedVersion: 1,
            commandId: randomUUID(),
          }),
        ).resolves.toEqual({ outcome: "blocked", reason: "other_cause" });
      });

      expect(changed).toEqual([]);
    }));

  it("says the same nothing to everybody without the right over that case", () =>
    inTx(db, async () => {
      const { org, command } = await missing();
      const elsewhere = await oneEntityTenant(db);
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      const whole = await staff(db, org, "finance");
      const newcomer = await staff(db, org, "finance");
      const developer = await staff(db, org, "development");
      const administrator = await staff(db, org, "development");
      await grantAllEntities(db, whole);
      await role(db, null);
      await db.query(
        "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
        [administrator.assignment],
      );

      const north = await supportAccount(
        db,
        { ...other, finance: whole },
        "North",
        { openedOn: from },
      );

      await startEntities(db, [
        [org, { from }],
        [other, { from }],
      ]);
      await unseen(db, () => give(db, other, north.fund, 900, "2026-01-09"));
      await expect(check(db, other)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      const theirs = {
        caseId: readText(
          (await caseIds(db, org.tenant)).find((id) => id !== command.caseId),
        ),
        expectedVersion: 1,
        commandId: randomUUID(),
      };

      const changed = await changedBy(org.tenant, async () => {
        for (const who of [developer, administrator, newcomer]) {
          await expect(repair(who, command)).resolves.toEqual(NOT_FOUND);
        }

        await expect(
          repair(elsewhere.finance, command, { tenantId: org.tenant }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(repair(elsewhere.finance, command)).resolves.toEqual(
          NOT_FOUND,
        );

        for (const caseId of [
          theirs.caseId,
          randomUUID(),
          "1; DROP TABLE tenants",
          null,
        ]) {
          await expect(
            repair(org.finance, { ...command, caseId }),
          ).resolves.toEqual(NOT_FOUND);
        }
      });

      expect(changed).toEqual([]);
      await expect(repair(whole, theirs)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(
        repair(org.finance, { ...command, commandId: theirs.commandId }),
      ).resolves.toEqual(NOT_FOUND);
      await expect(repair(whole, theirs)).resolves.toMatchObject({
        outcome: "exact_replay",
      });
      await startEntity(db, org, { from });
      await expect(
        repair(whole, { ...command, commandId: theirs.commandId }),
      ).resolves.toEqual(NOT_FOUND);
      await expect(repair(whole, theirs)).resolves.toEqual(NOT_FOUND);
      await expect(repair(org.finance, command)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("keeps the right to look apart from the right to repair", () =>
    inTx(db, async () => {
      const { org, command } = await missing();
      const { service } = fieldAccountsFor(db, org.finance);
      const look = () => service.readIntegrityCases({ list: "open" });
      await role(db, null);

      const { rows } = await db.query(
        "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS text",
      );

      const all = readText(readRow(rows[0]).text);

      const withoutTheRightTo = async (word: string) => {
        const fewer = all.replace(
          `('staff_finance', 'field_accounts.${word}_integrity'),`,
          "",
        );

        expect(fewer).not.toBe(all);
        await role(db, null);
        await db.query(fewer);
      };

      await withoutTheRightTo("repair");
      await expect(
        changedBy(org.tenant, async () => {
          await expect(look()).resolves.toMatchObject({
            outcome: "found",
            answer: { cases: [{ id: command.caseId, state: "open" }] },
          });
          await expect(repair(org.finance, command)).resolves.toEqual(
            NOT_FOUND,
          );
        }),
      ).resolves.toEqual([]);

      await withoutTheRightTo("view");
      await expect(look()).resolves.toEqual(NOT_FOUND);
      await expect(repair(org.finance, command)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("does nothing once the authority is gone, not even repeat an answer", () =>
    inTx(db, async () => {
      const { org, command } = await missing();
      await expect(repair(org.finance, command)).resolves.toMatchObject({
        outcome: "applied",
      });

      for (const take of [
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
      ]) {
        await role(db, null);
        await db.query("SAVEPOINT held");
        await db.query(take, [org.finance.assignment]);
        await expect(repair(org.finance, command)).resolves.toEqual(NOT_FOUND);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT held; RELEASE SAVEPOINT held");
      }

      await expect(repair(org.finance, command)).resolves.toEqual({
        outcome: "exact_replay",
        version: 2,
      });
    }));

  it("asks the database nothing for a command that is no repair", () =>
    inTx(db, async () => {
      const { org, command } = await missing();
      const { service, calls } = fieldAccountsFor(db, org.finance);

      for (const changes of [
        { expectedVersion: 0 },
        { expectedVersion: 1.5 },
        { expectedVersion: "1" },
        { commandId: "again" },
        { force: true },
      ]) {
        await expect(
          service.repairIntegrityCase({ ...command, ...changes }),
        ).resolves.toEqual({ outcome: "invalid" });
      }

      await expect(service.repairIntegrityCase([])).resolves.toEqual({
        outcome: "invalid",
      });
      expect(calls).toEqual([]);
    }));
});
