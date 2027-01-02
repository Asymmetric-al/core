import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  flush,
  give,
  startEntities,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import type { CycleOrg } from "../issue-1148/support-cycle-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  check,
  checkAndRepair,
  damage,
  forget,
  missedGift,
  occurrenceOf,
  refusingGifts,
  setCheckpoint,
  unseen,
} from "./integrity-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 shows finance what is wrong", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";
  const time: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

  const read = async (
    who: CycleOrg["finance"],
    page: Json = {},
    context = {},
  ) => {
    await flush(db);

    const result = await fieldAccountsFor(
      db,
      who,
      context,
    ).service.readIntegrityCases(page);

    await role(db, null);

    return result;
  };

  const answerOf = async (who: CycleOrg["finance"], page: Json = {}) => {
    const result = await read(who, page);

    if (result.outcome !== "found") {
      throw new Error(`Nothing was read: ${JSON.stringify(result)}`);
    }

    return result.answer;
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("follows one missing gift from the first check to the proof", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;

      const scope = {
        legalEntityId: org.entity,
        legalEntityName: "Quiet Org Inc.",
        currency: "usd",
        state: "waiting",
        checkedAt: null,
        open: 0,
        more: 0,
      };

      await expect(answerOf(org.finance)).resolves.toEqual({
        scopes: [scope],
        cases: [],
        hasMore: false,
      });

      const { gift } = await missedGift(db, started);
      await check(db, org);
      const [id] = await caseIds(db, org.tenant);

      const found = {
        id,
        version: 1,
        state: "open",
        cause: "gift_not_counted",
        codes: ["gift_missing"],
        repairable: true,
        automatic: true,
        firstDay: "2026-01-07",
        recurrence: 1,
        legalEntityId: org.entity,
        currency: "usd",
        openedAt: time,
        changedAt: time,
        repairedBy: null,
        gift: { giftId: gift, contributionId: null, givenOn: "2026-01-07" },
        cycle: null,
        accounts: { count: 1, labels: ["Ana and Bo"] },
      };

      const checked = { ...scope, state: "checked", checkedAt: time };

      await expect(answerOf(org.finance)).resolves.toEqual({
        scopes: [{ ...checked, open: 1 }],
        cases: [found],
        hasMore: false,
      });

      await expect(
        fieldAccountsFor(db, org.finance).service.repairIntegrityCase({
          caseId: readText(id),
          expectedVersion: 1,
          commandId: randomUUID(),
        }),
      ).resolves.toMatchObject({ outcome: "applied" });

      const repaired = {
        ...found,
        version: 2,
        state: "repaired",
        repairable: false,
        automatic: false,
        repairedBy: "staff",
      };

      await expect(answerOf(org.finance)).resolves.toEqual({
        scopes: [{ ...checked, open: 1 }],
        cases: [repaired],
        hasMore: false,
      });

      await check(db, org);
      await expect(answerOf(org.finance)).resolves.toEqual({
        scopes: [checked],
        cases: [],
        hasMore: false,
      });
      await expect(
        answerOf(org.finance, { list: "cleared" }),
      ).resolves.toMatchObject({
        cases: [{ ...repaired, version: 3, state: "cleared" }],
      });

      await missedGift(db, started, 300, "2026-01-08");
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        repairs: ["applied"],
      });
      await expect(answerOf(org.finance)).resolves.toMatchObject({
        cases: [{ state: "repaired", repairedBy: "asym" }],
      });
    }));

  it("names the cycle, the gift and every account that a wrong record touches", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await cycles.closeNext();
      await damage(
        db,
        `UPDATE private.field_account_close_lines
            SET increase_minor = increase_minor + 1, closing_minor = closing_minor + 1 WHERE tenant_id = $1`,
        [org.tenant],
      );
      await check(db, org);

      const whole = {
        repairable: false,
        automatic: false,
        gift: null,
        accounts: null,
        cycle: { number: 1, startsOn: from, through: "2026-01-31" },
      };

      await expect(answerOf(org.finance)).resolves.toMatchObject({
        cases: [{ cause: "close_differs", ...whole }],
      });

      const second = await give(db, org, ana.fund, 40, "2026-02-05");
      await flush(db);
      await damage(
        db,
        "UPDATE private.field_account_entries SET amount_minor = amount_minor + 1 WHERE occurrence_id = $1 AND side = 'account'",
        [await occurrenceOf(db, second.gift)],
      );
      await check(db, org);

      const { cases } = await answerOf(org.finance);

      expect(cases.map(({ cause }) => cause).toSorted()).toEqual([
        "close_differs",
        "occurrence_differs",
      ]);
      expect(
        cases.find(({ cause }) => cause === "occurrence_differs"),
      ).toMatchObject({
        repairable: false,
        cycle: null,
        gift: { giftId: second.gift, givenOn: "2026-02-05" },
        accounts: { count: 1, labels: ["Ana and Bo"] },
      });
    }));

  it("offers no repair while the opening balance is in doubt", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      await missedGift(db, started);
      await startEntities(db, [
        [org, { from, positions: { [ana.account]: 0, [randomUUID()]: 5 } }],
      ]);
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted", "opening_differs"],
      });
      const { cases } = await answerOf(org.finance);

      expect(
        cases.map(({ repairable, automatic }) => [repairable, automatic]),
      ).toEqual([
        [false, false],
        [false, false],
      ]);
    }));

  it("says that Asym adds a gift by itself only while Asym still will", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;

      const standing = async () =>
        (await answerOf(org.finance)).cases.map(
          ({ codes, repairable, automatic }) => [codes, repairable, automatic],
        );

      const { gift } = await missedGift(db, started);
      await check(db, org);
      await expect(standing()).resolves.toEqual([
        [["gift_missing"], true, true],
      ]);

      await checkAndRepair(db, org);
      await forget(db, gift);
      await checkAndRepair(db, org);
      await expect(standing()).resolves.toEqual([
        [["gift_missing"], true, false],
      ]);

      await refusingGifts(db, () => give(db, org, ana.fund, 300, "2026-01-08"));
      await missedGift(db, started, 500, "2025-12-30");
      await check(db, org);
      await expect(standing()).resolves.toContainEqual([
        ["gift_error"],
        true,
        false,
      ]);
      await expect(standing()).resolves.toContainEqual([
        ["gift_before_start"],
        false,
        false,
      ]);
    }));

  it("says when a check failed or is late, and counts what it doesn't show", () =>
    inTx(db, async () => {
      const { org } = await startedOrg(db, from);
      await check(db, org);

      for (const [set, state] of [
        [
          "error_code = '57014', checked_at = now() - interval '2 days'",
          "failed",
        ],
        [
          "error_code = NULL, checked_at = now() - interval '23 hours'",
          "checked",
        ],
        [`checked_at = now() - interval '1 day', more = '{"a": 3}'`, "late"],
      ] as const) {
        await setCheckpoint(db, org.tenant, set);
        await expect(answerOf(org.finance)).resolves.toMatchObject({
          scopes: [{ state }],
        });
      }

      await expect(answerOf(org.finance)).resolves.toMatchObject({
        scopes: [{ open: 0, more: 3 }],
      });
      await setCheckpoint(
        db,
        org.tenant,
        `more = '{"gift_not_counted": 12, "occurrence_differs": 5}'`,
      );
      await expect(answerOf(org.finance)).resolves.toMatchObject({
        scopes: [{ more: 17 }],
      });
    }));

  it("lists the newest first, by fifty, and only the Legal Entities somebody holds", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      const whole = await staff(db, org, "finance");
      await grantAllEntities(db, whole);

      const north = await supportAccount(
        db,
        { ...other, finance: whole },
        "North",
        { openedOn: from },
      );

      await startEntities(db, [
        [org, { from }],
        [other, { from }],
      ]);

      for (let made = 0; made < 51; made += 1) {
        await missedGift(db, started, 100 + made);
      }

      await check(db, org);
      await unseen(db, () => give(db, other, north.fund, 900, "2026-01-09"));
      await check(db, other);

      const mine = await answerOf(org.finance);
      const theirs = await answerOf(whole);

      expect(mine.scopes).toMatchObject([
        { legalEntityId: org.entity, open: 51 },
      ]);
      expect(theirs.scopes).toMatchObject([
        { legalEntityId: org.entity, open: 51 },
        { legalEntityId: other.entity, open: 1 },
      ]);
      expect(theirs.cases[0]).toMatchObject({
        legalEntityId: other.entity,
        accounts: { labels: ["North"] },
      });

      expect([mine.cases.length, mine.hasMore]).toEqual([50, true]);
      const last = readText(mine.cases.at(-1)?.id);

      const rest = await answerOf(org.finance, { before: last });

      expect([rest.cases.length, rest.hasMore]).toEqual([1, false]);

      const all = [...mine.cases, ...rest.cases];

      expect(new Set(all.map(({ id }) => id)).size).toBe(51);

      const opened = all.map(({ openedAt }) => openedAt);

      expect(opened).toEqual(opened.toSorted().toReversed());

      const newest = readText(theirs.cases[0]?.id);

      await expect(read(org.finance, { before: newest })).resolves.toEqual(
        NOT_FOUND,
      );
      await expect(answerOf(whole, { before: newest })).resolves.toMatchObject({
        hasMore: true,
      });
    }));

  it("says the same nothing to everybody without the right, and to a page that isn't there", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      const elsewhere = await oneEntityTenant(db);
      const developer = await staff(db, org, "development");
      await missedGift(db, started);
      await check(db, org);
      await addEntity(db, org.tenant);
      const newcomer = await staff(db, org, "finance");

      for (const who of [developer, newcomer]) {
        await expect(read(who)).resolves.toEqual(NOT_FOUND);
      }

      await expect(
        read(elsewhere.finance, {}, { tenantId: org.tenant }),
      ).resolves.toEqual(NOT_FOUND);
      await expect(read(elsewhere.finance)).resolves.toEqual({
        outcome: "found",
        answer: { scopes: [], cases: [], hasMore: false },
      });

      for (const page of [
        { before: randomUUID() },
        { before: "1; DROP TABLE tenants" },
        { list: "all" },
        { tenantId: org.tenant },
      ]) {
        await expect(read(org.finance, page)).resolves.toEqual(NOT_FOUND);
      }

      for (const take of [
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
      ]) {
        await db.query("SAVEPOINT held");
        await db.query(take, [org.finance.assignment]);
        await expect(read(org.finance)).resolves.toEqual(NOT_FOUND);
        await db.query("ROLLBACK TO SAVEPOINT held; RELEASE SAVEPOINT held");
      }

      await expect(answerOf(org.finance)).resolves.toMatchObject({
        cases: [{ cause: "gift_not_counted" }],
      });
    }));
});
