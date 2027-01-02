import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { givingKit } from "../issue-3702/openings-harness";
import {
  chargeOf,
  dayIn,
  giftOn,
  pageOf,
  processorFor,
  refundOf,
  refunded,
  secondsOn,
} from "./support-cycle-gifts";
import {
  change,
  changedTables,
  cyclesFor,
  flush,
  frozen,
  give,
  lineRows,
  link,
  monthStart,
  settlementOf,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";

const SIGN_IN = "private.staff_session_proofs";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1145 keeps what was known at a close", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const linked = async () => {
    const org = await effectsKit(db).books({ ready: false, confirmed: false });

    const ana = await supportAccount(db, org, "Ana and Bo", {
      openedOn: month(-2),
    });

    await link(db, org, ana.assignment, "fund", org.fund);

    return { org, ana, cycles: cyclesFor(db, org) };
  };

  const given = async (zone?: string) => {
    const world = await linked();
    await startEntity(db, world.org, { from: month(-2), zone });

    return world;
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("names the contribution and the day of a gift that holds a cycle, so that staff can open it", () =>
    inTx(db, async () => {
      const { org, cycles } = await given();

      const { gift } = await giftOn(db, org, dayIn(-3, 20), [
        { amount: 100, fund: org.fund },
      ]);

      const contributionId = await pageOf(db, gift);

      await expect(cycles.review()).resolves.toMatchObject({
        state: "needs_finance_review",
        holds: [
          {
            code: "gift_before_start",
            count: 1,
            gifts: [{ giftId: gift, contributionId, givenOn: dayIn(-3, 20) }],
          },
        ],
      });
    }));

  it("names the provider's record of each item, and closes on what is missing with a follow-up", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await given();
      const processor = processorFor(db, org);
      const lines = (amount: number) => [{ amount, fund: org.fund }];
      const paid = await giftOn(db, org, dayIn(-2, 5), lines(10_000));
      await giftOn(db, org, dayIn(-2, 10), lines(2500));
      const slow = await giftOn(db, org, dayIn(-2, 27), lines(4000));
      const refund = await refunded(db, org, paid, 1000, dayIn(-2, 12));
      const cash = await give(db, org, org.fund, 300, dayIn(-2, 15));
      await flush(db);
      await change(db, org, cash, -50, dayIn(-2, 16));

      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        review: {
          items: 6,
          accountSide: {
            increase: "16800",
            decrease: "-1050",
            closing: "15750",
          },
          kinds: [
            { kind: "gift", items: 4, increase: "16800", decrease: "0" },
            {
              kind: "gift_correction",
              items: 1,
              increase: "0",
              decrease: "-50",
            },
            {
              kind: "gift_reversal",
              items: 1,
              increase: "0",
              decrease: "-1000",
            },
          ],
          settlement: {
            available: 0,
            pending: 0,
            notSeen: 0,
            notRead: 4,
            noSource: 1,
            notMoney: 1,
          },
          advisories: [],
        },
      });

      const charge = chargeOf(paid, dayIn(-2, 5), 10_000, 320);

      const slowCharge = {
        ...chargeOf(slow, dayIn(-2, 27), 4000, 146),
        available_on: secondsOn(dayIn(-1, 3)),
      };

      const back = refundOf(paid, refund, dayIn(-2, 12), 1000);
      await processor.counts(charge, slowCharge, back);
      const reviewed = await cycles.review();

      expect(reviewed).toMatchObject({
        state: "ready_for_close",
        review: {
          accountSide: { closing: "15750" },
          settlement: {
            available: 2,
            pending: 1,
            notSeen: 1,
            notRead: 0,
            noSource: 1,
            notMoney: 1,
          },
          advisories: [{ code: "settlement_not_seen", count: 1 }],
        },
      });
      await expect(cycles.close(reviewed)).resolves.toMatchObject({
        outcome: "applied",
      });

      const nothing = { component_id: null, revision: null };

      await expect(settlementOf(db, org.tenant)).resolves.toEqual([
        {
          number: 1,
          kind: "gift",
          day: dayIn(-2, 5),
          settlement: "available",
          component_id: charge.id,
          revision: 1,
        },
        {
          number: 1,
          kind: "gift",
          day: dayIn(-2, 10),
          settlement: "not_seen",
          ...nothing,
        },
        {
          number: 1,
          kind: "gift_reversal",
          day: dayIn(-2, 12),
          settlement: "available",
          component_id: back.id,
          revision: 1,
        },
        {
          number: 1,
          kind: "gift",
          day: dayIn(-2, 15),
          settlement: "no_source",
          ...nothing,
        },
        {
          number: 1,
          kind: "gift_correction",
          day: dayIn(-2, 16),
          settlement: "not_money",
          ...nothing,
        },
        {
          number: 1,
          kind: "gift",
          day: dayIn(-2, 27),
          settlement: "pending",
          component_id: slowCharge.id,
          revision: 1,
        },
      ]);

      const locked = await frozen(db, org.tenant);
      await processor.counts({
        ...slowCharge,
        available_on: secondsOn(dayIn(-1, 5)),
      });
      await expect(frozen(db, org.tenant)).resolves.toEqual(locked);
      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        holds: [],
        review: {
          number: 2,
          accountSide: { opening: "15750", closing: "15750" },
        },
      });
      await expect(lineRows(db, org.tenant, 1)).resolves.toMatchObject([
        { account: ana.account, closing: "15750", items: 6 },
      ]);
    }));

  it("leaves test payments out of the figures, the holds and what it names beside them, wherever real ones are taken", () =>
    inTx(db, async () => {
      const { org, cycles } = await given();
      const unlinked = await addFund(db, org, "For nobody yet");
      const line = (fund: string, amount: number) => [{ amount, fund }];
      await giftOn(db, org, dayIn(-2, 5), line(org.fund, 900));
      await giftOn(db, org, dayIn(-2, 6), line(unlinked, 700));
      await give(db, org, unlinked, 300, dayIn(-2, 7));

      await expect(cycles.review()).resolves.toMatchObject({
        review: {
          items: 1,
          accountSide: { closing: "900" },
          unlinked: { funds: { count: 2, amountMinor: "1000" } },
        },
      });

      const real = await given();
      const nobody = await addFund(db, real.org, "For nobody yet");
      await role(db, null);
      await db.query("UPDATE platform.environment SET kind = 'production'");
      await giftOn(db, real.org, dayIn(-2, 5), line(real.org.fund, 900));
      await giftOn(db, real.org, dayIn(-2, 6), line(nobody, 700));
      await give(db, real.org, nobody, 300, dayIn(-2, 7));

      await expect(real.cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
        holds: [],
        review: {
          items: 0,
          accountSide: { closing: "0" },
          unlinked: { funds: { count: 1, amountMinor: "300" } },
        },
      });
    }));

  it("does not take a test payment for an earlier position wherever real ones are taken", () =>
    inTx(db, async () => {
      const card = await linked();
      const cash = await linked();
      const line = [{ amount: 900, fund: card.org.fund }];
      await giftOn(db, card.org, dayIn(-2, 5), line);
      await give(db, cash.org, cash.org.fund, 300, dayIn(-2, 7));
      await flush(db);
      await startEntities(db, [
        [card.org, { from: monthStart(-1) }],
        [cash.org, { from: monthStart(-1) }],
      ]);

      const codes = async ({ cycles }: Pick<typeof card, "cycles">) =>
        (await cycles.review()).holds.map(({ code }) => code);

      await expect(codes(card)).resolves.toEqual(["opening_history"]);
      await db.query("UPDATE platform.environment SET kind = 'production'");
      await expect(codes(card)).resolves.toEqual([]);
      await expect(codes(cash)).resolves.toEqual(["opening_history"]);
    }));

  it("tells of a refund whose day the provider now reports differently", () =>
    inTx(db, async () => {
      const { org, cycles } = await given("UTC");
      const giving = givingKit(db);

      const { stage } = await giftOn(db, org, dayIn(-2, 5), [
        { amount: 5000, fund: org.fund },
      ]);

      const created = `${dayIn(-2, 20)}T23:45:00Z`;

      const refund = {
        id: `re_${randomUUID().replaceAll("-", "")}`,
        cents: 2000,
        created,
      };

      await giving.refund(org, stage, {
        ...refund,
        status: "succeeded",
        at: `${dayIn(-2, 21)}T00:10:00Z`,
      });
      await flush(db);
      await expect(cycles.review()).resolves.toMatchObject({
        review: { advisories: [] },
      });
      await giving.refund(org, stage, {
        ...refund,
        status: "pending",
        at: created,
      });
      const reviewed = await cycles.review();

      expect(reviewed).toMatchObject({
        state: "ready_for_close",
        review: {
          accountSide: { closing: "3000" },
          advisories: [{ code: "provider_day_differs", count: 1 }],
        },
      });
      await expect(cycles.close(reviewed)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("writes its own records and one line of audit, and touches nothing else", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      const reviewed = await cycles.review();

      const changed = await changedTables(db, org.tenant, async () => {
        await expect(cycles.close(reviewed)).resolves.toMatchObject({
          outcome: "applied",
        });
      });

      expect(changed.filter((table) => table !== SIGN_IN)).toEqual([
        "private.field_account_assessment_determinations",
        "private.field_account_close_items",
        "private.field_account_close_lines",
        "private.field_account_closes",
        "private.field_account_ingestion",
        "public.audit_logs",
      ]);
    }));

  it("keeps each currency to itself, and tells of a gift that has no account in its currency", () =>
    inTx(db, async () => {
      const { org, ana, water } = await startedOrg(db, from);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `INSERT INTO private.field_account_default_currencies
           (tenant_id, legal_entity_id, version, currency, effective_from,
            confirmed_by, confirmed_by_assignment_id, command_id)
         SELECT tenant_id, legal_entity_id, 2, 'eur', now(),
                confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
           FROM private.field_account_default_currencies WHERE legal_entity_id = $1`,
        [org.entity],
      );
      await db.query(
        "ALTER TABLE private.field_accounts DISABLE TRIGGER field_accounts_no_mutate",
      );
      await db.query(
        "UPDATE private.field_accounts SET currency = 'eur', currency_version = 2 WHERE id = $1",
        [water.account],
      );
      await db.query(
        "ALTER TABLE private.field_accounts ENABLE ALWAYS TRIGGER field_accounts_no_mutate",
      );
      await db.query("SET LOCAL session_replication_role = origin");
      const euro = { ...org, currency: "eur" };
      await startEntities(db, [
        [org, { from }],
        [euro, { from }],
      ]);
      await give(db, org, ana.fund, 100, "2026-01-05");
      await give(db, org, water.fund, 70, "2026-01-06");
      const dollars = cyclesFor(db, org);
      const euros = cyclesFor(db, euro);

      await expect(dollars.review()).resolves.toMatchObject({
        state: "ready_for_close",
        review: {
          accounts: 1,
          items: 1,
          accountSide: { closing: "100" },
          advisories: [{ code: "gift_without_account", count: 1 }],
        },
      });
      await expect(euros.review()).resolves.toMatchObject({
        state: "ready_for_close",
        review: {
          accounts: 1,
          items: 0,
          accountSide: { closing: "0" },
          advisories: [],
        },
      });
      await euros.closeNext();
      await expect(dollars.read()).resolves.toMatchObject({
        answer: {
          scopes: [{ currency: "eur" }, { currency: "usd" }],
          scope: { currency: "usd" },
          cycle: { review: { number: 1 } },
          closed: [],
        },
      });
      await dollars.closeNext();
      await expect(lineRows(db, org.tenant, 1)).resolves.toMatchObject([
        { account: ana.account, closing: "100" },
        { account: water.account, closing: "0" },
      ]);
    }));

  it("keeps the account of an archived missionary in every close", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, from);
      const missionary = await addMissionary(db, org, "Archived");
      await link(db, org, water.assignment, "missionary", missionary);
      await give(db, org, null, 250, "2026-01-05", missionary);
      await cycles.closeNext();
      await flush(db);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `UPDATE public.parties SET import_archived_at = now()
          WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)`,
        [missionary],
      );
      await db.query("SET LOCAL session_replication_role = origin");
      await give(db, org, null, 30, "2026-02-05", missionary);
      await cycles.closeNext();
      await cycles.closeNext();
      await expect(lineRows(db, org.tenant, 3)).resolves.toMatchObject([
        { account: water.account, opening: "280", closing: "280" },
        { account: ana.account, opening: "0", closing: "0" },
      ]);
    }));
});
