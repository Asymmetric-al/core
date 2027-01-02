import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  adding,
  supportAssignment,
  currentGrantVersion,
  withdrawing,
} from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  claimOrg,
  claimantFor,
  committed,
  committedClaims,
  expense,
  send,
  write,
  written,
} from "../issue-1184/expense-claim-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { DENIED, REUSED } from "./command-scope-harness";

type Method = "saveOwnExpense" | "sendOwnExpense" | "putAwayOwnExpense";

type Ready = (
  db: Client,
  who: FieldAccountCaller,
  work: { x: string; today: string },
  amountMinor?: number,
) => Promise<JsonObject>;

const savedDraft: Ready = async (db, who, work, amountMinor = 13_742) => ({
  claimId: await written(db, who, expense(work, { amountMinor })),
  expectedVersion: 1,
});

const COMMANDS: [string, Method, Ready][] = [
  [
    "saves an expense",
    "saveOwnExpense",
    async (_db, _who, work, amountMinor = 13_742) =>
      expense(work, { amountMinor }),
  ],
  ["sends an expense", "sendOwnExpense", savedDraft],
  ["puts an expense away", "putAwayOwnExpense", savedDraft],
];

const sending =
  (method: Method) =>
  async (
    db: Client,
    who: FieldAccountCaller,
    body: JsonObject,
    commandId: string,
  ): Promise<{ readonly outcome: string }> =>
    await fieldAccountsFor(db, who).service[method]({ ...body, commandId });

async function workingInTwo(db: Client) {
  const org = await claimOrg(db);
  const y = await supportAssignment(db, org, "Assignment Y");
  const people = fieldAccountsFor(db, org.finance).service;

  const change = async (body: JsonObject) => {
    await expect(people.saveSupportPerson(body)).resolves.toMatchObject({
      outcome: "applied",
    });
  };

  await change(adding(y, org.claimant.worker));

  return {
    ...org,
    y,
    loseX: async () =>
      await change(
        withdrawing(
          org.x,
          org.claimant.assignment,
          await currentGrantVersion(db, org.x, org.claimant.assignment),
        ),
      ),
    regainX: async () =>
      await change(adding(org.x, org.claimant.worker, { associate: false })),
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1141 a used command ID of an own expense answers only who may read that expense now",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each(COMMANDS)(
      "a command that %s, with any ID the database can store, tells a colleague in the same work nothing, writes nothing when refused, and still answers its own retry",
      async (_label, method, ready) => {
        const run = sending(method);
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const colleague = await claimantFor(db, org);
          const mine = await ready(db, org.claimant, org);
          const changed = await ready(db, org.claimant, org, 2500);
          const theirs = await ready(db, colleague, org);
          const commandId = "00000000-0000-0000-0000-000000000001";
          const applied = await run(db, org.claimant, mine, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });
          const stored = await storedRows(db, [org.tenant]);

          for (const body of [theirs, mine]) {
            await expect(
              run(db, colleague, body, commandId),
              "a colleague sends an ID that somebody else's expense used",
            ).resolves.toEqual(DENIED);
          }

          await expect(
            run(db, org.claimant, changed, commandId),
            "the person who sent it changes what it is for",
          ).resolves.toEqual(REUSED);
          await expect(
            run(db, org.claimant, mine, commandId),
            "the person who sent it repeats it after a lost answer",
          ).resolves.toEqual({ ...applied, outcome: "exact_replay" });
          await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);

          await expect(
            run(db, colleague, theirs, randomUUID()),
            "only the ID stood in the way",
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      },
    );

    it.each(COMMANDS)(
      "a command that %s follows the person's present access to the work it was for",
      async (_label, method, ready) => {
        const run = sending(method);
        await inTx(db, async () => {
          const org = await workingInTwo(db);
          const mine = await ready(db, org.claimant, org);
          const inY = { ...org, x: org.y };
          const elsewhere = await ready(db, org.claimant, inY);
          const commandId = randomUUID();
          const applied = await run(db, org.claimant, mine, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });

          await org.loseX();
          const stored = await storedRows(db, [org.tenant]);

          for (const body of [mine, elsewhere]) {
            await expect(
              run(db, org.claimant, body, commandId),
              "the person can't open the work of the first use any more",
            ).resolves.toEqual(DENIED);
          }

          await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);

          await org.regainX();
          await expect(
            run(db, org.claimant, elsewhere, commandId),
          ).resolves.toEqual(REUSED);
          await expect(run(db, org.claimant, mine, commandId)).resolves.toEqual(
            { ...applied, outcome: "exact_replay" },
          );
        });
      },
    );

    it.each(COMMANDS)(
      "a command that %s tells nothing to a colleague who waited for it to be saved",
      async (_label, method, ready) => {
        const run = sending(method);
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);

          const { colleague, mine, theirs } = await committed(db, async () => {
            const other = await claimantFor(db, org);
            users.push(other.user);

            return {
              colleague: other,
              mine: await ready(db, org.claimant, org),
              theirs: await ready(db, other, org),
            };
          });

          const before = await storedRows(db, [org.tenant]);
          const commandId = randomUUID();

          await expect(
            run(s1, org.claimant, mine, commandId),
          ).resolves.toMatchObject({ outcome: "applied" });

          const waiting = run(s2, colleague, theirs, commandId);

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          const once = await storedRows(db, [org.tenant]);
          expect(once).not.toEqual(before);
          await expect(waiting).resolves.toEqual(DENIED);
          await launch(s2, "COMMIT");
          await expect(storedRows(db, [org.tenant])).resolves.toEqual(once);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("gives no receipt for a version that was sent for work the person can't open any more", async () => {
      await inTx(db, async () => {
        const org = await workingInTwo(db);
        const claimId = await written(db, org.claimant, expense(org));
        const commandId = randomUUID();
        const sent = await send(db, org.claimant, claimId, 1, { commandId });
        expect(sent).toMatchObject({ outcome: "applied" });
        await written(
          db,
          org.claimant,
          expense(org, {
            claimId,
            expectedVersion: 1,
            supportAssignmentId: org.y,
          }),
        );

        await org.loseX();
        const stored = await storedRows(db, [org.tenant]);

        for (const id of [commandId, randomUUID()]) {
          await expect(
            send(db, org.claimant, claimId, 1, { commandId: id }),
          ).resolves.toEqual(DENIED);
        }

        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);

        await org.regainX();

        for (const id of [commandId, randomUUID()]) {
          await expect(
            send(db, org.claimant, claimId, 1, { commandId: id }),
          ).resolves.toEqual({ ...sent, outcome: "exact_replay" });
        }
      });
    });

    it("gives no receipt to a login that belongs to another person now", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const colleague = await claimantFor(db, org);
        const command = expense(org);
        const first = await write(db, org.claimant, command);
        expect(first).toMatchObject({ outcome: "applied" });
        await db.query("SAVEPOINT linked");
        await role(db, null);
        await db.query(
          "UPDATE public.account_links SET party_id = $3 WHERE tenant_id = $1 AND user_id = $2",
          [org.tenant, org.claimant.user, colleague.party],
        );
        const stored = await storedRows(db, [org.tenant]);
        await expect(write(db, org.claimant, command)).resolves.toEqual(DENIED);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);

        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT linked");
        await expect(write(db, org.claimant, command)).resolves.toEqual({
          ...first,
          outcome: "exact_replay",
        });
      });
    });
  },
);
