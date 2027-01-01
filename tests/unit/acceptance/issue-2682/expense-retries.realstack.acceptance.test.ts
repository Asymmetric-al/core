import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  claimOrg,
  claimRows,
  committed,
  committedClaims,
  decide,
  decisionRows,
  expense,
  ownExpense,
  send,
  sentExpense,
  write,
  written,
} from "../issue-1184/expense-claim-harness";
import {
  handedOver,
  paymentRows,
  paying,
  record,
  recorded,
  reimbursements,
} from "../issue-1212/claim-payment-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrated database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

describe.skipIf(!ADMIN_URL)("Expense review in two sessions", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();

    const { rows } = await db.query(
      "SELECT platform.environment_kind() AS kind",
    );

    if (readRow(rows[0]).kind !== "disposable") {
      throw new Error("Expense races require a disposable database");
    }
  });

  afterAll(() => db.end());

  it("replays the same confirmation and payment under contention", async () => {
    const users: string[] = [];

    try {
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);
        const { claimant, reviewer, finance } = org;

        const confirmed = expense(org, { amountMinor: 13_742 });
        const claimId = await written(s1, claimant, confirmed);
        const saving = write(s2, claimant, confirmed);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(saving).resolves.toEqual({
          outcome: "exact_replay",
          claimId,
          version: 1,
        });
        await s2.query("COMMIT");

        const amountId = await committed(db, async () => {
          await send(db, claimant, claimId, 1);
          const { submissionId } = await sentExpense(db, reviewer, claimId);
          const commandId = randomUUID();

          for (const outcome of ["applied", "exact_replay"]) {
            await expect(
              decide(db, reviewer, submissionId, { commandId }),
            ).resolves.toEqual({
              outcome,
              claimId,
              version: 1,
              disposition: "approved",
            });
          }

          const { amounts } = await reimbursements(db, finance, "ready");
          expect(amounts).toMatchObject([
            {
              claimId,
              owedMinor: 13_742,
              payeeId: claimant.party,
              coveredMinor: 0,
            },
          ]);
          const [owed] = amounts;

          if (!owed) {
            throw new Error("The approved claim has no reimbursement");
          }

          await handedOver(db, org, [owed.amountId]);

          return owed.amountId;
        });

        await s1.query("BEGIN");
        await s2.query("BEGIN");

        const payment = paying(
          org,
          { [amountId]: 13_742 },
          { reference: "Transfer 1" },
        );

        const recordId = await recorded(s1, finance, payment);
        const retry = record(s2, finance, payment);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(retry).resolves.toEqual({
          outcome: "exact_replay",
          recordId,
        });
        await s2.query("COMMIT");

        await inTx(db, async () => {
          const { amounts } = await reimbursements(db, finance, "recorded");
          expect(amounts).toMatchObject([
            {
              amountId,
              claimId,
              owedMinor: 13_742,
              coveredMinor: 13_742,
              overpaidMinor: 0,
              records: [{ recordId, kind: "payment", amountMinor: 13_742 }],
            },
          ]);
          await expect(claimRows(db, org.tenant)).resolves.toEqual([
            1, 1, 1, 1, 0,
          ]);
          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            1, 1, 1,
          ]);
          await expect(paymentRows(db, org.tenant)).resolves.toEqual([
            1, 1, 1, 1, 1, 1,
          ]);
        });
      });
    } finally {
      await removeTenantsAndLogins(db, { tenants: [], users });
    }
  });

  it("keeps a concurrent approval out when the reviewer finds a 36.01 organization card payment on a 137.42 claim", async () => {
    const users: string[] = [];

    try {
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const { claimId, submissionId } = await committed(db, async () => {
          const id = await written(
            db,
            org.claimant,
            expense(org, { amountMinor: 13_742 }),
          );

          await send(db, org.claimant, id, 1);

          return await sentExpense(db, org.reviewer, id);
        });

        const finding = {
          commandId: randomUUID(),
          claimId,
          submissionId,
          version: 1,
          paidBy: "organization_card",
          status: "posted",
          currency: "usd",
          amountMinor: 3601,
        };

        const reviewer = fieldAccountsFor(s1, org.reviewer).service;

        for (const changes of [
          { currency: "eur" },
          { amountMinor: 13_743 },
          { amountMinor: 0 },
          { paidBy: "personal_card" },
          { status: "pending" },
          { disposition: "approved" },
        ]) {
          await expect(
            reviewer.disputeExpensePayer({ ...finding, ...changes }),
          ).resolves.toEqual({ outcome: "invalid" });
        }

        await expect(
          reviewer.disputeExpensePayer({ ...finding, version: 2 }),
        ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
        await expect(
          fieldAccountsFor(s1, org.finance).service.disputeExpensePayer(
            finding,
          ),
        ).resolves.toEqual({
          outcome: "blocked",
          reason: "sent_to_another",
        });
        await expect(decisionRows(s1, org.tenant)).resolves.toEqual([0, 0, 0]);

        await expect(
          reviewer.disputeExpensePayer(finding),
        ).resolves.toMatchObject({
          outcome: "applied",
          disposition: "needs_information",
          claimId,
          version: 1,
        });

        const approval = decide(s2, org.reviewer, submissionId);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(approval).resolves.toEqual({ outcome: "stale" });
        await s2.query("COMMIT");

        await inTx(db, async () => {
          const retry = fieldAccountsFor(db, org.reviewer).service;
          await expect(
            retry.disputeExpensePayer(finding),
          ).resolves.toMatchObject({
            outcome: "exact_replay",
            disposition: "needs_information",
          });
          await expect(
            retry.disputeExpensePayer({ ...finding, amountMinor: 3602 }),
          ).resolves.toEqual({
            outcome: "semantic_conflict",
            reason: "command_reused",
          });
          const own = await ownExpense(db, org.claimant, claimId);
          expect(own?.sent?.decision?.note).toContain("USD 36.01");
          expect(own).toMatchObject({
            version: 1,
            amountMinor: 13_742,
            sent: {
              decision: {
                disposition: "needs_information",
                owedMinor: null,
              },
            },
          });
          await expect(claimRows(db, org.tenant)).resolves.toEqual([
            1, 1, 1, 1, 0,
          ]);
          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            1, 0, 0,
          ]);
          await expect(paymentRows(db, org.tenant)).resolves.toEqual([
            0, 0, 0, 0, 0, 0,
          ]);
        });
      });
    } finally {
      await removeTenantsAndLogins(db, { tenants: [], users });
    }
  });

  it("repeats the answer to a card finding once its version is replaced, calls a new one stale, and owes only the 101.41 the claimant then sends", async () => {
    await inTx(db, async () => {
      const org = await claimOrg(db);
      const { claimant, reviewer, finance } = org;
      const { service } = fieldAccountsFor(db, reviewer);

      const claimId = await written(
        db,
        claimant,
        expense(org, { amountMinor: 13_742 }),
      );

      await send(db, claimant, claimId, 1);
      const first = await sentExpense(db, reviewer, claimId);

      const finding = {
        commandId: randomUUID(),
        claimId,
        submissionId: first.submissionId,
        version: 1,
        paidBy: "organization_card",
        status: "posted",
        currency: "usd",
        amountMinor: 3601,
      };

      await expect(service.disputeExpensePayer(finding)).resolves.toMatchObject(
        { outcome: "applied", disposition: "needs_information" },
      );

      await written(
        db,
        claimant,
        expense(org, { claimId, expectedVersion: 1, amountMinor: 10_141 }),
      );
      await send(db, claimant, claimId, 2);
      const second = await sentExpense(db, reviewer, claimId);

      await expect(
        service.disputeExpensePayer(finding),
        "the reviewer repeats it after a lost answer",
      ).resolves.toEqual({
        outcome: "exact_replay",
        claimId,
        version: 1,
        disposition: "needs_information",
      });

      for (const changes of [
        { commandId: randomUUID() },
        { commandId: randomUUID(), submissionId: second.submissionId },
      ]) {
        await expect(
          service.disputeExpensePayer({ ...finding, ...changes }),
        ).resolves.toEqual({ outcome: "stale" });
      }

      await expect(
        service.disputeExpensePayer({
          ...finding,
          commandId: randomUUID(),
          version: 2,
        }),
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
      await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 0, 0]);

      await expect(
        decide(db, reviewer, second.submissionId),
      ).resolves.toMatchObject({ outcome: "applied", version: 2 });
      const { amounts } = await reimbursements(db, finance, "ready");
      expect(amounts).toMatchObject([
        { claimId, owedMinor: 10_141, payeeId: claimant.party },
      ]);
      expect(amounts).toHaveLength(1);
      await expect(decisionRows(db, org.tenant)).resolves.toEqual([2, 1, 1]);
    });
  });
});
