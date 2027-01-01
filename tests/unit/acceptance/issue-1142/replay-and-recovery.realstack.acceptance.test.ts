import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { readRequiredRow } from "../../../fixtures/pg-results";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import {
  creation,
  effectsOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import {
  assignmentFor,
  committed,
  setDirectly,
  settingArguments,
  source,
} from "../issue-1144/support-sources-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  seeded,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

function fieldAccountsWithDroppedFirstResponse(db: Client, who: Staff) {
  let dropped = false;
  const caller = fieldAccountCallerOf(who, "finance");

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(caller, async (name, args: JsonObject) => {
        const answer = await callFieldAccounts(db, who, name, args);

        if (!dropped) {
          dropped = true;

          return {
            data: null,
            error: {
              code: "08006",
              message: "connection dropped after commit",
              hint: "",
              details: null,
            },
          };
        }

        return answer;
      }),
    },
  });

  return createFieldAccountOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    database,
  );
}

function workerFor(db: Client) {
  return createFieldAccountOperationsService.forWorker(async (name, args) => {
    await role(db, null);
    await db.query("SELECT set_config('app.current_tenant_id', '', true)");
    await role(db, "service_role");

    const res =
      name === "due_field_account_gifts" && "p_limit" in args
        ? await attempt(
            db,
            "SELECT gift_id FROM public.due_field_account_gifts($1)",
            [args.p_limit],
          )
        : await attempt(
            db,
            "SELECT public.settle_due_field_account_gift($1::uuid) AS r",
            ["p_gift_id" in args ? args.p_gift_id : null],
          );

    await role(db, null);

    if (!res.ok) {
      return {
        data: null,
        error: { code: res.code ?? "", message: res.message ?? "" },
      };
    }

    return {
      data:
        name === "due_field_account_gifts"
          ? res.rows
          : (res.rows[0]?.r ?? null),
      error: null,
    };
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1142 exactly-once replay, interrupted response, rollback, late input, and concurrency",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function enableCutover(client: Client) {
      await role(client, null);
      await client.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
        p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
        OUT started_at timestamptz, OUT cutover_zone text)
        RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
        SELECT '2000-01-01T00:00:00Z'::timestamptz, 'UTC'::text $$`);
    }

    async function flushConstraints(client: Client) {
      await role(client, null);
      await client.query(
        "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
      );
      await client.query(
        "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
      );
    }

    it("recovers durably through interrupted responses, changed reuse, and rollback across all four write commands", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        await grantAllEntities(db, admin);
        const worker = await addMissionary(db, A, "Interrupted Recovery");

        const createCmd = creation(A.entity, { label: "Lost Response Team" });
        const dropCreate = fieldAccountsWithDroppedFirstResponse(db, admin);
        await expect(
          dropCreate.createSupportAssignment(createCmd),
          "first response lost after commit must return unconfirmed",
        ).resolves.toMatchObject({ outcome: "unconfirmed" });

        const replayedCreate =
          await dropCreate.createSupportAssignment(createCmd);

        expect(replayedCreate).toMatchObject({
          outcome: "exact_replay",
          legalEntityId: A.entity,
          currency: "usd",
          currencyVersion: 1,
        });

        const assignmentId =
          replayedCreate.outcome === "exact_replay"
            ? replayedCreate.supportAssignmentId
            : "";

        await expect(
          dropCreate.createSupportAssignment({
            ...createCmd,
            label: "Changed After Drop",
          }),
          "changed reuse after lost response must return semantic_conflict",
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });

        const personCmd = {
          action: "add" as const,
          supportAssignmentId: assignmentId,
          workerId: worker,
          associate: true,
          giveAccess: false,
          commandId: randomUUID(),
        };

        const dropPerson = fieldAccountsWithDroppedFirstResponse(db, admin);
        await expect(
          dropPerson.saveSupportPerson(personCmd),
        ).resolves.toMatchObject({ outcome: "unconfirmed" });
        await expect(dropPerson.saveSupportPerson(personCmd)).resolves.toEqual({
          outcome: "exact_replay",
          association: "started",
          access: "unchanged",
          accessProblem: null,
        });
        await expect(
          dropPerson.saveSupportPerson({
            ...personCmd,
            giveAccess: true,
          }),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });

        const sourceCmd = {
          legalEntityId: A.entity,
          supportAssignmentId: assignmentId,
          sources: [{ kind: "fund" as const, id: A.fund, version: 0 }],
          commandId: randomUUID(),
        };

        const dropSource = fieldAccountsWithDroppedFirstResponse(db, admin);
        await expect(
          dropSource.setSupportSources(sourceCmd),
        ).resolves.toMatchObject({ outcome: "unconfirmed" });
        await expect(dropSource.setSupportSources(sourceCmd)).resolves.toEqual({
          outcome: "exact_replay",
          legalEntityId: A.entity,
          supportAssignmentId: assignmentId,
          changed: 1,
        });
        await expect(
          dropSource.setSupportSources({
            ...sourceCmd,
            supportAssignmentId: null,
          }),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });

        const pubCmd = {
          legalEntityId: A.entity,
          expectedVersion: 0,
          profile: "activity_only" as const,
          commandId: randomUUID(),
        };

        const dropPub = fieldAccountsWithDroppedFirstResponse(db, admin);
        await expect(dropPub.savePublication(pubCmd)).resolves.toMatchObject({
          outcome: "unconfirmed",
        });
        await expect(dropPub.savePublication(pubCmd)).resolves.toEqual({
          outcome: "exact_replay",
          version: 1,
          superseded: false,
        });
        await expect(
          dropPub.savePublication({
            ...pubCmd,
            profile: "balance_and_activity",
          }),
        ).resolves.toEqual({ outcome: "semantic_conflict" });

        const effects = await effectsOf(db, [A.tenant]);
        expect(effects.assignments, "exactly one assignment committed").toBe(1);
        expect(effects.accounts, "exactly one field account committed").toBe(1);
        expect(
          effects.currencies,
          "exactly one currency confirmation committed",
        ).toBe(1);

        const retryAfterRollbackCmd = creation(A.entity, {
          label: "After Rolled Back Attempt",
          currencyVersion: 1,
          confirmCurrency: false,
        });

        await db.query("SAVEPOINT rollback_command");
        const svc = fieldAccountsFor(db, admin).service;
        await expect(
          svc.createSupportAssignment(retryAfterRollbackCmd),
        ).resolves.toMatchObject({ outcome: "applied" });
        await db.query("ROLLBACK TO SAVEPOINT rollback_command");
        await db.query("RELEASE SAVEPOINT rollback_command");

        await expect(
          svc.createSupportAssignment(retryAfterRollbackCmd),
          "retrying same commandId after transaction rollback applies cleanly once",
        ).resolves.toMatchObject({ outcome: "applied" });

        expect((await effectsOf(db, [A.tenant])).assignments).toBe(2);
      }));

    it("converges late/reordered refunds and links, rolls back failed settlement savepoints, and recovers via giftRecovery worker", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB } = await kit.world();
        await grantAllEntities(db, admin);
        await grantAllEntities(db, adminB);
        await enableCutover(db);

        const orgA = { ...A, finance: admin };
        const orgB = { ...B, finance: adminB };
        const asgA = await assignmentFor(db, orgA, "Coastal Work");
        const asgB = await assignmentFor(db, orgB, "Unrelated Tenant B");

        const lateFund = await addFund(db, A, "Late Linked Fund");
        const fundB = B.fund;
        await setDirectly(
          db,
          adminB,
          settingArguments(orgB, asgB, [source("fund", fundB)]),
        );
        await role(db, null);

        const stagedLate = await kit.stage(A, admin, {
          lines: [{ amount: 1050, fund: lateFund }],
        });

        const lateGiftId = readText(
          (await kit.approve(stagedLate)).posted_gift_id,
        );

        await flushConstraints(db);

        const lateLineId = readText(
          readRow(
            (
              await db.query(
                "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
                [lateGiftId],
              )
            ).rows[0],
          ).id,
        );

        await db.query(
          `INSERT INTO public.posted_gift_entries (
             tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id,
             currency, entry_kind, amount_delta_cents, source_key, effective_at
           )
           VALUES ($1, $2, $3, $4, 'usd', 'refund_reversal', -325, 're_late_325/0', now())`,
          [A.tenant, lateGiftId, lateLineId, A.entity],
        );
        await flushConstraints(db);

        const stagedB = await kit.stage(B, adminB, {
          lines: [{ amount: 2575, fund: fundB }],
        });

        const giftBId = readText((await kit.approve(stagedB)).posted_gift_id);
        await flushConstraints(db);

        await db.query("SAVEPOINT aborted_giving");

        const abortedStage = await kit.stage(B, adminB, {
          lines: [{ amount: 4400, fund: fundB }],
        });

        const abortedGiftId = readText(
          (await kit.approve(abortedStage)).posted_gift_id,
        );

        await flushConstraints(db);
        await db.query("ROLLBACK TO SAVEPOINT aborted_giving");
        await db.query("RELEASE SAVEPOINT aborted_giving");

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.field_account_occurrences WHERE posted_gift_id = $1",
                  [abortedGiftId],
                )
              ).rows[0],
            ).n,
          ),
          "rolled-back Giving transaction must leave zero occurrences",
        ).toBe(0);

        await expect(
          fieldAccountsFor(db, admin).service.setSupportSources({
            legalEntityId: A.entity,
            supportAssignmentId: asgA,
            sources: [{ kind: "fund", id: lateFund, version: 0 }],
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied", changed: 1 });

        await role(db, null);
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT force_savepoint_error CHECK (kind <> 'gift_reversal') NOT VALID",
        );

        const worker = workerFor(db);
        await expect(worker.settleDueGifts()).resolves.toEqual({ failures: 1 });

        const erroredWork = readRows(
          (
            await db.query(
              "SELECT reason, last_error_code FROM private.field_account_gift_work WHERE posted_gift_id = $1",
              [lateGiftId],
            )
          ).rows,
        );

        expect(
          erroredWork,
          "failed settlement savepoint must persist error work row with SQLSTATE",
        ).toEqual([{ reason: "error", last_error_code: "23514" }]);

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.field_account_occurrences WHERE posted_gift_id = $1",
                  [lateGiftId],
                )
              ).rows[0],
            ).n,
          ),
          "rolled-back settlement savepoint must leave zero partial occurrences",
        ).toBe(0);

        await db.query(
          "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT force_savepoint_error",
        );
        await db.query(
          "UPDATE private.field_account_gift_work SET next_attempt = clock_timestamp() - interval '1 second' WHERE posted_gift_id = $1",
          [lateGiftId],
        );

        await expect(worker.settleDueGifts()).resolves.toEqual({ failures: 0 });
        await expect(worker.settleDueGifts()).resolves.toEqual({ failures: 0 });

        const remainingWork = readRows(
          (
            await db.query(
              "SELECT posted_gift_id FROM private.field_account_gift_work WHERE posted_gift_id = $1",
              [lateGiftId],
            )
          ).rows,
        );

        expect(remainingWork).toEqual([]);

        const balanceA = readRow(
          (
            await db.query(
              `SELECT b.amount_minor::text AS cents, b.pending_count::int AS pending
                 FROM private.field_accounts AS a
                 CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id, a.id) AS b
                WHERE a.tenant_id = $1 AND a.support_assignment_id = $2`,
              [A.tenant, asgA],
            )
          ).rows[0],
        );

        expect(
          balanceA,
          "1050 gift minus 325 late-reordered refund must converge to exact 725 cents",
        ).toEqual({ cents: "725", pending: 0 });

        const balanceB = readRow(
          (
            await db.query(
              `SELECT b.amount_minor::text AS cents, b.pending_count::int AS pending
                 FROM private.field_accounts AS a
                 CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id, a.id) AS b
                WHERE a.tenant_id = $1 AND a.support_assignment_id = $2`,
              [B.tenant, asgB],
            )
          ).rows[0],
        );

        expect(
          balanceB,
          "unrelated Tenant B balance must remain exact 2575 cents unaffected by Tenant A error",
        ).toEqual({ cents: "2575", pending: 0 });

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.field_account_occurrences WHERE posted_gift_id = $1",
                  [giftBId],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
      }));

    it("serializes concurrent identical command replays and concurrent worker settlement to exactly one durable effect", async () => {
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        await grantAllEntities(db, org.finance);
        await s1.query("COMMIT");
        await s2.query("COMMIT");

        const cmdCreate = creation(org.entity, { label: "Concurrent Replay" });

        const [res1, res2] = await Promise.all([
          (async () => {
            await s1.query("BEGIN");

            const out = await fieldAccountsFor(
              s1,
              org.finance,
            ).service.createSupportAssignment(cmdCreate);

            await s1.query("COMMIT");

            return out;
          })(),
          (async () => {
            await s2.query("BEGIN");

            const out = await fieldAccountsFor(
              s2,
              org.finance,
            ).service.createSupportAssignment(cmdCreate);

            await s2.query("COMMIT");

            return out;
          })(),
        ]);

        const outcomes = [res1.outcome, res2.outcome].sort();
        expect(outcomes).toEqual(["applied", "exact_replay"]);

        if (
          (res1.outcome !== "applied" && res1.outcome !== "exact_replay") ||
          (res2.outcome !== "applied" && res2.outcome !== "exact_replay")
        ) {
          throw new Error(
            `Expected applied/exact_replay, got ${res1.outcome}/${res2.outcome}`,
          );
        }

        expect(res1.supportAssignmentId).toBe(res2.supportAssignmentId);
        expect(res1.fieldAccountId).toBe(res2.fieldAccountId);

        const effects = await effectsOf(db, [org.tenant]);
        expect(effects.assignments).toBe(1);
        expect(effects.accounts).toBe(1);
      });

      const tenantsBefore = seeded.tenants.length;
      const usersBefore = seeded.users.length;

      const originalStart = readRequiredRow(
        (
          await db.query<{ body: string }>(
            "SELECT pg_get_functiondef('private.field_accounts_started_at(uuid,uuid,text)'::regprocedure) AS body",
          )
        ).rows[0],
      ).body;

      const w1 = new Client({ connectionString: ADMIN_URL });
      const w2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([w1.connect(), w2.connect()]);

      try {
        const setup = await committed(db, async () => {
          const { A, admin } = await kit.world();
          await grantAllEntities(db, admin);
          await enableCutover(db);
          const org = { ...A, finance: admin };
          const asg = await assignmentFor(db, org, "Worker Race");
          const raceFund = await addFund(db, A, "Worker Race Fund");

          const st = await kit.stage(A, admin, {
            lines: [{ amount: 1850, fund: raceFund }],
          });

          const giftId = readText((await kit.approve(st)).posted_gift_id);
          await flushConstraints(db);
          await setDirectly(
            db,
            admin,
            settingArguments(org, asg, [source("fund", raceFund)]),
          );
          await role(db, null);

          return { tenant: A.tenant, asg, giftId };
        });

        await w1.query("BEGIN");
        await w1.query(
          "SELECT pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 2681))",
          [setup.giftId],
        );

        await w2.query("BEGIN");
        await role(w2, "service_role");

        const skippedWhileLocked = await attempt(
          w2,
          "SELECT public.settle_due_field_account_gift($1::uuid) AS r",
          [setup.giftId],
        );

        expect(skippedWhileLocked.ok, skippedWhileLocked.message).toBe(true);
        expect(
          readRow(skippedWhileLocked.rows[0]).r,
          "concurrent worker must skip locked gift immediately with null",
        ).toBeNull();
        await w2.query("COMMIT");

        await w1.query("COMMIT");

        const settled = await committed(w2, () =>
          workerFor(w2).settleDueGifts(),
        );

        expect(settled).toEqual({ failures: 0 });

        await role(db, null);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.field_account_occurrences WHERE posted_gift_id = $1",
                  [setup.giftId],
                )
              ).rows[0],
            ).n,
          ),
          "concurrent worker contention must produce exactly one occurrence",
        ).toBe(1);

        const bal = readRow(
          (
            await db.query(
              `SELECT b.amount_minor::text AS cents, b.pending_count::int AS pending
                 FROM private.field_accounts AS a
                 CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id, a.id) AS b
                WHERE a.tenant_id = $1 AND a.support_assignment_id = $2`,
              [setup.tenant, setup.asg],
            )
          ).rows[0],
        );

        expect(bal).toEqual({ cents: "1850", pending: 0 });
      } finally {
        await w1.query("ROLLBACK").catch(() => undefined);
        await w2.query("ROLLBACK").catch(() => undefined);
        await Promise.all([w1.end(), w2.end()]);
        await role(db, null);
        await db.query(originalStart);
        await removeTenantsAndLogins(db, {
          tenants: seeded.tenants.slice(tenantsBefore),
          users: seeded.users.slice(usersBefore),
        });
      }
    });
  },
);
