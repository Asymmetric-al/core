import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  balances,
  change,
  flush,
  give,
  giveLines,
  link,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import { openEuroAccount } from "../issue-1218/opening-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  checkAndRepair,
  dayLater,
  forget,
  missedGift,
  occurrencesOf,
  refusingGifts,
  repairDue,
  retry,
  unseen,
  without,
} from "./integrity-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1150 finds a gift that is not counted", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const rival = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";
  const right = { outcome: "checked", opened: [], cleared: 0, repairs: [] };

  const found = {
    ...right,
    opened: ["gift_not_counted"],
    repairs: ["applied"],
  };

  const whileHeld = async (
    key: string,
    seed: number,
    run: () => Promise<void>,
  ) => {
    await inTx(rival, async () => {
      await rival.query("SET LOCAL lock_timeout = '5s'");
      await rival.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, $2::bigint))",
        [key, seed],
      );
      await run();
    });
  };

  beforeAll(async () => {
    await db.connect();
    await rival.connect();
  });

  afterAll(async () => {
    await db.end();
    await rival.end();
  });

  it("finds a gift that no list knows, adds it once in a step of its own, and closes the case only after the next check", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water, cycles } = started;
      await give(db, org, ana.fund, 1000, "2026-01-05");
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);

      const missed = await missedGift(db, started);
      const before = { [ana.account]: "1000", [water.account]: "0" };

      await expect(balances(db, org.tenant)).resolves.toEqual(before);

      const first = await check(db, org);
      const [id] = await caseIds(db, org.tenant);

      expect(first).toEqual({
        outcome: "checked",
        complete: true,
        opened: ["gift_not_counted"],
        cleared: 0,
        rebuilt: false,
        repairable: [id],
      });
      await expect(balances(db, org.tenant)).resolves.toEqual(before);
      await expect(repairDue(db, org, readText(id))).resolves.toEqual({
        outcome: "applied",
        version: 2,
      });

      const story = {
        cause: "gift_not_counted",
        subject: missed.gift,
        recurrence: 1,
        accounts: [ana.account],
        day: "2026-01-07",
      };

      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        { ...story, events: ["opened gift_missing", "repaired gift_missing"] },
      ]);
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "1700",
        [water.account]: "0",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);
      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        {
          ...story,
          events: [
            "opened gift_missing",
            "repaired gift_missing",
            "cleared gift_missing",
          ],
        },
      ]);
      await expect(occurrencesOf(db, missed.gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        review: { accountSide: { closing: "1700" } },
      });
    }));

  it("takes back a refund that never arrived, and names only its own day and account", () =>
    inTx(db, async () => {
      const { org, ana, water } = await startedOrg(db, from);

      const { gift, lines } = await giveLines(db, org, "2026-01-05", [
        { fund: ana.fund, amount: 1000 },
        { fund: water.fund, amount: 500 },
      ]);

      await without(
        db,
        "public.posted_gift_entries",
        "posted_gift_entries_field_account",
        () =>
          change(
            db,
            org,
            { gift, line: readText(lines[0]) },
            -400,
            "2026-01-19",
          ),
      );

      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "1000",
        [water.account]: "500",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(found);
      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        {
          cause: "gift_not_counted",
          subject: gift,
          recurrence: 1,
          accounts: [ana.account],
          day: "2026-01-19",
          events: ["opened gift_missing", "repaired gift_missing"],
        },
      ]);
      await expect(balances(db, org.tenant)).resolves.toEqual({
        [ana.account]: "600",
        [water.account]: "500",
      });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-05 ${ana.account} 1000`,
        `gift 2026-01-05 ${water.account} 500`,
        `gift_correction 2026-01-19 ${ana.account} -400`,
      ]);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
    }));

  it("leaves a gift with an error to its own retries, and writes the error once", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);

      const { gift } = await refusingGifts(db, async () => {
        const given = await give(db, org, ana.fund, 700, "2026-01-07");

        await expect(checkAndRepair(db, org)).resolves.toMatchObject({
          ...right,
          opened: ["gift_not_counted"],
        });
        await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);

        return given;
      });

      const story = {
        cause: "gift_not_counted",
        subject: gift,
        recurrence: 1,
        accounts: [ana.account],
        day: "2026-01-07",
      };

      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        { ...story, events: ["opened gift_error 23514"] },
      ]);
      await expect(retry(db, gift)).resolves.toBe("settled");
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(casesOf(db, org.tenant)).resolves.toEqual([
        {
          ...story,
          events: ["opened gift_error 23514", "cleared gift_error 23514"],
        },
      ]);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
    }));

  it("opens a second case when the same gift goes missing again", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const { gift } = await missedGift(db, started);

      await checkAndRepair(db, org);
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      await forget(db, gift);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(found);
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });

      const events = [
        "opened gift_missing",
        "repaired gift_missing",
        "cleared gift_missing",
      ];

      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { subject: gift, recurrence: 1, events },
        { subject: gift, recurrence: 2, events },
      ]);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
    }));

  it("adds a gift by itself once, and leaves the next try to a person", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      const { gift } = await missedGift(db, started);

      await expect(checkAndRepair(db, org)).resolves.toMatchObject(found);
      await forget(db, gift);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);

      const [id] = await caseIds(db, org.tenant);

      await expect(repairDue(db, org, readText(id))).resolves.toEqual({
        outcome: "blocked",
        reason: "needs_a_person",
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          recurrence: 1,
          events: [
            "opened gift_missing",
            "repaired gift_missing",
            "changed gift_missing",
          ],
        },
      ]);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
    }));

  it("adds nothing when a later refund has brought the gift in already", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const missed = await missedGift(db, started);

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });
      await change(db, org, missed, -200, "2026-01-20");

      const [id] = await caseIds(db, org.tenant);

      const counted = [
        `gift 2026-01-07 ${ana.account} 700`,
        `gift_correction 2026-01-20 ${ana.account} -200`,
      ];

      await flush(db);
      await expect(occurrencesOf(db, missed.gift)).resolves.toEqual(counted);
      await expect(repairDue(db, org, readText(id))).resolves.toEqual({
        outcome: "blocked",
        reason: "gift_counted",
      });
      await expect(occurrencesOf(db, missed.gift)).resolves.toEqual(counted);
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing", "cleared gift_missing"] },
      ]);
    }));

  it("opens no case for a gift that waits or is older than the start", () =>
    inTx(db, async () => {
      const { org, ana } = await startedOrg(db, from);
      const fund = await addFund(db, org, "Linked in between");

      await give(db, org, ana.fund, 500, "2025-12-30");
      await whileHeld(`field_support_source:${fund}`, 0, async () => {
        await give(db, org, fund, 300, "2026-01-08");
        await flush(db);
      });
      await link(db, org, ana.assignment, "fund", fund);
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);
      await expect(casesOf(db, org.tenant)).resolves.toEqual([]);
    }));

  it("adds nothing from before the start that no list knows, and puts it on the list of its owner", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const { gift: late } = await missedGift(db, started, 500, "2025-12-30");

      const { gift: older, lines } = await unseen(db, () =>
        giveLines(
          db,
          org,
          "2025-12-20",
          [{ fund: ana.fund, amount: 900 }],
          "2025-12-20T18:00:00Z",
        ),
      );

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });
      await without(
        db,
        "public.posted_gift_entries",
        "posted_gift_entries_field_account",
        () =>
          change(
            db,
            org,
            { gift: older, line: readText(lines[0]) },
            -200,
            "2026-01-20",
          ),
      );

      const listed = async () => {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT posted_gift_id AS gift, reason FROM private.field_account_gift_work WHERE tenant_id = $1",
          [org.tenant],
        );

        return Object.fromEntries(
          readRows(rows).map(({ gift, reason }) => [readText(gift), reason]),
        );
      };

      await expect(listed()).resolves.toEqual({});
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
        repairs: ["blocked needs_opening", "blocked needs_opening"],
      });
      await expect(listed()).resolves.toEqual({
        [late]: "needs_opening",
        [older]: "needs_opening",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 2,
      });

      const cases = await casesOf(db, org.tenant);

      expect(cases.map(({ subject }) => readText(subject)).toSorted()).toEqual(
        [late, older].toSorted(),
      );

      for (const one of cases) {
        expect(one).toMatchObject({
          accounts: [ana.account],
          events: ["opened gift_before_start", "cleared gift_before_start"],
        });
      }

      await expect(balances(db, org.tenant)).resolves.toMatchObject({
        [ana.account]: "0",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);
    }));

  it("says that it failed, and proves nothing, when a gift is missing for a reason it does not know", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;

      await expect(check(db, org)).resolves.toMatchObject({ complete: true });
      await missedGift(db, started);
      await role(db, null);
      await db.query(`
        ALTER FUNCTION private.field_account_gift_gaps(uuid, uuid, text, timestamptz, text)
          RENAME TO field_account_gift_gaps_right;
        CREATE FUNCTION private.field_account_gift_gaps(
          p_tenant_id uuid, p_legal_entity_id uuid, p_currency text, p_started_at timestamptz, p_zone text)
        RETURNS TABLE (posted_gift_id uuid, reason text, first_day date, pending jsonb)
        LANGUAGE sql STABLE AS $$
          SELECT g.posted_gift_id, 'gift_of_a_later_version', g.first_day, g.pending
            FROM private.field_account_gift_gaps_right($1, $2, $3, $4, $5) AS g $$`);

      const failed = { outcome: "failed", code: "0A000" };

      await expect(check(db, org), "a light check").resolves.toEqual(failed);
      await dayLater(db, org.tenant);
      await expect(check(db, org), "a complete check").resolves.toEqual(failed);
      await expect(casesOf(db, org.tenant)).resolves.toEqual([]);
    }));

  it("does not wait for a gift that someone works on, and ends the case when the gift only waits for its link", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana } = started;
      const { gift } = await missedGift(db, started);

      await whileHeld(gift, 2681, async () => {
        await expect(checkAndRepair(db, org)).resolves.toMatchObject({
          opened: ["gift_not_counted"],
          repairs: ["blocked gift_busy"],
        });
        await expect(checkAndRepair(db, org)).resolves.toMatchObject({
          ...right,
          repairs: ["blocked gift_busy"],
        });
      });
      await db.query(
        `INSERT INTO private.field_account_gift_work
           (tenant_id, posted_gift_id, reason, attempted_at, next_attempt)
         VALUES ($1, $2, 'link_busy', now(), now())`,
        [org.tenant, gift],
      );
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        {
          subject: gift,
          accounts: [ana.account],
          events: ["opened gift_missing", "cleared gift_waiting"],
        },
      ]);
      await expect(retry(db, gift)).resolves.toBe("settled");
      await expect(checkAndRepair(db, org)).resolves.toMatchObject(right);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
    }));

  it("ends the case of a gift that turns out to be older than the start, and never adds it", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org } = started;
      const { gift } = await missedGift(db, started);

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });
      await startEntity(db, org, { from: "2026-01-15" });

      const [id] = await caseIds(db, org.tenant);

      await expect(repairDue(db, org, readText(id))).resolves.toEqual({
        outcome: "blocked",
        reason: "needs_opening",
      });
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        cleared: 1,
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing", "cleared gift_before_start"] },
      ]);
      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
    }));

  it("repairs a dollar case only in dollars when the same Legal Entity has also started in euros", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, water, ana } = started;
      const euro = { ...org, currency: "eur" };

      await openEuroAccount(db, water.account);
      await startEntities(db, [
        [org, { from }],
        [euro, { from }],
      ]);
      const { gift } = await missedGift(db, started);
      await expect(check(db, euro)).resolves.toMatchObject({
        outcome: "checked",
        repairable: [],
      });
      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });
      const [id] = await caseIds(db, org.tenant);
      const caseId = readText(id);

      await expect(repairDue(db, euro, caseId)).resolves.toEqual({
        outcome: "not_found",
      });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([]);
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { events: ["opened gift_missing"] },
      ]);
      await expect(repairDue(db, org, caseId)).resolves.toEqual({
        outcome: "applied",
        version: 2,
      });
      await expect(occurrencesOf(db, gift)).resolves.toEqual([
        `gift 2026-01-07 ${ana.account} 700`,
      ]);
      await expect(check(db, org)).resolves.toMatchObject({ cleared: 1 });
    }));

  it("touches no other Legal Entity and no other organization", () =>
    inTx(db, async () => {
      const mine = await startedOrg(db, from);
      const { org, ana } = mine;
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      await grantAllEntities(db, org.finance);

      const north = await supportAccount(db, other, "North", {
        openedOn: from,
      });

      const stranger = await startedOrg(db, from);
      await startEntities(db, [
        [org, { from }],
        [other, { from }],
        [stranger.org, { from }],
      ]);

      const [here, there, abroad] = await unseen(db, async () => [
        await give(db, org, ana.fund, 700, "2026-01-07"),
        await give(db, other, north.fund, 90, "2026-01-07"),
        await give(db, stranger.org, stranger.ana.fund, 8, "2026-01-07"),
      ]);

      await expect(check(db, org)).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      const [id] = await caseIds(db, org.tenant);

      for (const scope of [other, stranger.org, { ...org, currency: "eur" }]) {
        await expect(
          repairDue(db, scope, readText(id)),
        ).resolves.not.toMatchObject({ outcome: "applied" });
      }

      await expect(occurrencesOf(db, readText(here?.gift))).resolves.toEqual(
        [],
      );
      await expect(checkAndRepair(db, org)).resolves.toMatchObject({
        ...right,
        repairs: ["applied"],
      });
      await expect(casesOf(db, org.tenant)).resolves.toMatchObject([
        { subject: here?.gift, accounts: [ana.account] },
      ]);
      await expect(casesOf(db, stranger.org.tenant)).resolves.toEqual([]);
      await expect(occurrencesOf(db, readText(there?.gift))).resolves.toEqual(
        [],
      );
      await expect(occurrencesOf(db, readText(abroad?.gift))).resolves.toEqual(
        [],
      );
      await expect(checkAndRepair(db, other)).resolves.toMatchObject(found);
      await expect(balances(db, org.tenant)).resolves.toMatchObject({
        [ana.account]: "700",
        [north.account]: "90",
      });
    }));
});
