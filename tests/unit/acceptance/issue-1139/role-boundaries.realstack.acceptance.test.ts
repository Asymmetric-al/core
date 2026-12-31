import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { adding, withdrawing } from "../issue-1133/people-harness";
import { creation } from "../issue-1133/support-assignment-harness";
import { setting, source } from "../issue-1144/support-sources-harness";
import { publish } from "../issue-1153/support-publication-harness";
import { reviewerFor } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  endAssociation,
  loseFinanceRole,
  nameReviewer,
  savePerson,
  supportRoles,
  withdrawAccess,
} from "./support-roles-harness";
import type { SupportRoles } from "./support-roles-harness";
import {
  changedBetween,
  choosing,
  factsOf,
  saveUpdates,
} from "./support-updates-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1139 taking part, access, responsibility and updates are four separate facts",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each<[string, string, (org: SupportRoles) => Promise<void>]>([
      [
        "somebody no longer takes part",
        "takingPart",
        async (org) => {
          await endAssociation(db, org.finance, org.x, org.reader.party);
        },
      ],
      [
        "access is withdrawn",
        "access",
        async (org) => {
          await withdrawAccess(db, org.finance, org.x, org.reader);
        },
      ],
      [
        "access is given to somebody who does not take part",
        "access",
        async (org) => {
          await savePerson(
            db,
            org.finance,
            adding(org.x, org.teammate.worker, { associate: false }),
          );
        },
      ],
      [
        "somebody else reviews expenses",
        "responsibility",
        async (org) => {
          await nameReviewer(
            db,
            { ...org, reviewer: await reviewerFor(db, org) },
            1,
          );
        },
      ],
      [
        "a login gets no more updates",
        "updates",
        async (org) => {
          await saveUpdates(
            db,
            org.finance,
            choosing(org.x, org.reader.assignment),
          );
        },
      ],
    ])("when %s, only that fact changes: %s", async (_, fact, change) => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        await saveUpdates(
          db,
          org.finance,
          choosing(org.y, org.teammate.assignment),
        );
        const before = await factsOf(db, org.tenant);

        await change(org);

        expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual([
          fact,
        ]);
      });
    });

    it.each<[string, (org: SupportRoles) => Promise<FieldAccountCaller>]>([
      [
        "a spouse who takes part and has no access",
        async (org) => await Promise.resolve(org.spouse),
      ],
      [
        "a teammate with access to another account",
        async (org) => await Promise.resolve(org.teammate),
      ],
      ["a former member", async (org) => await Promise.resolve(org.former)],
      [
        "a login whose access was withdrawn and whose updates are still on record",
        async (org) => {
          await saveUpdates(
            db,
            org.finance,
            choosing(org.x, org.reader.assignment),
          );
          await withdrawAccess(db, org.finance, org.x, org.reader);

          return org.reader;
        },
      ],
      [
        "a leader who is still named as expense reviewer and no longer works in finance",
        async (org) => {
          await loseFinanceRole(db, org.reviewer);

          return org.reviewer;
        },
      ],
    ])(
      "answers %s about the account as about one that doesn't exist, and lets them change nothing",
      async (_, choose) => {
        await inTx(db, async () => {
          const org = await supportRoles(db);
          const who = await choose(org);
          await publish(db, org.finance, org.entity, "activity_only");
          const before = await factsOf(db, org.tenant);
          const { service } = fieldAccountsFor(db, who);

          const asked = async (id: string, login: string) => [
            await service.listSupportPeople({ supportAssignmentId: id }),
            await service.readSupportUpdates({ supportAssignmentId: id }),
            await service.saveSupportUpdates(choosing(id, login)),
            await service.saveSupportPerson(adding(id, org.spouse.worker)),
            await service.saveSupportPerson(
              withdrawing(id, login, randomUUID()),
            ),
            await service.setSupportSources(
              setting(org.entity, id, [
                source("missionary", org.reader.worker),
              ]),
            ),
          ];

          const about = await asked(org.x, org.reader.assignment);
          expect(about).toEqual(await asked(randomUUID(), randomUUID()));
          expect(about).toEqual(about.map(() => NOT_FOUND));
          await expect(service.listSupportAssignments({})).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(
            service.createSupportAssignment(creation(org.entity)),
          ).resolves.toEqual(NOT_FOUND);

          await expect(service.listOwnSupportAccounts()).resolves.toMatchObject(
            who === org.teammate
              ? { answer: { accounts: { length: 1 } } }
              : NOT_FOUND,
          );
          expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual(
            [],
          );
        });
      },
    );

    it("gives a request role no row of the account by itself, whoever is signed in", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);

        for (const name of ["anon", "authenticated", "service_role"]) {
          await role(db, null);
          await db.query("SELECT set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ sub: org.reader.user, role: name }),
          ]);
          await role(db, name);

          for (const table of [
            "authz.assignment_support_grants",
            "private.field_accounts",
            "private.field_support_participants",
            "private.field_support_update_choices",
          ]) {
            await expect(
              attempt(db, `SELECT count(*) FROM ${table}`),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }
        }
      });
    });

    it("can list a worker only: a leader on the staff or a spouse without a worker record finds no way in", async () => {
      await inTx(db, async () => {
        const org = await supportRoles(db);
        const leader = await staff(db, org, "mobilizer");
        const before = await factsOf(db, org.tenant);
        const { service } = fieldAccountsFor(db, org.finance);

        for (const id of [leader.assignment, leader.user, org.spouse.party]) {
          await expect(
            service.saveSupportPerson(adding(org.x, id)),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(
          service.saveSupportUpdates(choosing(org.x, leader.assignment)),
        ).resolves.toEqual(NOT_FOUND);
        expect(changedBetween(before, await factsOf(db, org.tenant))).toEqual(
          [],
        );
      });
    });
  },
);
