import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  adding,
  linkLogin,
  missionary,
  supportAssignment,
  currentGrantVersion,
  withdrawing,
} from "../issue-1133/people-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ZONE,
  claimAudits,
  claimOrg,
  claimRows,
  claimantFor,
  expense,
  ownExpense,
  ownExpenses,
  putAway,
  send,
  sentExpenses,
  write,
  written,
} from "./expense-claim-harness";
import {
  dayIn,
  expenseOrg,
  named,
  plantVersion,
  reviewerFor,
  save,
  setZone,
  turningOff,
  turningOn,
} from "./expense-program-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const STALE = { outcome: "stale" };

const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: one ordinary expense, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("takes 137.42 from the claimant to the reviewer, keeps every fact, and moves nothing else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const before = await storedRows(db, [org.tenant]);
        const command = expense(org);
        const saved = await write(db, org.claimant, command);

        if (saved.outcome !== "applied") {
          throw new Error(saved.outcome);
        }

        const { claimId } = saved;
        expect(saved).toEqual({ outcome: "applied", claimId, version: 1 });

        await expect(ownExpense(db, org.claimant, claimId)).resolves.toEqual({
          claimId,
          version: 1,
          supportAssignmentId: org.x,
          label: "Assignment X",
          legalEntityId: org.entity,
          legalEntityName: "Quiet Org Inc.",
          incurredOn: org.today,
          merchant: "Corner Hardware",
          businessPurpose: "Tools for the clinic roof",
          currency: "usd",
          exponent: 2,
          amountMinor: 13_742,
          cardLimitMinor: null,
          dayIsCovered: true,
          sent: null,
        });
        await expect(sentExpenses(db, org.reviewer)).resolves.toMatchObject({
          expenses: [],
          hasMore: false,
        });

        const sent = await send(db, org.claimant, claimId, 1);
        expect(sent).toEqual({ outcome: "applied", claimId, version: 1 });
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({ version: 1, sent: { version: 1 } });

        const { expenses } = await sentExpenses(db, org.reviewer);
        expect(expenses).toHaveLength(1);
        expect(expenses[0]).toMatchObject({
          claimId,
          version: 1,
          claimant: "Rest1 worker",
          legalEntityName: "Quiet Org Inc.",
          label: "Assignment X",
          incurredOn: org.today,
          merchant: "Corner Hardware",
          businessPurpose: "Tools for the clinic roof",
          currency: "usd",
          exponent: 2,
          amountMinor: 13_742,
          relationship: "unresolved",
          replacesEarlier: false,
          changedSince: false,
          reviewer: { isYou: true, name: "Name not set", canReview: true },
        });

        await role(db, null);

        const { rows } = await db.query(
          `SELECT c.claimant_party_id, c.recorded_by, v.version::int, v.amount_minor::int, v.paid_by, v.relationship,
                  i.item, i.support_assignment_id, i.amount_minor::int AS item_minor,
                  s.version::int AS sent_version, s.policy_version::int, s.route_version::int, s.reviewer_assignment_id
             FROM private.expense_claims AS c
             JOIN private.expense_claim_versions AS v ON v.claim_id = c.id
             JOIN private.expense_claim_items AS i ON i.claim_id = v.claim_id AND i.version = v.version
             JOIN private.expense_submissions AS s ON s.claim_id = v.claim_id AND s.version = v.version
            WHERE c.tenant_id = $1`,
          [org.tenant],
        );

        expect(rows).toEqual([
          {
            claimant_party_id: org.claimant.party,
            recorded_by: org.claimant.user,
            version: 1,
            amount_minor: 13_742,
            paid_by: "claimant",
            relationship: "unresolved",
            item: 1,
            support_assignment_id: org.x,
            item_minor: 13_742,
            sent_version: 1,
            policy_version: 1,
            route_version: 1,
            reviewer_assignment_id: org.reviewer.assignment,
          },
        ]);

        const after = await storedRows(db, [org.tenant]);
        expect(after).toEqual({
          ...before,
          "private.expense_claims": 1,
          "private.expense_claim_versions": 1,
          "private.expense_claim_items": 1,
          "private.expense_submissions": 1,
          "public.audit_logs": (before["public.audit_logs"] ?? 0) + 2,
        });
      });
    });

    it("writes audit rows of identities alone, never what was bought or why", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const command = expense(org);
        const claimId = await written(db, org.claimant, command);
        await send(db, org.claimant, claimId, 1);
        const draft = await written(db, org.claimant, expense(org));
        await putAway(db, org.claimant, draft, 1);

        const audits = await claimAudits(db, org.tenant);
        expect(
          audits
            .map(
              ({ action, resource_id: id }) =>
                `${String(action)} ${String(id)}`,
            )
            .toSorted(),
        ).toEqual(
          [
            `expense_claim_saved ${claimId}`,
            `expense_claim_sent ${claimId}`,
            `expense_claim_saved ${draft}`,
            `expense_draft_put_away ${draft}`,
          ].toSorted(),
        );

        const kept = new Set(
          audits.flatMap(({ details }) => Object.keys(readRow(details))),
        );

        expect([...kept].toSorted()).toEqual([
          "assignment_id",
          "command_id",
          "correlation_id",
          "legal_entity_id",
          "policy_version",
          "reviewer_assignment_id",
          "route_version",
          "submission_id",
          "support_assignment_id",
          "version",
        ]);
        expect(JSON.stringify(audits)).not.toMatch(
          /hardware|clinic|13742|137\.42/iu,
        );
      });
    });

    it("doesn't exist for a missionary whose organization has no program, on any path", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        const claimant = await claimantFor(db, org);
        const { service } = fieldAccountsFor(db, claimant);
        const body = expense({ x: org.x, today });

        const unknown = await service.saveOwnExpense({
          ...body,
          supportAssignmentId: randomUUID(),
        });

        expect(unknown).toEqual(NOT_FOUND);
        await expect(service.saveOwnExpense(body)).resolves.toEqual(unknown);
        await expect(service.listOwnExpenses({})).resolves.toEqual(unknown);
        await expect(service.listOwnExpenses({}, "entry")).resolves.toEqual(
          unknown,
        );
        await expect(send(db, claimant, randomUUID(), 1)).resolves.toEqual(
          unknown,
        );
        await expect(
          fieldAccountsFor(db, org.reviewer).service.listSubmittedExpenses({}),
        ).resolves.toEqual(NOT_FOUND);

        await plantVersion(db, org, 1, await dayIn(db, ZONE, 3));
        await expect(service.listOwnExpenses({}, "entry")).resolves.toEqual(
          unknown,
        );
        await expect(service.saveOwnExpense(body)).resolves.toEqual(unknown);
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          0, 0, 0, 0, 0,
        ]);
        await expect(claimAudits(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("keeps what was written readable after the program is turned off, and takes nothing new", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const sent = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, sent, 1);
        const draft = await written(db, org.claimant, expense(org));
        const other = await claimantFor(db, org);
        await save(db, org.finance, turningOff(org, 1));

        await expect(write(db, org.claimant, expense(org))).resolves.toEqual(
          blocked("expenses_are_off"),
        );
        await expect(send(db, org.claimant, draft, 1)).resolves.toEqual(
          blocked("expenses_are_off"),
        );
        const { choices, expenses } = await ownExpenses(db, org.claimant);
        expect(choices).toEqual([]);
        expect(expenses.map(({ claimId }) => claimId)).toEqual([draft, sent]);
        await expect(
          ownExpenses(db, org.claimant, sent),
        ).resolves.toMatchObject({
          choices: [],
          expenses: [],
          hasMore: false,
        });
        await expect(sentExpenses(db, org.reviewer)).resolves.toMatchObject({
          expenses: [{ claimId: sent }],
        });

        const { service } = fieldAccountsFor(db, other);
        await expect(
          service.listOwnExpenses({ before: draft }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          service.listOwnExpenses({ before: draft }, "legacy"),
        ).resolves.toEqual(NOT_FOUND);
        await expect(service.listOwnExpenses({}, "entry")).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(service.saveOwnExpense(expense(org))).resolves.toEqual(
          NOT_FOUND,
        );

        await expect(putAway(db, org.claimant, draft, 1)).resolves.toEqual({
          outcome: "applied",
          claimId: draft,
          version: 1,
        });
      });
    });

    it.each(["Etc/GMT+12", "Pacific/Kiritimati"])(
      "counts days in %s, where the legal entity is, and not in UTC",
      async (zone) => {
        await inTx(db, async () => {
          const org = await claimOrg(db, zone);
          const yesterday = await dayIn(db, zone, -1);
          const tomorrow = await dayIn(db, zone, 1);

          await expect(ownExpenses(db, org.claimant)).resolves.toMatchObject({
            choices: [
              {
                supportAssignmentId: org.x,
                currency: "usd",
                exponent: 2,
                today: org.today,
              },
            ],
          });
          await expect(
            write(db, org.claimant, expense(org, { incurredOn: tomorrow })),
          ).resolves.toEqual(blocked("day_is_ahead"));

          const early = await written(
            db,
            org.claimant,
            expense(org, { incurredOn: yesterday }),
          );

          await expect(
            ownExpense(db, org.claimant, early),
          ).resolves.toMatchObject({ dayIsCovered: false });
          await expect(send(db, org.claimant, early, 1)).resolves.toEqual(
            blocked("day_is_not_covered"),
          );
          await expect(
            write(
              db,
              org.claimant,
              expense(org, { claimId: early, expectedVersion: 1 }),
            ),
          ).resolves.toMatchObject({ outcome: "applied", version: 2 });
          await expect(send(db, org.claimant, early, 2)).resolves.toMatchObject(
            { outcome: "applied" },
          );
        });
      },
    );

    it("takes the rules of the day of the expense and the reviewer of the day it is sent", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const next = await reviewerFor(db, org);
        const today = await dayIn(db, ZONE);
        const yesterday = await dayIn(db, ZONE, -1);
        await plantVersion(db, org, 1, "2026-03-01", {
          recorded_at: "2026-02-20T15:00:00Z",
        });
        await plantVersion(db, org, 2, today, { reviewer: next.assignment });
        const claimant = await claimantFor(db, org);

        const claimId = await written(
          db,
          claimant,
          expense({ x: org.x, today }, { incurredOn: yesterday }),
        );

        await send(db, claimant, claimId, 1);
        await role(db, null);
        await expect(
          db.query(
            `SELECT policy_version::int, route_version::int, reviewer_assignment_id
               FROM private.expense_submissions WHERE claim_id = $1`,
            [claimId],
          ),
        ).resolves.toMatchObject({
          rows: [
            {
              policy_version: 1,
              route_version: 2,
              reviewer_assignment_id: next.assignment,
            },
          ],
        });
        await expect(sentExpenses(db, org.reviewer)).resolves.toMatchObject({
          expenses: [{ reviewer: { isYou: false } }],
        });
        await expect(sentExpenses(db, next)).resolves.toMatchObject({
          expenses: [{ reviewer: { isYou: true } }],
        });
      });
    });

    it("replaces a sent version only by sending a newer one, and refuses an old page", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, claimId, 1);

        const corrected = expense(org, {
          claimId,
          expectedVersion: 1,
          amountMinor: 13_724,
        });

        await expect(write(db, org.claimant, corrected)).resolves.toEqual({
          outcome: "applied",
          claimId,
          version: 2,
        });
        await expect(
          write(db, org.claimant, { ...corrected, commandId: randomUUID() }),
        ).resolves.toEqual(STALE);
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({
          version: 2,
          amountMinor: 13_724,
          sent: { version: 1 },
        });
        await expect(sentExpenses(db, org.reviewer)).resolves.toMatchObject({
          expenses: [
            {
              claimId,
              version: 1,
              amountMinor: 13_742,
              changedSince: true,
              replacesEarlier: false,
            },
          ],
        });

        await expect(send(db, org.claimant, claimId, 3)).resolves.toEqual(
          STALE,
        );
        await expect(send(db, org.claimant, claimId, 2)).resolves.toMatchObject(
          { outcome: "applied", version: 2 },
        );
        const { expenses } = await sentExpenses(db, org.reviewer);
        expect(expenses).toHaveLength(1);
        expect(expenses[0]).toMatchObject({
          version: 2,
          amountMinor: 13_724,
          changedSince: false,
          replacesEarlier: true,
        });
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 2, 2, 2, 0,
        ]);
      });
    });

    it("puts a draft away once, never an expense that was sent, and brings nothing back", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const command = expense(org);
        const draft = await written(db, org.claimant, command);
        const sent = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, sent, 1);

        await expect(putAway(db, org.claimant, sent, 1)).resolves.toEqual(
          blocked("already_sent"),
        );
        await expect(putAway(db, org.claimant, draft, 2)).resolves.toEqual(
          STALE,
        );

        const commandId = randomUUID();

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(
            putAway(db, org.claimant, draft, 1, { commandId }),
          ).resolves.toEqual({ outcome, claimId: draft, version: 1 });
        }

        await expect(
          putAway(db, org.claimant, draft, 1),
        ).resolves.toMatchObject({ outcome: "exact_replay" });
        await expect(
          putAway(db, org.claimant, sent, 1, { commandId }),
        ).resolves.toEqual(REUSED);
        await expect(send(db, org.claimant, draft, 1)).resolves.toEqual(STALE);
        await expect(
          write(
            db,
            org.claimant,
            expense(org, { claimId: draft, expectedVersion: 1 }),
          ),
        ).resolves.toEqual(STALE);
        await expect(write(db, org.claimant, command)).resolves.toEqual({
          outcome: "exact_replay",
          claimId: draft,
          version: 1,
        });
        const { expenses } = await ownExpenses(db, org.claimant);
        expect(expenses.map(({ claimId }) => claimId)).toEqual([sent]);
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          2, 2, 2, 1, 1,
        ]);
      });
    });

    it("answers a repeated command with what it did, and refuses it for anything else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const command = expense(org);
        const first = await write(db, org.claimant, command);
        await expect(write(db, org.claimant, command)).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
        });

        for (const changes of [
          { amountMinor: 13_743 },
          { merchant: "Another shop" },
          { businessPurpose: "Something else" },
          { incurredOn: await dayIn(db, ZONE, -1) },
        ]) {
          await expect(
            write(db, org.claimant, { ...command, ...changes }),
          ).resolves.toEqual(REUSED);
        }

        const other = await claimantFor(db, org);
        const stored = await storedRows(db, [org.tenant]);
        await expect(write(db, other, command)).resolves.toEqual(NOT_FOUND);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);

        const claimId = await written(db, org.claimant, expense(org));
        const commandId = randomUUID();
        const sent = await send(db, org.claimant, claimId, 1, { commandId });
        await expect(
          send(db, org.claimant, claimId, 1, { commandId }),
        ).resolves.toEqual({ ...sent, outcome: "exact_replay" });
        await expect(send(db, org.claimant, claimId, 1)).resolves.toEqual({
          ...sent,
          outcome: "exact_replay",
        });

        const second = await written(db, org.claimant, expense(org));
        await expect(
          send(db, org.claimant, second, 1, { commandId }),
        ).resolves.toEqual(REUSED);
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          3, 3, 3, 1, 0,
        ]);
      });
    });

    it("can’t move an expense away from work the claimant can’t open any more, nor to another legal entity", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const people = fieldAccountsFor(db, org.finance).service;
        const y = await supportAssignment(db, org, "Assignment Y");
        const elsewhere = { ...org, entity: await addEntity(db, org.tenant) };
        await setZone(db, elsewhere.entity, ZONE);
        await grantAllEntities(db, org.finance);
        const z = await supportAssignment(db, elsewhere, "Assignment Z");
        await expect(
          save(db, org.finance, turningOn(elsewhere, org.today)),
        ).resolves.toMatchObject({ outcome: "applied" });

        for (const work of [y, z]) {
          await expect(
            people.saveSupportPerson(adding(work, org.claimant.worker)),
          ).resolves.toMatchObject({ outcome: "applied" });
        }

        const claimId = await written(db, org.claimant, expense(org));
        await expect(
          write(db, org.claimant, expense({ ...org, x: z })),
        ).resolves.toMatchObject({ outcome: "applied" });

        const moved = async (supportAssignmentId: string, version: number) =>
          await write(
            db,
            org.claimant,
            expense(org, {
              claimId,
              expectedVersion: version,
              supportAssignmentId,
            }),
          );

        await expect(moved(z, 1)).resolves.toEqual(NOT_FOUND);
        await db.query("SAVEPOINT withdrawn");
        await people.saveSupportPerson(
          withdrawing(
            org.x,
            org.claimant.assignment,
            await currentGrantVersion(db, org.x, org.claimant.assignment),
          ),
        );
        await expect(moved(y, 1)).resolves.toEqual(NOT_FOUND);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT withdrawn");
        await expect(moved(y, 1)).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
      });
    });

    it("never sends an expense to the person who claims it, however many logins they have", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        await linkLogin(db, org.tenant, org.reviewer.user, org.claimant.party);

        await expect(send(db, org.claimant, claimId, 1)).resolves.toEqual(
          blocked("nobody_can_review"),
        );
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 0, 0,
        ]);
        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({ sent: null });
      });
    });

    it("says who was asked after that person left, and sends the next one to the new reviewer", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await named(db, org.reviewer.user, "Rita Reviewer");
        const first = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, first, 1);
        const second = await written(db, org.claimant, expense(org));
        const next = await reviewerFor(db, org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        await expect(send(db, org.claimant, second, 1)).resolves.toEqual(
          blocked("nobody_can_review"),
        );
        await save(
          db,
          org.finance,
          turningOn(org, org.today, {
            expectedVersion: 1,
            reviewerId: next.assignment,
          }),
        );
        await expect(send(db, org.claimant, second, 1)).resolves.toMatchObject({
          outcome: "applied",
        });

        const { expenses } = await sentExpenses(db, next);
        expect(
          expenses.map(({ claimId, reviewer }) => [claimId, reviewer]),
        ).toEqual([
          [second, { isYou: true, name: "Name not set", canReview: true }],
          [first, { isYou: false, name: "Rita Reviewer", canReview: false }],
        ]);
      });
    });

    it("shows a protected worker by their public name only", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const secret = await missionary(db, org, "restricted");
        const people = fieldAccountsFor(db, org.finance).service;
        await people.saveSupportPerson({
          action: "add",
          supportAssignmentId: org.x,
          workerId: secret.worker,
          associate: true,
          giveAccess: true,
          commandId: randomUUID(),
        });
        const claimId = await written(db, secret, expense(org));
        await send(db, secret, claimId, 1);
        const sent = await sentExpenses(db, org.reviewer);
        expect(sent.expenses).toMatchObject([
          { claimId, claimant: "Field partner" },
        ]);
        expect(JSON.stringify(sent)).not.toContain("Rest1 worker");
      });
    });

    it("shows each reviewer the legal entities they may see, and no other", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, claimId, 1);
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [elsewhere.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, elsewhere.assignment, second],
        );

        await expect(
          fieldAccountsFor(db, elsewhere).service.listSubmittedExpenses({}),
        ).resolves.toEqual(NOT_FOUND);
        await expect(sentExpenses(db, org.finance)).resolves.toMatchObject({
          expenses: [{ claimId, reviewer: { isYou: false } }],
        });
      });
    });

    it("takes the program's currency only, and never converts", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await expect(
          write(db, org.claimant, expense(org, { currency: "eur" })),
        ).resolves.toEqual(blocked("other_currency"));

        const claimId = await written(db, org.claimant, expense(org));
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await plantVersion(db, org, 2, org.today, { currency: "jpy" });
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(send(db, org.claimant, claimId, 1)).resolves.toEqual(
          blocked("other_currency"),
        );
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 0, 0,
        ]);
      });
    });
  },
);
