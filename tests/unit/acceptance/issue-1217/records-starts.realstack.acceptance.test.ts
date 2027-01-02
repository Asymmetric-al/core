import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  adding,
  currentGrantVersion,
  peopleOrg,
  plantAssociation,
  plantEnd,
  withdrawing,
} from "../issue-1133/people-harness";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { giftWithLines } from "../issue-1140/occurrences-harness";
import { setting, source } from "../issue-1144/support-sources-harness";
import {
  chosenOn,
  monthStart,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import {
  decide,
  expense,
  putAway,
  send,
  sentExpense,
  written,
} from "../issue-1184/expense-claim-harness";
import {
  dayIn,
  expenseOrg,
  plantVersion,
} from "../issue-1184/expense-program-harness";
import {
  approvedExpense,
  handedOver,
  longOpenOrg,
  paying,
  prepared,
  recorded,
} from "../issue-1212/claim-payment-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  denied,
  kindOf,
  listOf,
  plantSchedule,
  startsOf,
  statesAfter,
  takingPart,
  timeOf,
  utcMoment,
} from "./records-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1217 what starts the period of a record",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("is putting an expense away or approving it, and the expense stays while money is owed", () =>
      inTx(db, async () => {
        const org = await longOpenOrg(db);
        const { claimant, reviewer } = org;
        const draft = await written(db, claimant, expense(org));
        const away = await written(db, claimant, expense(org));
        await putAway(db, claimant, away, 1);
        const rejected = await written(db, claimant, expense(org));
        await send(db, claimant, rejected, 1);
        const { submissionId } = await sentExpense(db, reviewer, rejected);
        await decide(db, reviewer, submissionId, {
          disposition: "rejected",
          note: "Not ours to pay",
        });
        const owed = await approvedExpense(db, org);
        const paid = await approvedExpense(db, org);
        await handedOver(db, org, [paid.amountId]);
        await recorded(
          db,
          org.finance,
          paying(org, { [paid.amountId]: 13_742 }),
        );

        const approvedAt = async (claimId: string) =>
          await timeOf(
            db,
            "private.approved_expense_snapshots",
            "claim_id",
            claimId,
          );

        await expect(startsOf(db, org, "expense_claim")).resolves.toEqual({
          [draft]: null,
          [rejected]: null,
          [away]: await timeOf(
            db,
            "private.expense_draft_closures",
            "claim_id",
            away,
          ),
          [owed.claimId]: await approvedAt(owed.claimId),
          [paid.claimId]: await approvedAt(paid.claimId),
        });

        await plantSchedule(db, "expense_claim", {
          unit: "day",
          floor: 7,
          lengths: [7],
        });

        await expect(
          statesAfter(db, org, "expense_claim", "8 days"),
        ).resolves.toEqual({
          [draft]: "not_started",
          [rejected]: "not_started",
          [away]: "period_over",
          [owed.claimId]: "kept",
          [paid.claimId]: "period_over",
        });
      }));

    it("is handing a package over, and recording a payment", () =>
      inTx(db, async () => {
        const org = await longOpenOrg(db);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org);
        const waiting = await prepared(db, org, [first.amountId]);
        const handed = await handedOver(db, org, [second.amountId]);

        const payment = await recorded(
          db,
          org.finance,
          paying(org, { [second.amountId]: 13_742 }),
        );

        await expect(
          startsOf(db, org, "reimbursement_package"),
        ).resolves.toEqual({
          [waiting]: null,
          [handed]: await timeOf(
            db,
            "private.reimbursement_execution_claims",
            "package_id",
            handed,
          ),
        });

        await expect(
          startsOf(db, org, "reimbursement_payment"),
        ).resolves.toEqual({
          [payment]: await timeOf(
            db,
            "private.external_payment_occurrences",
            "id",
            payment,
          ),
        });

        const { records } = await listOf(
          db,
          org.finance,
          org.entity,
          "reimbursement_package",
        );

        expect(
          records.map(({ number, currency, labels }) => ({
            number,
            currency,
            labels,
          })),
        ).toEqual([
          { number: 2, currency: "usd", labels: ["Assignment X"] },
          { number: 1, currency: "usd", labels: ["Assignment X"] },
        ]);
      }));

    it("is the next version of a rule, of a link and of a choice of what missionaries see", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { worker } = await takingPart(db, org, org.x);
        const { service } = fieldAccountsFor(db, org.finance);

        for (const saved of [
          await service.setSupportSources(
            setting(org.entity, org.x, [source("missionary", worker)]),
          ),
          await service.setSupportSources(
            setting(org.entity, org.y, [source("missionary", worker, 1)]),
          ),
          await service.savePublication({
            legalEntityId: org.entity,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
          await service.savePublication({
            legalEntityId: org.entity,
            expectedVersion: 1,
            profile: "balance_and_activity",
            commandId: randomUUID(),
          }),
        ]) {
          expect(saved).toMatchObject({ outcome: "applied" });
        }

        await role(db, null);
        await db.query(
          `INSERT INTO private.field_account_default_currencies
         SELECT tenant_id, legal_entity_id, 2, 'eur', effective_from + interval '2 milliseconds',
                confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
           FROM private.field_account_default_currencies WHERE tenant_id = $1`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.field_account_assessment_policies
           (id, tenant_id, legal_entity_id, version, method, effective_from, command_id)
         SELECT gen_random_uuid(), tenant_id, legal_entity_id, 2, method,
                effective_from + interval '3 milliseconds', gen_random_uuid()
           FROM private.field_account_assessment_policies WHERE tenant_id = $1`,
          [org.tenant],
        );

        const { rows } = await db.query<{
          currency: string;
          assessment: string;
        }>(
          `SELECT ${utcMoment("effective_from + interval '2 milliseconds'")} AS currency,
                ${utcMoment("effective_from + interval '3 milliseconds'")} AS assessment
           FROM private.field_account_default_currencies WHERE tenant_id = $1 AND version = 1`,
          [org.tenant],
        );

        await expect(startsOf(db, org, "support_rule")).resolves.toEqual({
          "currency:1": rows[0]?.currency,
          "currency:2": null,
          "assessment:1": rows[0]?.assessment,
          "assessment:2": null,
        });

        await role(db, null);

        const { rows: links } = await db.query<{ id: string; at: string }>(
          `SELECT id, ${utcMoment("recorded_at")} AS at FROM private.field_support_sources
          WHERE tenant_id = $1 ORDER BY version`,
          [org.tenant],
        );

        await expect(startsOf(db, org, "support_source")).resolves.toEqual({
          [readText(links[0]?.id)]: links[1]?.at,
          [readText(links[1]?.id)]: null,
        });

        await role(db, null);

        const { rows: choices } = await db.query<{ at: string }>(
          `SELECT ${utcMoment("effective_at")} AS at FROM private.field_account_publications
          WHERE tenant_id = $1 ORDER BY version`,
          [org.tenant],
        );

        await expect(startsOf(db, org, "support_publication")).resolves.toEqual(
          {
            1: choices[1]?.at,
            2: null,
          },
        );

        const week = { unit: "day", floor: 7, lengths: [7] };
        await plantSchedule(db, "support_rule", week);
        await plantSchedule(db, "support_source", week);
        await plantSchedule(db, "support_publication", week);

        await expect(
          statesAfter(db, org, "support_rule", "8 days"),
        ).resolves.toEqual({
          "currency:1": "kept",
          "currency:2": "not_started",
          "assessment:1": "kept",
          "assessment:2": "not_started",
        });
        await expect(
          statesAfter(db, org, "support_source", "8 days"),
        ).resolves.toEqual({
          [readText(links[0]?.id)]: "kept",
          [readText(links[1]?.id)]: "not_started",
        });
        await expect(
          statesAfter(db, org, "support_publication", "8 days"),
        ).resolves.toEqual({ 1: "period_over", 2: "not_started" });
      }));

    it("is the close of a support cycle, and every closed cycle stays because the next review proves it again", () =>
      inTx(db, async () => {
        const { org, ana, water, cycles } = await startedOrg(db, monthStart(2));
        await cycles.closeNext();
        await cycles.closeNext();

        const later = await supportAccount(db, org, "Opened today", {
          first: false,
        });

        const { rows } = await db.query(
          `SELECT ${utcMoment("closed_at")} AS at FROM private.field_account_closes
            WHERE tenant_id = $1 ORDER BY number`,
          [org.tenant],
        );

        const [first, second] = rows.map(({ at }) => readText(at));

        await expect(startsOf(db, org, "support_cycle")).resolves.toEqual({
          "usd:1": first,
          [`usd:1:${ana.account}`]: first,
          [`usd:1:${water.account}`]: first,
          "usd:2": second,
          [`usd:2:${ana.account}`]: second,
          [`usd:2:${water.account}`]: second,
          "usd:open": null,
          [`usd:open:${ana.account}`]: null,
          [`usd:open:${water.account}`]: null,
          [`usd:open:${later.account}`]: null,
        });

        const { records } = await listOf(
          db,
          org.finance,
          org.entity,
          "support_cycle",
        );

        const shown = Object.fromEntries(
          records.map(({ key, number, currency, labels, recordedAt }) => [
            key,
            { number, currency, labels, recordedAt },
          ]),
        );

        expect(shown).toMatchObject({
          "usd:2": {
            number: 2,
            currency: "usd",
            labels: [],
            recordedAt: second,
          },
          [`usd:1:${ana.account}`]: {
            number: 1,
            currency: "usd",
            labels: ["Ana and Bo"],
            recordedAt: first,
          },
          "usd:open": { number: null, labels: [], recordedAt: second },
          [`usd:open:${water.account}`]: {
            number: null,
            labels: ["Clean water"],
            recordedAt: second,
          },
        });

        await plantSchedule(db, "support_cycle", {
          unit: "day",
          floor: 7,
          lengths: [7],
        });

        const states = await statesAfter(db, org, "support_cycle", "8 days");

        expect(
          Object.entries(states).filter(
            ([key, state]) =>
              state !== (key.includes(":open") ? "not_started" : "kept"),
          ),
        ).toEqual([]);
      }));

    it("is the next choice of how often cycles close, in every Legal Entity with a Field Account", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const without = await addEntity(db, org.tenant);
        await chosenOn(db, org, 1, "biweekly", monthStart(3));
        await chosenOn(db, org, 2, "monthly", monthStart(2));

        const { rows } = await db.query<{ at: string }>(
          `SELECT ${utcMoment("recorded_at")} AS at FROM private.field_account_cadences
            WHERE tenant_id = $1 AND version = 2`,
          [org.tenant],
        );

        await expect(startsOf(db, org, "support_cadence")).resolves.toEqual({
          1: rows[0]?.at,
          2: null,
        });
        await expect(
          answersAfter(db, { ...org, entity: without }, "support_cadence"),
        ).resolves.toEqual({});

        await plantSchedule(db, "support_cadence", {
          unit: "day",
          floor: 7,
          lengths: [7],
        });
        await expect(
          statesAfter(db, org, "support_cadence", "8 days"),
        ).resolves.toEqual({ 1: "kept", 2: "not_started" });
      }));

    it("is the first day of the next expense program in its own time zone, not the day it was saved", () =>
      inTx(db, async () => {
        const org = await expenseOrg(db);
        await plantVersion(
          db,
          org,
          1,
          await dayIn(db, "America/New_York", -30),
          { recorded_at: "2026-02-20T15:00:00Z" },
        );
        const day = await dayIn(db, "America/New_York", 3);
        await plantVersion(db, org, 2, day);

        await expect(startsOf(db, org, "expense_program")).resolves.toEqual({
          1: null,
          2: null,
        });

        const { rows } = await db.query<{ at: Date }>(
          "SELECT ($1::date)::timestamp AT TIME ZONE 'America/New_York' AS at",
          [day],
        );

        await expect(
          answersAfter(db, org, "expense_program", "4 days"),
        ).resolves.toMatchObject({
          1: { started_at: rows[0]?.at },
          2: { started_at: null },
        });
      }));

    it("is the earliest end of an association once it has come, and withdrawing access", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await takingPart(db, org, org.x);

        const span = async (startsAt: string, endsAt: string) =>
          await plantEnd(
            db,
            org,
            org.y,
            await plantAssociation(db, org, org.y, who.party, startsAt),
            endsAt,
          );

        const past = await span("2010-01-01T00:00:00Z", "2012-05-06T07:08:09Z");
        await plantEnd(db, org, org.y, past, "2011-04-05T06:07:08Z");

        const later = await span(
          "2013-01-01T00:00:00Z",
          "2999-01-01T00:00:00Z",
        );

        await expect(
          startsOf(db, org, "support_participant"),
        ).resolves.toMatchObject({
          [past]: "2011-04-05T06:07:08+00:00",
          [later]: null,
        });

        const { service } = fieldAccountsFor(db, org.finance);

        const [[given, neverEnded] = []] = Object.entries(
          await startsOf(db, org, "support_access"),
        );

        expect(neverEnded).toBeNull();
        await expect(
          service.saveSupportPerson(
            withdrawing(
              org.x,
              who.assignment,
              await currentGrantVersion(db, org.x, who.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const withdrawnAt = await timeOf(
          db,
          "authz.assignment_support_grants",
          "membership_id",
          who.assignment,
          "withdrawn_at",
        );

        await expect(startsOf(db, org, "support_access")).resolves.toEqual({
          [given ?? ""]: withdrawnAt,
        });

        const week = { unit: "day", floor: 7, lengths: [7] };
        await plantSchedule(db, "support_participant", week);
        await plantSchedule(db, "support_access", week);
        await expect(
          statesAfter(db, org, "support_participant", "8 days"),
        ).resolves.toMatchObject({ [past]: "kept", [later]: "not_started" });
        await expect(
          statesAfter(db, org, "support_access", "8 days"),
        ).resolves.toEqual({ [given ?? ""]: "period_over" });

        await expect(
          service.saveSupportPerson(
            adding(org.x, who.worker, { associate: false }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const [[givenAgain, started] = []] = Object.entries(
          await startsOf(db, org, "support_access"),
        );

        expect(givenAgain).not.toBe(given);
        expect(started).toBeNull();
      }));

    it("has not come for an assignment, an open cycle or a gift that waits", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM private.field_accounts WHERE tenant_id = $1",
          [org.tenant],
        );

        const [first, second] = rows.map(({ id }) => `usd:open:${id}`);

        await expect(startsOf(db, org, "support_assignment")).resolves.toEqual({
          [org.x]: null,
          [org.y]: null,
        });
        await expect(startsOf(db, org, "support_cycle")).resolves.toEqual({
          "usd:open": null,
          [first ?? ""]: null,
          [second ?? ""]: null,
        });

        const { id: gift } = await giftWithLines(db, org, [5000]);
        await role(db, null);
        await db.query(
          `INSERT INTO private.field_account_gift_work
           (tenant_id, posted_gift_id, reason, first_seen, attempted_at, next_attempt, attempts)
         VALUES ($1, $2, 'no_link', now(), now(), now(), 1)`,
          [org.tenant, gift],
        );
        await plantSchedule(db, "gift_retry");

        await expect(
          kindOf(db, org.finance, "gift_retry"),
        ).resolves.toMatchObject({
          family: "working",
          total: 1,
          states: { not_started: 1 },
          coverage: { not_applicable: 1 },
          withheld: {},
        });
        await expect(
          fieldAccountsFor(db, org.finance).service.readFieldRecordList({
            legalEntityId: org.entity,
            purpose: "gift_retry",
          }),
        ).resolves.toEqual(denied);
      }));
  },
);
