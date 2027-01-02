import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding, missionary } from "../issue-1133/people-harness";
import { POLICIES, openAccount } from "../issue-1140/occurrences-harness";
import {
  balances,
  change,
  flush,
  give,
  startEntity,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import {
  claimOrg,
  decide,
  expense,
  send,
  sentExpense,
  written,
} from "../issue-1184/expense-claim-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  checkAndRepair,
  checkpointOf,
  containment,
  damage,
  dayLater,
  missedGift,
  objections,
  occurrencesOf,
  refusingGifts,
  repairDue,
  setCheckpoint,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 contains only what a case touches", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const undone = async (run: () => Promise<void>) => {
    await flush(db);
    await db.query("SAVEPOINT undone");
    await run();
    await db.query("ROLLBACK TO SAVEPOINT undone; RELEASE SAVEPOINT undone");
  };

  const namesAccountsBelowAFloor = async () => {
    await flush(db);
    await role(db, null);
    await db.query(
      `ALTER TABLE private.field_account_integrity_cases
         DROP CONSTRAINT field_account_integrity_cases_cause_check,
         ADD CONSTRAINT field_account_integrity_cases_cause_check
           CHECK (cause = 'below_floor') NOT VALID`,
    );
    await db.query(
      `CREATE OR REPLACE FUNCTION private.field_account_further_faults(
         p_tenant_id uuid, p_legal_entity_id uuid, p_currency text)
       RETURNS TABLE (cause text, field_account_id uuid, codes text[])
       LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
         SELECT 'below_floor', a.id, ARRAY['below_floor'] FROM private.field_accounts AS a
          WHERE (a.tenant_id, a.legal_entity_id, a.currency)
              = (p_tenant_id, p_legal_entity_id, p_currency)
            AND COALESCE((SELECT sum(e.amount_minor) FROM private.field_account_entries AS e
                           WHERE e.tenant_id = a.tenant_id AND e.field_account_id = a.id), 0) < 1000
       $$`,
    );
  };

  const openAHundredMoreAccounts = async (account: string) => {
    await role(db, null);
    await db.query(
      `WITH assigned AS (
         INSERT INTO private.field_support_assignments
           (tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id)
         SELECT s.tenant_id, s.legal_entity_id, 'Field ' || n, now(), s.created_by,
                s.created_by_assignment_id, gen_random_uuid()
           FROM private.field_accounts AS a
           JOIN private.field_support_assignments AS s ON s.id = a.support_assignment_id
          CROSS JOIN generate_series(1, 100) AS n WHERE a.id = $1
         RETURNING id)
       INSERT INTO private.field_accounts
         (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
       SELECT a.tenant_id, a.legal_entity_id, s.id, a.currency, a.currency_version
         FROM private.field_accounts AS a CROSS JOIN assigned AS s WHERE a.id = $1`,
      [account],
    );
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("names a cause only for the accounts that it touches, as long as its case is open", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water } = started;
      const stranger = await startedOrg(db, from);
      await startEntity(db, org, { from });

      const contained = async () => [
        await containment(db, org.tenant, ana.account),
        await containment(db, org.tenant, water.account),
      ];

      await expect(contained()).resolves.toEqual([[], []]);
      await missedGift(db, started);
      await check(db, org);
      await expect(contained()).resolves.toEqual([["gift_not_counted"], []]);

      await undone(async () => {
        await dayLater(db, org.tenant);
        await damage(db, `DELETE FROM ${POLICIES} WHERE tenant_id = $1`, [
          org.tenant,
        ]);
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["policy_missing"],
        });
        await expect(contained()).resolves.toEqual([
          ["gift_not_counted", "policy_missing"],
          ["policy_missing"],
        ]);
      });
      await undone(async () => {
        await setCheckpoint(db, org.tenant, `more = '{"close_differs": 3}'`);
        await expect(contained()).resolves.toEqual([
          ["close_differs", "gift_not_counted"],
          ["close_differs"],
        ]);
      });

      await expect(
        containment(db, stranger.org.tenant, ana.account),
      ).resolves.toBeNull();
      await expect(
        containment(db, org.tenant, stranger.ana.account),
      ).resolves.toBeNull();
      await expect(
        containment(db, stranger.org.tenant, stranger.ana.account),
      ).resolves.toEqual([]);

      await checkAndRepair(db, org);
      await expect(contained()).resolves.toEqual([["gift_not_counted"], []]);
      await check(db, org);
      await expect(contained()).resolves.toEqual([[], []]);
    }));

  it("contains nothing when only its own figures are wrong", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await check(db, org);
      await setCheckpoint(
        db,
        org.tenant,
        `sums = sums || '{"${ana.account}": "999"}'`,
      );
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["figures_differ"],
      });
      await expect(containment(db, org.tenant, ana.account)).resolves.toEqual(
        [],
      );
      await expect(objections(db, org)).resolves.toEqual([
        "integrity_case_open",
      ]);
    }));

  it("carries a cause that a later owner names for one account, and holds nothing but that account for it", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 700, "2026-01-05");
      await give(db, org, water.fund, 1000, "2026-01-06");
      await namesAccountsBelowAFloor();

      const contained = async () => [
        await containment(db, org.tenant, ana.account),
        await containment(db, org.tenant, water.account),
      ];

      await expect(check(db, org)).resolves.toMatchObject({
        complete: true,
        opened: ["below_floor"],
        repairable: [],
      });
      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        {
          cause: "below_floor",
          subject: ana.account,
          recurrence: 1,
          accounts: [ana.account],
          day: null,
          events: ["opened below_floor"],
        },
      ]);
      await expect(contained()).resolves.toEqual([["below_floor"], []]);
      await expect(objections(db, org)).resolves.toEqual([]);

      const [id = ""] = await caseIds(db, org.tenant);
      await expect(repairDue(db, org, id)).resolves.toEqual({
        outcome: "blocked",
        reason: "other_cause",
      });
      await expect(check(db, org)).resolves.toMatchObject({
        complete: false,
        opened: [],
        cleared: 0,
      });
      await cycles.closeNext();
      await expect(contained()).resolves.toEqual([["below_floor"], []]);

      await give(db, org, ana.fund, 300, "2026-02-02");
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      await expect(contained()).resolves.toEqual([[], []]);
    }));

  it("opens a case for every account that a later owner names, however many, and never holds the others", () =>
    inTx(db, async () => {
      const { org, ana, water } = await startedOrg(db, from);
      await give(db, org, ana.fund, 700, "2026-01-05");
      await give(db, org, water.fund, 1000, "2026-01-06");
      await openAHundredMoreAccounts(ana.account);
      await namesAccountsBelowAFloor();

      await expect(check(db, org)).resolves.toMatchObject({
        opened: Array.from({ length: 101 }, () => "below_floor"),
      });
      await expect(checkpointOf(db, org.tenant)).resolves.toMatchObject([
        { more: {} },
      ]);
      await expect(containment(db, org.tenant, ana.account)).resolves.toEqual([
        "below_floor",
      ]);
      await expect(containment(db, org.tenant, water.account)).resolves.toEqual(
        [],
      );
    }));

  it("objects while a case is open, or while the proof is missing, failed or older than a day", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;

      await expect(
        objections(db, { ...org, currency: "eur" }),
      ).resolves.toEqual([]);
      await expect(objections(db, org)).resolves.toEqual([
        "integrity_not_proved",
      ]);
      await check(db, org);
      await expect(objections(db, org)).resolves.toEqual([]);

      for (const [set, answer] of [
        ["error_code = '57014'", ["integrity_not_proved"]],
        ["checked_at = now() - interval '23 hours'", []],
        ["checked_at = now() - interval '1 day'", ["integrity_not_proved"]],
      ] as const) {
        await undone(async () => {
          await setCheckpoint(db, org.tenant, set);
          await expect(objections(db, org)).resolves.toEqual(answer);
        });
      }

      await missedGift(db, started);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        repairs: ["applied"],
      });
      await expect(objections(db, org)).resolves.toEqual([
        "integrity_case_open",
      ]);
      await check(db, org);
      await expect(objections(db, org)).resolves.toEqual([]);
    }));

  it("lets gifts, refunds and every read go on while the whole scope is contained, and closes nothing", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, from);
      const earlier = await give(db, org, ana.fund, 1000, "2026-01-05");
      await cycles.closeNext();
      await damage(
        db,
        `UPDATE private.field_account_close_lines
            SET increase_minor = increase_minor + 100, closing_minor = closing_minor + 100
          WHERE tenant_id = $1 AND field_account_id = $2`,
        [org.tenant, ana.account],
      );
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["close_differs"],
      });

      for (const { account } of [ana, water]) {
        await expect(containment(db, org.tenant, account)).resolves.toEqual([
          "close_differs",
        ]);
      }

      const { gift } = await give(db, org, water.fund, 250, "2026-02-03");
      await change(db, org, earlier, -400, "2026-02-04");
      await flush(db);
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "600",
        [water.account]: "250",
      });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-02-03 ${water.account} 250`,
      ]);

      await expect(cycles.read()).resolves.toMatchObject({
        outcome: "found",
        answer: { closed: [{ review: { number: 1 } }] },
      });

      await expect(cycles.review()).resolves.toMatchObject({
        state: "blocked_by_integrity",
        reviewedSha256: null,
      });

      const { rows } = await db.query(
        `SELECT review_sha256 AS digest
           FROM private.field_account_cycle_review($1, $2, $3)`,
        [org.tenant, org.entity, "usd"],
      );

      await expect(
        cycles.service.closeSupportCycle({
          ...cycles.scope,
          number: 2,
          reviewedSha256: readText(readRow(rows[0]).digest),
          commandId: randomUUID(),
        }),
      ).resolves.toMatchObject({
        outcome: "blocked",
        state: "blocked_by_integrity",
      });
    }));

  it("lets an expense be sent and approved while the whole scope is contained", () =>
    inTx(db, async () => {
      const org = await claimOrg(db);

      const account = await openAccount(db, org, "Expenses go on", {
        first: false,
      });

      await startEntity(db, org, { from });
      await damage(db, `DELETE FROM ${POLICIES} WHERE tenant_id = $1`, [
        org.tenant,
      ]);
      await check(db, org);
      await expect(containment(db, org.tenant, account)).resolves.toEqual([
        "policy_missing",
      ]);

      const claimId = await written(db, org.claimant, expense(org));
      await send(db, org.claimant, claimId, 1);
      const { submissionId } = await sentExpense(db, org.reviewer, claimId);

      await expect(
        decide(db, org.reviewer, submissionId),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("shows a missionary a missing gift only once it is counted, and a gift with an error as pending", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const viewer = await missionary(db, org);
      const { service } = fieldAccountsFor(db, org.finance);

      await expect(
        service.saveSupportPerson(adding(ana.assignment, viewer.worker)),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(
        service.savePublication({
          legalEntityId: org.entity,
          commandId: randomUUID(),
          profile: "balance_and_activity",
          expectedVersion: 0,
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await role(db, null);

      const seen = async () => {
        await flush(db);

        const result = await fieldAccountsFor(
          db,
          viewer,
        ).service.listOwnSupportAccounts();

        await role(db, null);

        return result;
      };

      const shows = (
        amountMinor: string,
        pendingCount: string,
        ...days: string[]
      ) => ({
        answer: {
          accounts: [
            {
              balance: { amountMinor, pendingCount },
              activity: days.map((occurredOn) => ({ occurredOn })),
            },
          ],
        },
      });

      await give(db, org, ana.fund, 1000, "2026-01-05");
      await expect(seen()).resolves.toMatchObject(
        shows("1000", "0", "2026-01-05"),
      );

      await missedGift(db, started);
      await check(db, org);
      await expect(seen()).resolves.toMatchObject(
        shows("1000", "0", "2026-01-05"),
      );
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        repairs: ["applied"],
      });
      await expect(seen()).resolves.toMatchObject(
        shows("1700", "0", "2026-01-07", "2026-01-05"),
      );

      await refusingGifts(db, async () => {
        await give(db, org, ana.fund, 55, "2026-01-09");
        await expect(check(db, org)).resolves.toMatchObject({
          opened: ["gift_not_counted"],
        });
      });
      await expect(casesOf(db, org.tenant)).resolves.toHaveLength(2);
      await expect(seen()).resolves.toMatchObject(
        shows("1700", "1", "2026-01-07", "2026-01-05"),
      );
    }));
});
