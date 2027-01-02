import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import {
  adding,
  linkLogin,
  missionary,
  plantAssociation,
  plantEnd,
  supportAssignment,
  withdrawing,
} from "../issue-1133/people-harness";
import { publish } from "../issue-1153/support-publication-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  COULD_CLAIM,
  NOT_ELIGIBLE,
  NOT_FOUND,
  REUSED,
  ZONE,
  auditsOf,
  dayIn,
  expenseOrg,
  moveRight,
  named,
  plantVersion,
  reviewerFor,
  save,
  saveArguments,
  setZone,
  setupOf,
  storedVersions,
  turningOff,
  turningOn,
  versionOn,
} from "./expense-program-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: who may set up and review expenses, and where, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each([
      ["expenses.manage_program", { read: false, on: false, off: false }],
      ["expenses.activate_program", { read: true, on: false, off: true }],
      ["expenses.assign_reviewer", { read: true, on: false, off: true }],
      ["expenses.cancel_program", { read: true, on: true, off: false }],
    ] as const)(
      "needs %s for what it covers, also for a repeated command, whoever else holds it",
      async (right, allowed) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          const colleague = await staff(db, org, "development");
          await grantAllEntities(db, colleague);
          const today = await dayIn(db, ZONE);
          const on = turningOn(org, today);
          const off = turningOff(org, 1);
          await save(db, org.finance, on);
          await db.query("SAVEPOINT turned_on");
          await save(db, org.finance, off);
          await moveRight(db, right, "staff_development");
          const { service } = fieldAccountsFor(db, org.finance);

          for (const [command, permitted] of [
            [on, allowed.on],
            [off, allowed.off],
          ] as const) {
            await expect(
              save(db, org.finance, command),
              `repeated ${command.state}`,
            ).resolves.toMatchObject(
              permitted ? { outcome: "exact_replay" } : NOT_FOUND,
            );
            await expect(save(db, colleague, command)).resolves.toEqual(
              NOT_FOUND,
            );
          }

          await expect(service.readExpenseProgram({})).resolves.toMatchObject(
            allowed.read ? { outcome: "found" } : NOT_FOUND,
          );
          await db.query("ROLLBACK TO SAVEPOINT turned_on");
          await moveRight(db, right, "staff_development");
          await expect(
            save(
              db,
              org.finance,
              turningOn(org, await dayIn(db, ZONE, 3), { expectedVersion: 1 }),
            ),
          ).resolves.toMatchObject(
            allowed.on ? { outcome: "applied" } : NOT_FOUND,
          );
          await expect(
            save(db, org.finance, turningOff(org, allowed.on ? 2 : 1)),
          ).resolves.toMatchObject(
            allowed.off ? { outcome: "applied" } : NOT_FOUND,
          );
          await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(
            1 + Number(allowed.on) + Number(allowed.off),
          );
        });
      },
    );

    it.each([false, true])(
      "needs cancellation to replace a pending start, including a reviewer change (running %s)",
      async (running) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          const next = await reviewerFor(db, org);
          const start = await dayIn(db, ZONE, 5);

          if (running) {
            await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));
          }

          const version = running ? 2 : 1;

          const pending = turningOn(org, start, {
            expectedVersion: version - 1,
            reviewerId: next.assignment,
          });

          await expect(save(db, org.finance, pending)).resolves.toMatchObject({
            outcome: "applied",
            version,
          });

          const versions = await storedVersions(db, org.tenant);
          const audits = await auditsOf(db, org.tenant);

          await moveRight(db, "expenses.cancel_program", "staff_development");
          await expect(save(db, org.finance, pending)).resolves.toMatchObject({
            outcome: "exact_replay",
          });

          for (const days of [60, 5, 0]) {
            const replacement = turningOn(org, await dayIn(db, ZONE, days), {
              expectedVersion: version,
            });

            await expect(save(db, org.finance, replacement)).resolves.toEqual(
              NOT_FOUND,
            );
          }

          await expect(storedVersions(db, org.tenant)).resolves.toEqual(
            versions,
          );
          await expect(auditsOf(db, org.tenant)).resolves.toEqual(audits);
          await expect(versionOn(db, org, start)).resolves.toBe(version);
          await expect(setupOf(db, org.finance)).resolves.toMatchObject({
            planned: { startsOn: start, reviewerId: next.assignment },
          });
        });
      },
    );

    it.each([
      ["2026-03-10T03:59:59Z", NOT_FOUND],
      ["2026-03-10T04:00:00Z", { outcome: "exact_replay" }],
    ] as const)(
      "checks cancellation on replay at the original local instant %s",
      async (recordedAt, expected) => {
        await inTx(db, async () => {
          const org = await expenseOrg(db);
          await plantVersion(db, org, 1, "2026-03-10", {
            recorded_at: "2026-02-20T15:00:00Z",
          });
          await plantVersion(db, org, 2, "2026-03-20", {
            recorded_at: recordedAt,
          });

          const versions = await storedVersions(db, org.tenant);

          const repeat = turningOn(org, "2026-03-20", {
            expectedVersion: 1,
            commandId: readText(readRow(versions[1]).command_id),
          });

          await setZone(db, org.entity, "Pacific/Kiritimati");
          await expect(save(db, org.finance, repeat)).resolves.toMatchObject({
            outcome: "exact_replay",
          });
          await moveRight(db, "expenses.cancel_program");
          await expect(save(db, org.finance, repeat)).resolves.toMatchObject(
            expected,
          );

          await expect(storedVersions(db, org.tenant)).resolves.toEqual(
            versions,
          );
          await expect(auditsOf(db, org.tenant)).resolves.toEqual([]);
        });
      },
    );

    it("lends no right from an assignment in another organization", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const elsewhere = await expenseOrg(db);
        const who = await staff(db, org, "development");
        await grantAllEntities(db, who);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
           VALUES ($1, $2, 'staff', 'finance', true)`,
          [who.user, elsewhere.tenant],
        );
        await expect(
          save(db, who, turningOn(org, await dayIn(db, ZONE))),
        ).resolves.toEqual(NOT_FOUND);
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("hides a command ID first used in another legal entity the caller can’t reach", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await setZone(db, second, ZONE);
        await supportAssignment(db, { ...org, entity: second }, "Assignment B");

        const onlyA = await staff(db, org, "finance");
        const reachesB = await reviewerFor(db, org);
        await role(db, null);
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants
             (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, onlyA.assignment, org.entity],
        );

        const today = await dayIn(db, ZONE);
        const sharedCommand = randomUUID();

        await expect(
          save(
            db,
            org.finance,
            turningOn({ ...org, entity: second }, today, {
              commandId: sharedCommand,
            }),
          ),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });

        const onA = turningOn(org, today, { commandId: sharedCommand });

        await expect(save(db, onlyA, onA)).resolves.toEqual(NOT_FOUND);
        await expect(
          save(db, onlyA, turningOn({ ...org, entity: second }, today)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(save(db, reachesB, onA)).resolves.toEqual(REUSED);
        await expect(
          save(db, onlyA, turningOn(org, today)),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
        await expect(storedVersions(db, org.tenant)).resolves.toHaveLength(2);
      });
    });

    it("gives one answer for every person who can't review here, whether they exist or not", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        const today = await dayIn(db, ZONE);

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

        const development = await staff(db, org, "development");
        await grantAllEntities(db, development);
        const left = await reviewerFor(db, org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [left.assignment],
        );
        const who = await missionary(db, org);

        for (const [label, reviewerId] of Object.entries({
          foreign: foreign.reviewer.assignment,
          unknown: randomUUID(),
          elsewhere: elsewhere.assignment,
          development: development.assignment,
          left: left.assignment,
          missionary: who.assignment,
        })) {
          await expect(
            save(db, org.finance, turningOn(org, today, { reviewerId })),
            label,
          ).resolves.toEqual(NOT_ELIGIBLE);
        }

        const { reviewers } = await setupOf(db, org.finance, org.entity);
        expect(
          reviewers.map(({ reviewerId }) => reviewerId).toSorted(),
        ).toEqual([org.finance.assignment, org.reviewer.assignment].toSorted());
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("refuses a reviewer who takes part in work there, with or without access, by the person and not by the login", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await linkLogin(db, org.tenant, org.reviewer.user, who.party);
        const today = await dayIn(db, ZONE);
        const people = fieldAccountsFor(db, org.finance).service;

        const problem = async () =>
          (await setupOf(db, org.finance)).reviewers.find(
            ({ reviewerId }) => reviewerId === org.reviewer.assignment,
          )?.problem;

        await expect(problem()).resolves.toBeNull();
        await people.saveSupportPerson(
          adding(org.x, who.worker, { associate: false }),
        );
        await expect(problem()).resolves.toBeNull();

        await people.saveSupportPerson(
          adding(org.x, who.worker, { giveAccess: false }),
        );
        await expect(problem()).resolves.toBe("reviewer_could_claim");
        await expect(
          save(db, org.finance, turningOn(org, today)),
        ).resolves.toEqual(COULD_CLAIM);
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);

        const listed = await people.listSupportPeople({
          supportAssignmentId: org.x,
        });

        expect.assert(listed.outcome === "found");

        const grant = listed.page.people
          .flatMap((person) => person.access)
          .find(({ membershipId }) => membershipId === who.assignment);

        expect.assert(grant);
        await expect(
          people.saveSupportPerson(
            withdrawing(org.x, who.assignment, grant.grantVersion),
          ),
        ).resolves.toMatchObject({ outcome: "applied", access: "withdrawn" });
        await expect(problem()).resolves.toBe("reviewer_could_claim");

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [who.assignment],
        );
        await expect(problem()).resolves.toBe("reviewer_could_claim");
      });
    });

    it("counts an association that is still to come, and none that has ended or belongs to another legal entity", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await linkLogin(db, org.tenant, org.reviewer.user, who.party);
        await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
          adding(org.x, who.worker, { associate: false }),
        );

        const problem = async (entity: string) => {
          await role(db, null);

          return readRow(
            (
              await db.query(
                "SELECT private.expense_reviewer_problem($1, $2, $3) AS problem",
                [org.tenant, entity, org.reviewer.assignment],
              )
            ).rows[0],
          ).problem;
        };

        await expect(problem(org.entity)).resolves.toBeNull();

        const past = await plantAssociation(
          db,
          org,
          org.x,
          who.party,
          "2020-01-01T08:00:00Z",
        );

        await expect(problem(org.entity)).resolves.toBe("reviewer_could_claim");
        const second = await addEntity(db, org.tenant);
        await expect(problem(second)).resolves.toBeNull();
        await plantEnd(db, org, org.x, past, "2020-02-01T08:00:00Z");
        await expect(problem(org.entity)).resolves.toBeNull();
        await plantAssociation(
          db,
          org,
          org.x,
          who.party,
          "2099-01-01T08:00:00Z",
        );
        await expect(problem(org.entity)).resolves.toBe("reviewer_could_claim");
      });
    });

    it("names a reviewer who is also a protected worker by their public name, and says when one left", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const secret = await missionary(db, org, "restricted");
        await linkLogin(db, org.tenant, org.reviewer.user, secret.party);
        await named(db, org.reviewer.user, "Real Name");
        await named(db, org.finance.user, " ");
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));

        const before = await setupOf(db, org.finance);
        expect(before.reviewers).toEqual([
          {
            reviewerId: org.reviewer.assignment,
            name: "Field partner",
            problem: null,
          },
          {
            reviewerId: org.finance.assignment,
            name: "Name not set",
            problem: null,
          },
        ]);

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        const after = await setupOf(db, org.finance);
        expect(after.current?.reviewerId).toBe(org.reviewer.assignment);
        expect(after.reviewers[0]).toEqual({
          reviewerId: org.reviewer.assignment,
          name: "Field partner",
          problem: "reviewer_not_eligible",
        });
        expect(JSON.stringify(after)).not.toContain("Real Name");
      });
    });

    it("answers for each legal entity alone, and asks which one when there are several", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));

        await expect(
          fieldAccountsFor(db, org.finance).service.readExpenseProgram({}),
        ).resolves.toEqual({
          outcome: "found",
          answer: {
            legalEntities: [
              { id: org.entity, name: "Quiet Org Inc." },
              { id: second, name: "Second Inc." },
            ],
            setup: null,
          },
        });
        await expect(
          setupOf(db, org.finance, org.entity),
        ).resolves.toMatchObject({ version: 1 });
        await expect(setupOf(db, org.finance, second)).resolves.toMatchObject({
          version: 0,
          current: null,
        });
      });
    });

    it("answers a foreign, unknown, withheld or malformed legal entity alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const foreign = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        const second = await addEntity(db, org.tenant);
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, org.finance.assignment, org.entity],
        );
        const { service } = fieldAccountsFor(db, org.finance);

        for (const legalEntityId of [
          foreign.entity,
          randomUUID(),
          second,
          "nothing",
        ]) {
          await expect(
            service.readExpenseProgram({ legalEntityId }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            service.saveExpenseProgram(
              turningOn(org, today, { legalEntityId }),
            ),
          ).resolves.toEqual(NOT_FOUND);
        }

        const across = fieldAccountsFor(db, org.finance, {
          tenantId: foreign.tenant,
        }).service;

        await expect(
          across.readExpenseProgram({ legalEntityId: foreign.entity }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          across.saveExpenseProgram(turningOn(foreign, today)),
        ).resolves.toEqual(NOT_FOUND);

        for (const tenant of [org.tenant, foreign.tenant]) {
          await expect(storedVersions(db, tenant)).resolves.toEqual([]);
          await expect(auditsOf(db, tenant)).resolves.toEqual([]);
        }
      });
    });

    it("is finance staff's alone: not an administrator's, another team's, a missionary's or a donor's", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const today = await dayIn(db, ZONE);
        const administrator = await staff(db, org, "admin");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );

        for (const who of [
          administrator,
          await staff(db, org, "development"),
          await missionary(db, org),
          await signedUp(db, org.tenant, "donor"),
        ]) {
          for (const [name, args] of [
            [
              "read_expense_program",
              { p_tenant_id: org.tenant, p_legal_entity_id: org.entity },
            ],
            ["save_expense_program", saveArguments(org, today)],
          ] as const) {
            await expect(
              callFieldAccounts(db, who, name, args),
            ).resolves.toMatchObject({ error: { code: "42501" } });
          }
        }

        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
    });

    it("gives a missionary the same answer from Core whether the program is off, on or off again", async () => {
      await inTx(db, async () => {
        const org = await expenseOrg(db);
        const who = await missionary(db, org);
        await fieldAccountsFor(db, org.finance).service.saveSupportPerson(
          adding(org.x, who.worker),
        );

        await publish(db, org.finance, org.entity, "activity_only");

        const seen = async () => {
          await role(db, null);

          const { rows } = await db.query(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [who.assignment],
          );

          const own = await fieldAccountsFor(
            db,
            who,
          ).service.listOwnSupportAccounts();

          expect.assert(
            own.outcome === "found" && own.answer.state === "found",
          );

          return JSON.stringify([rows, own.answer.accounts]);
        };

        const off = await seen();
        expect(off).toContain("field_accounts.view_own");
        expect(off).toContain("not_started");
        expect(off.match(/[\w.]*expens[\w.]*/giu)).toEqual([
          "expenses.submit_own",
        ]);
        await save(db, org.finance, turningOn(org, await dayIn(db, ZONE)));
        await expect(seen()).resolves.toBe(off);
        await save(db, org.finance, turningOff(org, 1));
        await expect(seen()).resolves.toBe(off);
      });
    });
  },
);
