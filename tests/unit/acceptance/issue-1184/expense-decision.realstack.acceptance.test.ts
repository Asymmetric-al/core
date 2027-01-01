import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  callFieldAccounts,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  ending,
  linkLogin,
  currentGrantVersion,
  withdrawing,
} from "../issue-1133/people-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  OWN_LOGINS,
  claimOrg,
  claimantFor,
  decide,
  decisionRows,
  expense,
  linkDonorLogin,
  ownExpense,
  ownExpenses,
  putAway,
  send,
  sentExpense,
  sentExpenses,
  waitingExpense,
  write,
} from "./expense-claim-harness";
import {
  named,
  reviewerFor,
  save,
  turningOff,
} from "./expense-program-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const STALE = { outcome: "stale" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

const WHY = "Please send the shop's name as it is on the receipt.";

const asking = { disposition: "needs_information", note: WHY };

const declining = { disposition: "rejected", note: "Bought for the home." };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1192: the reviewer decides about an expense, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("approves 137.42 once, owes the claimant 137.42 once, and moves nothing else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);
        const before = await storedRows(db, [org.tenant]);

        await expect(decide(db, org.reviewer, submissionId)).resolves.toEqual({
          outcome: "applied",
          claimId,
          version: 1,
          disposition: "approved",
        });

        const approved = {
          disposition: "approved",
          note: null,
          owedMinor: 13_742,
        };

        await expect(
          sentExpense(db, org.reviewer, claimId),
        ).resolves.toMatchObject({ decision: approved });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({ sent: { version: 1, decision: approved } });

        await role(db, null);

        const { rows } = await db.query(
          `SELECT d.version::int, d.item, d.disposition, d.recorded_by, d.recorded_by_assignment_id,
                  s.version::int AS approved_version, s.currency, s.amount_minor::int, s.recorded_by AS approved_by,
                  o.currency AS owed_currency, o.amount_minor::int AS owed_minor, o.legal_entity_id
             FROM private.expense_decisions AS d
             JOIN private.approved_expense_snapshots AS s ON s.claim_id = d.claim_id
             JOIN private.reimbursement_obligations AS o ON o.approved_snapshot_id = s.id
            WHERE d.tenant_id = $1`,
          [org.tenant],
        );

        expect(rows).toEqual([
          {
            version: 1,
            item: 1,
            disposition: "approved",
            recorded_by: org.reviewer.user,
            recorded_by_assignment_id: org.reviewer.assignment,
            approved_version: 1,
            currency: "usd",
            amount_minor: 13_742,
            approved_by: org.reviewer.user,
            owed_currency: "usd",
            owed_minor: 13_742,
            legal_entity_id: org.entity,
          },
        ]);

        await expect(storedRows(db, [org.tenant])).resolves.toEqual({
          ...before,
          "private.expense_decisions": 1,
          "private.approved_expense_snapshots": 1,
          "private.reimbursement_obligations": 1,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 1,
        });
      });
    });

    it("lets nobody change an expense once it is approved, and gives a repeated send or put-away no new effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);
        await decide(db, org.reviewer, submissionId);

        await expect(
          write(
            db,
            org.claimant,
            expense(org, { claimId, expectedVersion: 1 }),
          ),
        ).resolves.toEqual(STALE);
        await expect(send(db, org.claimant, claimId, 1)).resolves.toMatchObject(
          { outcome: "exact_replay", version: 1 },
        );
        await expect(putAway(db, org.claimant, claimId, 1)).resolves.toEqual(
          blocked("already_sent"),
        );

        for (const again of [{}, asking, declining]) {
          await expect(
            decide(db, org.reviewer, submissionId, again),
          ).resolves.toEqual(STALE);
        }

        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 1, 1]);
      });
    });

    it("asks why, takes the corrected expense, and approves that one alone", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);

        const first = await waitingExpense(db, org, {
          merchant: "Hardware",
          amountMinor: 13_724,
        });

        const { claimId } = first;

        await expect(
          decide(db, org.reviewer, first.submissionId, asking),
        ).resolves.toMatchObject({
          outcome: "applied",
          disposition: "needs_information",
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: {
            version: 1,
            decision: {
              disposition: "needs_information",
              note: WHY,
              owedMinor: null,
            },
          },
        });
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 0, 0]);

        await expect(
          write(
            db,
            org.claimant,
            expense(org, { claimId, expectedVersion: 1 }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        await expect(send(db, org.claimant, claimId, 2)).resolves.toMatchObject(
          { outcome: "applied", version: 2 },
        );

        const second = await sentExpense(db, org.reviewer, claimId);
        expect(second).toMatchObject({
          version: 2,
          merchant: "Corner Hardware",
          amountMinor: 13_742,
          replacesEarlier: true,
          decision: null,
        });
        expect(second.submissionId).not.toBe(first.submissionId);

        await expect(
          decide(db, org.reviewer, first.submissionId),
        ).resolves.toEqual(STALE);
        await expect(
          decide(db, org.reviewer, second.submissionId),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: { version: 2, decision: { owedMinor: 13_742 } },
        });
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([2, 1, 1]);
      });
    });

    it("declines with a reason, owes nothing, and leaves the claimant a way to correct it", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);

        await expect(
          decide(db, org.reviewer, submissionId, declining),
        ).resolves.toMatchObject({
          outcome: "applied",
          disposition: "rejected",
        });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          sent: { decision: { ...declining, owedMinor: null } },
        });
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 0, 0]);
        await expect(
          write(
            db,
            org.claimant,
            expense(org, { claimId, expectedVersion: 1 }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
      });
    });

    it.each(OWN_LOGINS)(
      "never lets a person decide about their own expense, linked through %s, or after they left",
      async (_through, link) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const { submissionId } = await waitingExpense(db, org);
          await link(db, org.tenant, org.reviewer.user, org.claimant.party);

          const refused = async () => {
            for (const answer of [{}, asking, declining]) {
              await expect(
                decide(db, org.reviewer, submissionId, answer),
              ).resolves.toEqual(blocked("own_expense"));
            }
          };

          await refused();
          await role(db, null);

          const { rows } = await db.query<{ id: string }>(
            "SELECT id FROM private.field_support_participants WHERE party_id = $1",
            [org.claimant.party],
          );

          await expect(
            fieldAccountsFor(db, org.finance).service.saveSupportPerson(
              ending(org.x, readText(rows[0]?.id)),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
          await refused();
          await expect(sentExpenses(db, org.reviewer)).resolves.toMatchObject({
            expenses: [{ reviewer: { isYou: true, canReview: false } }],
          });
          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            0, 0, 0,
          ]);
        });
      },
    );

    it("keeps back the reviewer's name when the record of their separate donor login is protected", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await waitingExpense(db, org);
        const party = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level) VALUES ($1, $2, 'Real name', 'Quiet reviewer', 'restricted')",
          [party, org.tenant],
        );
        await linkDonorLogin(db, org.tenant, org.reviewer.user, party);
        await expect(sentExpenses(db, org.finance)).resolves.toMatchObject({
          expenses: [{ reviewer: { name: "Quiet reviewer" } }],
        });
      });
    });

    it("asks only a claimant who can answer, and still takes an approval", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);
        const people = fieldAccountsFor(db, org.finance).service;

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM private.field_support_participants WHERE party_id = $1",
          [org.claimant.party],
        );

        for (const gone of [
          async () => await save(db, org.finance, turningOff(org, 1)),
          async () =>
            await people.saveSupportPerson(
              withdrawing(
                org.x,
                org.claimant.assignment,
                await currentGrantVersion(db, org.x, org.claimant.assignment),
              ),
            ),
          async () =>
            await people.saveSupportPerson(
              ending(org.x, readText(rows[0]?.id)),
            ),
        ]) {
          await db.query("SAVEPOINT reachable");
          await expect(gone()).resolves.toMatchObject({ outcome: "applied" });
          await expect(
            decide(db, org.reviewer, submissionId, asking),
          ).resolves.toEqual(blocked("cannot_answer"));
          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            0, 0, 0,
          ]);
          await expect(
            decide(db, org.reviewer, submissionId),
          ).resolves.toMatchObject({ outcome: "applied" });
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT reachable");
        }

        await expect(
          decide(db, org.reviewer, submissionId, asking),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          write(
            db,
            org.claimant,
            expense(org, { claimId, expectedVersion: 1 }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("takes the decision of the person it was sent to, and of nobody else who reviews", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await named(db, org.reviewer.user, "Rita Reviewer");
        const other = await reviewerFor(db, org);
        const { claimId, submissionId } = await waitingExpense(db, org);

        await expect(decide(db, other, submissionId)).resolves.toEqual(
          blocked("sent_to_another"),
        );
        await expect(sentExpense(db, other, claimId)).resolves.toMatchObject({
          reviewer: { isYou: false, name: "Rita Reviewer" },
          decision: null,
        });
        await expect(
          decide(db, org.reviewer, submissionId),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(sentExpense(db, other, claimId)).resolves.toMatchObject({
          decision: { disposition: "approved", owedMinor: 13_742 },
        });
      });
    });

    it("checks at the decision that the reviewer may still review", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { submissionId } = await waitingExpense(db, org);

        const reviewer = async (sql: string) => {
          await role(db, null);
          await db.query("SAVEPOINT changed");
          await db.query(sql, [org.reviewer.assignment]);
          const answer = await decide(db, org.reviewer, submissionId);
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT changed");

          return answer;
        };

        await expect(
          reviewer(
            "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          reviewer(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          ),
        ).resolves.toEqual(NOT_FOUND);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
        await expect(
          decide(db, org.reviewer, submissionId),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("refuses a reviewer who takes part in a support assignment there by now, also without access to it", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { submissionId } = await waitingExpense(db, org);
        const colleague = await claimantFor(db, org);
        await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
          withdrawing(
            org.x,
            colleague.assignment,
            await currentGrantVersion(db, org.x, colleague.assignment),
          ),
        );
        await linkLogin(db, org.tenant, org.reviewer.user, colleague.party);

        await expect(decide(db, org.reviewer, submissionId)).resolves.toEqual(
          blocked("cannot_review"),
        );
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
      });
    });

    it("decides about the newest version alone, also while the change isn't sent yet", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);
        await write(
          db,
          org.claimant,
          expense(org, { claimId, expectedVersion: 1, amountMinor: 13_724 }),
        );

        await expect(decide(db, org.reviewer, submissionId)).resolves.toEqual(
          STALE,
        );
        await expect(sentExpense(db, org.reviewer, claimId)).resolves.toEqual(
          expect.objectContaining({ changedSince: true, decision: null }),
        );
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
      });
    });

    it("AL-1185: keeps a manual correction from 173.42 to 137.42 private until sent and owes 137.42 only once", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const colleague = await claimantFor(db, org);
        const foreign = await claimOrg(db);
        const first = await waitingExpense(db, org, { amountMinor: 17_342 });
        const { claimId } = first;

        const previousSubmission = {
          version: 1,
          amountMinor: 17_342,
          currency: "usd",
          exponent: 2,
        };

        const corrected = {
          version: 2,
          amountMinor: 13_742,
          currency: "usd",
          exponent: 2,
        };

        const checkIsolation = async () => {
          for (const who of [colleague, foreign.claimant]) {
            await expect(ownExpenses(db, who)).resolves.toMatchObject({
              expenses: [],
              hasMore: false,
            });
          }

          await expect(
            sentExpenses(db, foreign.reviewer),
          ).resolves.toMatchObject({
            expenses: [],
            hasMore: false,
          });
          await expect(
            fieldAccountsFor(db, org.claimant).service.listSubmittedExpenses(
              {},
            ),
          ).resolves.toEqual(NOT_FOUND);
        };

        expect.soft(first).toMatchObject({
          ...previousSubmission,
          changedSince: false,
          replacesEarlier: false,
          previousSubmission: null,
          decision: null,
        });

        const finance = await sentExpense(db, org.finance, claimId);
        const before = await storedRows(db, [org.tenant, foreign.tenant]);

        const reviewerRows = async () => {
          const { data } = await callFieldAccounts(
            db,
            org.reviewer,
            "read_submitted_expenses",
            { p_tenant_id: org.tenant, p_before: null },
          );

          const { expenses } = readRow(data);

          if (!Array.isArray(expenses)) {
            throw new TypeError("Expected the submitted expenses");
          }

          return readRows(expenses);
        };

        const [submitted] = await reviewerRows();

        await expect(
          write(
            db,
            org.claimant,
            expense(org, {
              claimId,
              expectedVersion: 1,
              amountMinor: 13_742,
              merchant: "Corner Hardware Supply",
            }),
          ),
        ).resolves.toEqual({ outcome: "applied", claimId, version: 2 });

        const draft = await ownExpense(db, org.claimant, claimId);
        expect.soft(draft).toMatchObject({
          claimId,
          ...corrected,
          merchant: "Corner Hardware Supply",
          sent: {
            ...previousSubmission,
            sentAt: first.sentAt,
            previousSubmission: null,
            decision: null,
          },
        });

        for (const [who, sent] of [
          [org.reviewer, first],
          [org.finance, finance],
        ] as const) {
          const page = await sentExpenses(db, who);
          expect(page.expenses).toEqual([{ ...sent, changedSince: true }]);
          expect(page.hasMore).toBe(false);
        }

        await expect(reviewerRows()).resolves.toEqual([
          { ...submitted, changed_since: true },
        ]);
        await checkIsolation();
        await expect(
          decide(db, org.reviewer, first.submissionId),
        ).resolves.toEqual(STALE);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
        await expect(send(db, org.claimant, claimId, 2)).resolves.toEqual({
          outcome: "applied",
          claimId,
          version: 2,
        });

        const second = await sentExpense(db, org.reviewer, claimId);
        expect(second.submissionId).not.toBe(first.submissionId);
        expect.soft(second).toMatchObject({
          claimId,
          ...corrected,
          merchant: "Corner Hardware Supply",
          changedSince: false,
          replacesEarlier: true,
          previousSubmission,
          decision: null,
        });
        const resubmitted = await ownExpense(db, org.claimant, claimId);
        expect.soft(resubmitted).toMatchObject({
          claimId,
          ...corrected,
          sent: {
            ...corrected,
            sentAt: second.sentAt,
            previousSubmission,
            decision: null,
          },
        });
        await checkIsolation();
        await expect(
          decide(db, org.reviewer, first.submissionId),
        ).resolves.toEqual(STALE);

        const commandId = randomUUID();

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(
            decide(db, org.reviewer, second.submissionId, { commandId }),
          ).resolves.toEqual({
            outcome,
            claimId,
            version: 2,
            disposition: "approved",
          });
        }

        await expect(
          storedRows(db, [org.tenant, foreign.tenant]),
        ).resolves.toEqual({
          ...before,
          "private.expense_claim_versions": 2,
          "private.expense_claim_items": 2,
          "private.expense_submissions": 2,
          "private.expense_decisions": 1,
          "private.approved_expense_snapshots": 1,
          "private.reimbursement_obligations": 1,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 3,
        });

        await role(db, null);

        const { rows } = await db.query(
          `SELECT s.id AS submission_id, v.version::int, v.amount_minor::int,
                  a.recorded_by AS approved_by, o.currency, o.amount_minor::int AS owed_minor
             FROM private.expense_claim_versions AS v
             JOIN private.expense_submissions AS s USING (tenant_id, legal_entity_id, claim_id, version)
             LEFT JOIN private.approved_expense_snapshots AS a USING (tenant_id, legal_entity_id, claim_id, version)
             LEFT JOIN private.reimbursement_obligations AS o ON o.approved_snapshot_id = a.id
            WHERE v.tenant_id = $1 AND v.claim_id = $2
            ORDER BY v.version`,
          [org.tenant, claimId],
        );

        expect(rows).toEqual([
          {
            submission_id: first.submissionId,
            version: 1,
            amount_minor: 17_342,
            approved_by: null,
            currency: null,
            owed_minor: null,
          },
          {
            submission_id: second.submissionId,
            version: 2,
            amount_minor: 13_742,
            approved_by: org.reviewer.user,
            currency: "usd",
            owed_minor: 13_742,
          },
        ]);
      });
    });

    it("AL-1185: compares the two most recent submissions, skipping the private draft between them", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);

        const { claimId } = await waitingExpense(db, org, {
          amountMinor: 18_253,
        });

        const edit = async (expectedVersion: number, amountMinor: number) => {
          const changes = expense(org, {
            claimId,
            expectedVersion,
            amountMinor,
          });

          await expect(write(db, org.claimant, changes)).resolves.toEqual({
            outcome: "applied",
            claimId,
            version: expectedVersion + 1,
          });
        };

        await edit(1, 17_342);
        await expect(send(db, org.claimant, claimId, 2)).resolves.toMatchObject(
          {
            outcome: "applied",
          },
        );
        await edit(2, 15_619);
        await edit(3, 13_742);
        await expect(send(db, org.claimant, claimId, 4)).resolves.toMatchObject(
          {
            outcome: "applied",
          },
        );

        const latest = {
          version: 4,
          amountMinor: 13_742,
          previousSubmission: {
            version: 2,
            amountMinor: 17_342,
            currency: "usd",
            exponent: 2,
          },
        };

        const own = await ownExpense(db, org.claimant, claimId);
        const staffView = await sentExpenses(db, org.finance);
        expect.soft(own?.sent).toMatchObject(latest);
        expect.soft(staffView.expenses).toMatchObject([{ claimId, ...latest }]);
      });
    });

    it("still decides about what was sent after expenses are turned off", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { submissionId } = await waitingExpense(db, org);
        await expect(
          save(db, org.finance, turningOff(org, 1)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          decide(db, org.reviewer, submissionId),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });
  },
);
