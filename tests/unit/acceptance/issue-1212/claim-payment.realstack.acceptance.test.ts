import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { storedRows } from "../issue-1133/field-accounts-harness";
import {
  OWN_LOGINS,
  claimOrg,
  claimantFor,
  ownExpense,
} from "../issue-1184/expense-claim-harness";
import { named, reviewerFor } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  approvedExpense,
  handedOver,
  packages,
  paying,
  paymentRows,
  prepare,
  prepared,
  preparing,
  record,
  recorded,
  reimbursementOf,
  release,
  releasing,
  returning,
  sectionsOf,
} from "./claim-payment-harness";

const STALE = { outcome: "stale" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

const ANYTHING: unknown = expect.anything();

const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1212 and AL-1214: an amount owed is handed over once and paid once, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("AL-1212: shows an approved expense as an amount owed that nobody handed over yet", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await named(db, org.claimant.user, "Ada Field");
        const { claimId, amountId } = await approvedExpense(db, org);

        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "ready",
          stage: "ready",
          claimId,
          merchant: "Corner Hardware",
          incurredOn: org.today,
          currency: "usd",
          exponent: 2,
          owedMinor: 13_742,
          coveredMinor: 0,
          overpaidMinor: 0,
          handoff: null,
          packages: [],
          records: [],
        });
      });
    });

    it("AL-1212: preparing and reading a package, however often, hands nothing over", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        const packageId = await prepared(db, org, [amountId]);

        for (let time = 0; time < 3; time += 1) {
          const { packages: listed } = await packages(db, org.finance, {
            packageId,
          });

          expect(listed).toMatchObject([
            {
              packageId,
              number: 1,
              handedOn: null,
              items: [{ amountId, amountMinor: 13_742 }],
            },
          ]);
        }

        await expect(sectionsOf(db, org.finance, amountId)).resolves.toEqual([
          "ready",
        ]);
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 0, 0, 0, 0,
        ]);
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: { decision: { reimbursement: { stage: "ready" } } },
        });
      });
    });

    it.each(OWN_LOGINS)(
      "AL-1212: says which package an amount is prepared in and by whom, as long as it can be handed over, linked through %s",
      async (_through, link) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const other = await reviewerFor(db, org);
          const worker = await claimantFor(db, org);
          await named(db, org.finance.user, "Fay Finance");
          await named(db, other.user, "Real Name");
          await link(db, org.tenant, other.user, worker.party);
          await db.query(
            "UPDATE public.parties SET security_level = 'restricted', public_alias = 'Worker 7' WHERE id = $1",
            [worker.party],
          );
          const first = await approvedExpense(db, org);
          const second = await approvedExpense(db, org);

          const firstPackage = await prepared(db, org, [
            first.amountId,
            second.amountId,
          ]);

          const made = await prepare(
            db,
            other,
            preparing(org, [second.amountId]),
          );

          if (made.outcome !== "applied") {
            throw new Error(made.outcome);
          }

          const byFinance = {
            packageId: firstPackage,
            number: 1,
            preparedAt: ANYTHING,
            preparedBy: "Fay Finance",
          };

          await expect(
            reimbursementOf(db, org.finance, first.amountId),
          ).resolves.toMatchObject({ section: "ready", packages: [byFinance] });
          await expect(
            reimbursementOf(db, org.finance, second.amountId),
          ).resolves.toMatchObject({
            section: "ready",
            packages: [
              byFinance,
              {
                packageId: made.packageId,
                number: 2,
                preparedAt: ANYTHING,
                preparedBy: "Worker 7",
              },
            ],
          });

          await release(db, org.finance, releasing(org, made.packageId));
          await expect(
            reimbursementOf(db, org.finance, second.amountId),
          ).resolves.toMatchObject({
            section: "waiting",
            handoff: { number: 2 },
            packages: [],
          });
          await expect(
            reimbursementOf(db, org.finance, first.amountId),
          ).resolves.toMatchObject({ section: "ready", packages: [] });
        });
      },
    );

    it("AL-1212: releasing a package hands every amount in it over once, and is no payment", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await claimantFor(db, org);
        const first = await approvedExpense(db, org);

        const second = await approvedExpense(
          db,
          org,
          { amountMinor: 2500 },
          other,
        );

        const packageId = await prepared(db, org, [
          first.amountId,
          second.amountId,
        ]);

        const rival = await prepared(db, org, [first.amountId]);
        const body = releasing(org, packageId, { reference: "Batch 7" });

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(release(db, org.finance, body)).resolves.toEqual({
            outcome,
            packageId,
          });
        }

        await expect(
          release(db, org.finance, releasing(org, packageId)),
        ).resolves.toEqual(STALE);
        await expect(
          release(db, org.finance, releasing(org, rival)),
        ).resolves.toEqual(STALE);
        await expect(
          prepare(db, org.finance, preparing(org, [first.amountId])),
        ).resolves.toEqual(STALE);

        await expect(
          reimbursementOf(db, org.finance, first.amountId),
        ).resolves.toMatchObject({
          section: "waiting",
          stage: "waiting",
          owedMinor: 13_742,
          coveredMinor: 0,
          handoff: {
            packageId,
            number: 1,
            handedTo: "Payroll office",
            method: "sent_file",
            handedOn: org.today,
            reference: "Batch 7",
          },
        });
        await expect(
          ownExpense(db, org.claimant, first.claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: {
              reimbursement: { stage: "waiting", coveredMinor: 0 },
            },
          },
        });
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          2, 3, 1, 2, 0, 0,
        ]);
        expect((await packages(db, org.finance)).packages).toEqual([]);
      });
    });

    it("AL-1214: one payment covers the amount owed, and nothing else ever says so", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        const before = await storedRows(db, [org.tenant]);

        const body = paying(
          org,
          { [amountId]: 13_742 },
          { reference: "Check 1042" },
        );

        const saved = await record(db, org.finance, body);
        expect(saved).toEqual({ outcome: "applied", recordId: ANY_ID });
        await expect(record(db, org.finance, body)).resolves.toEqual({
          ...saved,
          outcome: "exact_replay",
        });

        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "recorded",
          stage: "recorded",
          owedMinor: 13_742,
          coveredMinor: 13_742,
          overpaidMinor: 0,
          records: [
            {
              kind: "payment",
              amountMinor: 13_742,
              happenedOn: org.today,
              reference: "Check 1042",
              corrected: false,
              kept: [{ amountId, keptMinor: 13_742 }],
            },
          ],
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: {
              owedMinor: 13_742,
              reimbursement: {
                stage: "recorded",
                coveredMinor: 13_742,
                overpaidMinor: 0,
                paidOn: org.today,
              },
            },
          },
        });
        await expect(storedRows(db, [org.tenant])).resolves.toEqual({
          ...before,
          "private.external_payment_occurrences": 1,
          "private.reimbursement_payment_coverage": 1,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 1,
        });
      });
    });

    it("AL-1214: refuses a second payment of the same amount, or keeps it as an overpayment by name", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        const whole = { [amountId]: 13_742 };
        const first = paying(org, whole, { reference: "Check 1042" });
        const firstId = await recorded(db, org.finance, first);

        await expect(
          record(
            db,
            org.finance,
            paying(org, whole, { reference: " check 1042 " }),
          ),
        ).resolves.toEqual(blocked("already_recorded"));
        await expect(
          record(
            db,
            org.finance,
            paying(org, whole, { reference: "Check 1043" }),
          ),
        ).resolves.toEqual({
          ...blocked("more_than_owed"),
          overpaidMinor: 13_742,
        });
        await expect(
          record(
            db,
            org.finance,
            paying(org, whole, { overpaidMinor: 13_741 }),
          ),
        ).resolves.toMatchObject(blocked("more_than_owed"));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded", records: [ANYTHING] });

        await recorded(
          db,
          org.finance,
          paying(org, whole, {
            reference: "Check 1043",
            overpaidMinor: 13_742,
          }),
        );
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "attention",
          stage: "overpaid",
          coveredMinor: 13_742,
          overpaidMinor: 13_742,
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: {
              reimbursement: {
                stage: "overpaid",
                coveredMinor: 13_742,
                overpaidMinor: 13_742,
              },
            },
          },
        });

        await recorded(db, org.finance, returning(org, firstId, whole));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "recorded",
          stage: "recorded",
          coveredMinor: 13_742,
          overpaidMinor: 0,
        });
      });
    });

    it("AL-1214: a payment in part leaves the rest owed, and the rest can be paid once", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        await recorded(db, org.finance, paying(org, { [amountId]: 10_000 }));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "waiting",
          stage: "partly_paid",
          owedMinor: 13_742,
          coveredMinor: 10_000,
          overpaidMinor: 0,
        });

        await expect(
          record(db, org.finance, paying(org, { [amountId]: 3743 })),
        ).resolves.toEqual({ ...blocked("more_than_owed"), overpaidMinor: 1 });
        await expect(
          record(
            db,
            org.finance,
            paying(org, { [amountId]: 3742 }, { overpaidMinor: 1 }),
          ),
        ).resolves.toEqual(STALE);
        await recorded(db, org.finance, paying(org, { [amountId]: 3742 }));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded", coveredMinor: 13_742 });
      });
    });

    it("AL-1214: money that came back is owed again until it is paid again", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        const whole = { [amountId]: 13_742 };
        const paidId = await recorded(db, org.finance, paying(org, whole));
        const back = returning(org, paidId, whole);

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(record(db, org.finance, back)).resolves.toMatchObject({
            outcome,
          });
        }

        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "attention",
          stage: "returned",
          coveredMinor: 0,
          overpaidMinor: 0,
          records: [
            { kind: "payment", kept: [{ amountId, keptMinor: 0 }] },
            { kind: "return", amountMinor: -13_742, kept: null },
          ],
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            decision: { reimbursement: { stage: "returned", coveredMinor: 0 } },
          },
        });

        await expect(
          record(db, org.finance, returning(org, paidId, { [amountId]: 1 })),
        ).resolves.toEqual(blocked("more_than_paid"));

        await recorded(db, org.finance, paying(org, whole));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({
          section: "recorded",
          stage: "recorded",
          coveredMinor: 13_742,
          overpaidMinor: 0,
        });
      });
    });
  },
);
