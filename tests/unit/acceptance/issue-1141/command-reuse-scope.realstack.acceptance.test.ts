import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { adding } from "../issue-1133/people-harness";
import {
  creation,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { setting, source } from "../issue-1144/support-sources-harness";
import {
  committed,
  decision,
  expense,
  send,
  sentExpense,
  written,
} from "../issue-1184/expense-claim-harness";
import { turningOff } from "../issue-1184/expense-program-harness";
import {
  cardPaid,
  waiting as waitingExpense,
} from "../issue-1195/card-finding-harness";
import {
  approvedExpense,
  handedOver,
  paying,
  prepared,
  preparing,
  releasing,
} from "../issue-1212/claim-payment-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  DENIED,
  REUSED,
  giveEntity,
  loginsOf,
  openForExpenses,
  takeEntity,
  twoEntities,
  twoEntityOrg,
} from "./command-scope-harness";
import type { Place } from "./command-scope-harness";

type Service = ReturnType<typeof fieldAccountsFor>["service"];

type Method =
  | "createSupportAssignment"
  | "saveSupportPerson"
  | "setSupportSources"
  | "saveExpenseProgram"
  | "decideExpense"
  | "disputeExpensePayer"
  | "prepareReimbursementPackage"
  | "releaseReimbursementPackage"
  | "recordReimbursementPayment";

type Ready = (db: Client, at: Place) => Promise<JsonObject>;

const COMMANDS: [string, Method, Ready][] = [
  [
    "creates a support assignment",
    "createSupportAssignment",
    async (_db, at) =>
      creation(at.entity, {
        label: "Harbour team",
        confirmCurrency: false,
        currencyVersion: 1,
      }),
  ],
  [
    "adds a person",
    "saveSupportPerson",
    async (_db, at) => adding(at.x, at.worker, { giveAccess: false }),
  ],
  [
    "sets support sources",
    "setSupportSources",
    async (_db, at) => setting(at.entity, at.x, [source("fund", at.fund)]),
  ],
  [
    "turns expenses off",
    "saveExpenseProgram",
    async (db, at) => turningOff(await openForExpenses(db, at), 1),
  ],
  [
    "decides about an expense",
    "decideExpense",
    async (db, at) => {
      const org = await openForExpenses(db, at);
      const claimId = await written(db, org.claimant, expense(org));
      await send(db, org.claimant, claimId, 1);
      const sent = await sentExpense(db, org.reviewer, claimId);

      return decision(sent.submissionId);
    },
  ],
  [
    "records what the organization's card paid of an expense",
    "disputeExpensePayer",
    async (db, at) => {
      const org = await openForExpenses(db, at);

      return cardPaid(await waitingExpense(db, org), 3601);
    },
  ],
  [
    "prepares a reimbursement package",
    "prepareReimbursementPackage",
    async (db, at) => {
      const org = await openForExpenses(db, at);
      const { amountId } = await approvedExpense(db, org);

      return preparing(org, [amountId]);
    },
  ],
  [
    "hands a reimbursement package over",
    "releaseReimbursementPackage",
    async (db, at) => {
      const org = await openForExpenses(db, at);
      const { amountId } = await approvedExpense(db, org);

      return releasing(org, await prepared(db, org, [amountId]));
    },
  ],
  [
    "records a reimbursement payment",
    "recordReimbursementPayment",
    async (db, at) => {
      const org = await openForExpenses(db, at);
      const { amountId } = await approvedExpense(db, org);
      await handedOver(db, org, [amountId]);

      return paying(org, { [amountId]: 13_742 });
    },
  ],
];

const sending =
  (method: Method) =>
  async (
    db: Client,
    who: FieldAccountCaller,
    body: JsonObject,
    commandId: string,
  ): Promise<{ readonly outcome: string }> => {
    const service: Pick<Service, Method> = fieldAccountsFor(db, who).service;

    return await service[method]({ ...body, commandId });
  };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1141 a used command ID tells only what the caller may still see",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each(COMMANDS)(
      "a command that %s follows the caller's present legal entities, writes nothing when refused, and still answers its own retry",
      async (_label, method, ready) => {
        const run = sending(method);
        await inTx(db, async () => {
          const org = await twoEntityOrg(db);
          const here = await ready(db, org.here);
          const there = await ready(db, org.there);
          const commandId = randomUUID();
          const applied = await run(db, org.finance, here, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });
          const stored = await storedRows(db, [org.tenant]);

          await expect(
            run(db, org.neighbour, there, commandId),
            "the ID was used in a legal entity this person cannot reach",
          ).resolves.toEqual(DENIED);

          await giveEntity(db, org.neighbour, org.here.entity);
          await expect(
            run(db, org.neighbour, there, commandId),
            "the person can now reach the legal entity of the first use",
          ).resolves.toEqual(REUSED);
          await expect(
            run(db, org.neighbour, here, commandId),
            "a colleague's command stays the colleague's",
          ).resolves.toEqual(REUSED);

          await takeEntity(db, org.neighbour, org.here.entity);
          await expect(
            run(db, org.neighbour, there, commandId),
            "the person lost that legal entity again",
          ).resolves.toEqual(DENIED);

          await expect(
            run(db, org.finance, here, commandId),
            "the person who sent it repeats it after a lost answer",
          ).resolves.toEqual({ ...applied, outcome: "exact_replay" });
          await expect(
            run(db, org.finance, there, commandId),
            "the person who sent it changes what it is for",
          ).resolves.toEqual(REUSED);

          await expect(storedRows(db, [org.tenant])).resolves.toEqual({
            ...stored,
            "authz.assignment_legal_entity_grants":
              (stored["authz.assignment_legal_entity_grants"] ?? 0) + 1,
          });

          await expect(
            run(db, org.neighbour, there, randomUUID()),
            "only the ID stood in the way",
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      },
    );

    it.each(COMMANDS)(
      "a command that %s hides the other legal entity from a person who waited for its first use to be saved",
      async (_label, method, ready) => {
        const run = sending(method);
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const { org, here, there } = await committed(db, async () => {
            const both = await twoEntities(db, quiet);

            return {
              org: both,
              here: await ready(db, both.here),
              there: await ready(db, both.there),
            };
          });

          users.push(...(await loginsOf(db, org.tenant)));
          const before = await storedRows(db, [org.tenant]);
          const commandId = randomUUID();

          await expect(
            run(s1, org.finance, here, commandId),
          ).resolves.toMatchObject({ outcome: "applied" });

          const waiting = run(s2, org.neighbour, there, commandId);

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

    it.each(COMMANDS)(
      "a command that %s takes every ID the database can store, and knows it again",
      async (_label, method, ready) => {
        const run = sending(method);
        await inTx(db, async () => {
          const org = await twoEntityOrg(db);
          const here = await ready(db, org.here);
          const commandId = "00000000-0000-0000-0000-000000000001";
          const applied = await run(db, org.finance, here, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });
          await expect(run(db, org.finance, here, commandId)).resolves.toEqual({
            ...applied,
            outcome: "exact_replay",
          });
        });
      },
    );

    it("gives a person command no detail about an ID that another part of Core used", async () => {
      await inTx(db, async () => {
        const org = await twoEntityOrg(db);
        const commandId = randomUUID();
        await role(db, null);
        await db.query(
          `INSERT INTO public.crm_command_logs
             (tenant_id, actor_user_id, action, resource_type, resource_id, status, idempotency_key)
           VALUES ($1, $2, 'crm.note.create', 'note', $3, 'succeeded', $4)`,
          [org.tenant, org.finance.user, org.here.x, commandId],
        );
        const stored = await storedRows(db, [org.tenant]);

        await expect(
          fieldAccountsFor(db, org.finance).service.saveSupportPerson(
            adding(org.here.x, org.here.worker, {
              giveAccess: false,
              commandId,
            }),
          ),
        ).resolves.toEqual(DENIED);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);
      });
    });
  },
);
