import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  DAY,
  accountId,
  answerOf,
  component,
  failedList,
  hint,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  record,
  start,
} from "../issue-1080/settlement-kit";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import {
  addAccount,
  confirming,
  send,
} from "../issue-1086/bank-evidence-harness";
import { readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  charge,
  debitOf,
  disputed,
  fundNamed,
  givingFor,
  providerOf,
  readPayout,
  refunded,
  shares,
  wholeOf,
} from "./payout-story";

const ROLLBACK = new URL(
  "../../../../supabase/migrations/rollback_20270357366523_al1081_payout_composition.sql",
  import.meta.url,
);

const opposite = (
  movement: ComponentFacts,
  category: string,
  type: string,
  fee = 0,
): ComponentFacts =>
  component({
    amount: -movement.amount,
    fee,
    type,
    reporting_category: category,
    source_id: movement.source_id,
    source_kind: movement.source_kind,
    payment_intent: movement.payment_intent,
    created: movement.created,
  });

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1081: what a payout never credits to a Fund",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let id: string;
    let finance: Staff;
    let giving: Awaited<ReturnType<typeof givingFor>>;
    const at = nowSeconds() - 4 * DAY;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("BEGIN");
      ({ A } = await seedTwoTenants(db));
      id = await accountId(db, A.account);
      finance = await staff(db, A, "finance");
      await grantAllEntities(db, finance);
      giving = await givingFor(db, A);
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
    });

    const told = async (
      payoutId: string,
      page: { after?: string | null; limit?: number } = {},
    ) => await readPayout(db, finance, payoutId, { entity: A.entity, ...page });

    const pass = async (provider: Parameters<typeof readAll>[3]) =>
      await readAll(db, id, A.account, provider);

    const paying = (
      members: ComponentFacts[],
      created = nowSeconds() - DAY,
    ) => ({
      paid: payout({
        amount: members.reduce((sum, item) => sum + item.net, 0),
        created,
      }),
      members,
    });

    const listsAsked = ({ asked }: Awaited<ReturnType<typeof pass>>) =>
      asked.flatMap((next) =>
        next.stage === "payout_members" ? [next.payout] : [],
      );

    const waitFor = async (hours: number) =>
      await db.query(
        `UPDATE private.settlement_member_lists
            SET ask_after = ask_after - make_interval(hours => $2)
          WHERE tenant_id = $1`,
        [A.tenant, hours],
      );

    async function correct(pi: string, action: string, proposal: JsonObject) {
      await role(db, null);

      const gift = readRowId(
        (
          await db.query(
            `SELECT g.id FROM public.posted_gifts AS g
               JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
              WHERE d.stripe_payment_intent_id = $1`,
            [pi],
          )
        ).rows[0],
      );

      const line = readRowId(
        (
          await db.query(
            "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number LIMIT 1",
            [gift],
          )
        ).rows[0],
      );

      await db.query(
        `CREATE OR REPLACE FUNCTION pg_temp.approved_correction(uuid, uuid, text, jsonb)
           RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = ''
           AS $$ SELECT private.append_posted_gift_successor($1, 0, $2, $3, $4, 'Entered wrong', true) $$;
         GRANT EXECUTE ON FUNCTION pg_temp.approved_correction(uuid, uuid, text, jsonb)
           TO authenticated`,
      );

      const answer = await asCaller(
        db,
        finance,
        "SELECT pg_temp.approved_correction($1, $2, $3, $4)",
        [
          gift,
          randomUUID(),
          action,
          JSON.stringify(
            action === "fund_correction"
              ? { lineId: line, ...proposal }
              : proposal,
          ),
        ],
      );

      expect(answer.ok, answer.ok ? "" : answer.message).toBe(true);
      await role(db, null);
    }

    const retried = async () => {
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const failed = { ...charge(pi, 3000, 0, at), type: "payment" };
      const second = { ...charge(pi, 3000, 0, at), type: "payment" };

      return {
        failed,
        second,
        returned: opposite(failed, "charge_failure", "payment_failure_refund"),
      };
    };

    it("credits a gift once when its first debit failed and the second one was paid", async () => {
      const { failed, returned, second } = await retried();
      const one = paying([failed, returned, second]);
      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        amount_minor: 3000,
        state: "exact",
      });
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 3000, refunds: 0, disputes: 0, total: 3000 },
      });
      expect(answer.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 2, amount_minor: 0 },
      ]);
      expect(wholeOf(answer)).toBe(3000);
    });

    it("credits that gift once also when two payouts hold its debits", async () => {
      const { failed, returned, second } = await retried();
      const other = component({ amount: 700, fee: 0 });
      const first = paying([failed], nowSeconds() - 3 * DAY);
      const later = paying([returned, second, other]);
      await pass(providerOf(first, later));
      const one = await told(first.paid.id);
      const two = await told(later.paid.id);
      expect(shares(one)).toStrictEqual({});
      expect(one.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 1, amount_minor: 3000 },
      ]);
      expect(shares(two)).toMatchObject({ "R1a fund": { total: 3000 } });
      expect(two.composition?.unattributed).toStrictEqual([
        { reason: "not_in_giving", count: 1, amount_minor: 700 },
        { reason: "payment_failed", count: 1, amount_minor: -3000 },
      ]);
    });

    it("credits no debit when it can't tell which one failed", async () => {
      const { failed, returned, second } = await retried();
      const unnamed = { ...returned, source_id: "ch_nothing1known" };
      const one = paying([failed, unnamed, second]);
      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(shares(answer)).toStrictEqual({});
      expect(answer.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 3, amount_minor: 3000 },
      ]);
    });

    it("credits neither of two debits that both stand for one gift", async () => {
      const pi = await giving.cardGift([{ amount: 3000 }]);

      const first = paying([charge(pi, 3000, 0, at)], nowSeconds() - 3 * DAY);

      const later = paying([charge(pi, 3000, 0, at)]);
      await pass(providerOf(first, later));

      for (const { paid } of [first, later]) {
        const answer = await told(paid.id);
        expect(shares(answer)).toStrictEqual({});
        expect(answer.composition).toMatchObject({
          unattributed: [{ reason: "repeated", count: 1, amount_minor: 3000 }],
          transactions: [{ reason: "repeated", parts: [] }],
        });
        expect(
          answer.composition?.transactions[0]?.contribution_id,
        ).not.toBeNull();
      }
    });

    it("takes a refund and a dispute from a Fund once, and gives a returned one back", async () => {
      const refundedGift = await giving.cardGift([
        { amount: 3001 },
        { amount: 2000 },
      ]);

      const disputedGift = await giving.cardGift([{ amount: 2500 }]);
      const refund = await giving.refund(refundedGift, 1001);
      await giving.refund(refundedGift, 1001, "failed", refund);
      const dispute = await giving.dispute(disputedGift, 2500);
      await giving.dispute(disputedGift, 2500, "won", dispute);
      const out = refunded(refund, refundedGift, 1001, at);
      const taken = disputed(dispute, disputedGift, 2500, 1500, at);

      const one = paying([
        charge(refundedGift, 5001, 0, at),
        charge(disputedGift, 2500, 0, at),
        out,
        opposite(out, "refund_failure", "refund_failure"),
        taken,
        opposite(taken, "dispute_reversal", "adjustment", -1500),
      ]);

      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        amount_minor: 7501,
        state: "exact",
      });
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 7501, refunds: 0, disputes: 0, total: 7501 },
      });
      expect(answer.composition).toMatchObject({
        unattributed: [],
        transaction_fees_minor: 0,
      });

      const again = paying([
        refunded(refund, refundedGift, 1001, at),
        refunded(refund, refundedGift, 1001, at),
        disputed(dispute, disputedGift, 2500, 0, at),
        component({ amount: 9000, fee: 0 }),
      ]);

      await pass(providerOf(one, again));
      const repeated = await told(again.paid.id);
      expect(shares(repeated)).toStrictEqual({});
      expect(repeated.composition?.unattributed).toStrictEqual([
        { reason: "not_in_giving", count: 1, amount_minor: 9000 },
        { reason: "repeated", count: 3, amount_minor: -4502 },
      ]);
    });

    it("tells a dispute that was won, which never reaches the gift, from a refund not booked yet", async () => {
      const kept = await giving.cardGift([{ amount: 2500 }]);
      const later = await giving.cardGift([{ amount: 3000 }]);
      const dispute = await giving.dispute(kept, 2500, "needs_response");
      await giving.dispute(kept, 2500, "won", dispute);
      const refund = await giving.refund(later, 400, "pending");
      const taken = disputed(dispute, kept, 2500, 1500, at);

      const one = paying([
        charge(kept, 2500, 0, at),
        charge(later, 3000, 0, at),
        taken,
        refunded(refund, later, 400, at),
      ]);

      const returned = paying([
        opposite(taken, "dispute_reversal", "adjustment", -1500),
      ]);

      await pass(providerOf(one, returned));
      const answer = await told(one.paid.id);
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 5500, refunds: 0, disputes: 0, total: 5500 },
      });
      expect(answer.composition?.unattributed).toStrictEqual([
        { reason: "dispute_won", count: 1, amount_minor: -2500 },
        { reason: "not_booked", count: 1, amount_minor: -400 },
      ]);
      expect((await told(returned.paid.id)).composition).toMatchObject({
        funds: [],
        unattributed: [{ reason: "dispute_won", count: 1, amount_minor: 2500 }],
      });
    });

    it("follows a gift that staff moved, and leaves whole one whose amount they changed", async () => {
      const moved = await giving.cardGift([{ amount: 4000 }]);
      const changed = await giving.cardGift([{ amount: 3000 }]);
      const meals = await fundNamed(db, A, "School meals");
      await correct(moved, "fund_correction", { fundId: meals });
      await correct(changed, "amount_correction", { amountCents: 2000 });

      const one = paying([
        charge(moved, 4000, 0, at),
        charge(changed, 3000, 0, at),
      ]);

      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(shares(answer)).toStrictEqual({
        "School meals": { gifts: 4000, refunds: 0, disputes: 0, total: 4000 },
      });
      expect(answer.composition?.unattributed).toStrictEqual([
        { reason: "amount_differs", count: 1, amount_minor: 3000 },
      ]);
      expect(wholeOf(answer)).toBe(7000);
    });

    it("proves neither of two payouts that list the same movement, until the provider corrects one", async () => {
      const same = component({ amount: 3000, fee: 0 });
      const own = component({ amount: 3000, fee: 0 });
      const first = paying([same], nowSeconds() - 3 * DAY);
      const second = paying([same]);

      const provider = {
        ...providerOf(first, second),
        components: [debitOf(first.paid), debitOf(second.paid), same, own],
      };

      await pass(provider);

      for (const { paid } of [first, second]) {
        expect((await told(paid.id)).payout).toMatchObject({
          state: "differs",
          problems: ["in_another_payout"],
          difference_minor: 0,
        });
      }

      await waitFor(24);
      await pass(provider);
      await waitFor(24);

      const corrected = {
        ...provider,
        members: {
          ...provider.members,
          [first.paid.id]: [debitOf(first.paid), own],
        },
      };

      expect(listsAsked(await pass(corrected))).toStrictEqual([
        second.paid.id,
        first.paid.id,
      ]);
      expect((await told(first.paid.id)).payout?.state).toBe("exact");
      await waitFor(24);
      expect(listsAsked(await pass(corrected))).toStrictEqual([second.paid.id]);
      expect((await told(second.paid.id)).payout).toMatchObject({
        state: "exact",
        problems: [],
      });
      await waitFor(24);
      expect(listsAsked(await pass(corrected))).toStrictEqual([]);
    });

    it("says that the list changed instead of ending a page early", async () => {
      const members = Array.from({ length: 6 }, (_, n) =>
        component({ amount: 1000, fee: 0, created: at - n }),
      );

      const one = paying(members);
      const wrong = { ...one, paid: { ...one.paid, amount: 5000 } };
      const other = paying([component({ amount: 700, fee: 0, created: at })]);
      await pass(providerOf(wrong, other));
      const first = await told(one.paid.id, { limit: 3 });
      const after = first.composition?.next_after ?? null;
      expect(after).not.toBeNull();
      await expect(
        told(one.paid.id, { limit: 3, after }),
      ).resolves.toMatchObject({ outcome: "found" });

      for (const unknown of [
        `1/${other.members[0]?.id}`,
        "1/txn_nothing",
        "txn_nothing",
        "",
        "2/",
      ]) {
        await expect(
          told(one.paid.id, { limit: 3, after: unknown }),
        ).resolves.toStrictEqual({ outcome: "list_changed" });
      }

      await waitFor(24);
      await pass(
        providerOf(
          {
            ...wrong,
            members: members.filter((_, place) => place !== 5),
          },
          other,
        ),
      );
      expect((await told(one.paid.id)).payout?.state).toBe("exact");
      await expect(
        told(one.paid.id, { limit: 3, after }),
      ).resolves.toStrictEqual({ outcome: "list_changed" });
    });

    it("reads the list again when a payout from long ago changed", async () => {
      const members = [component({ amount: 3000, fee: 0 })];
      const old = paying(members, nowSeconds() - 60 * DAY);
      await pass(providerOf(old));
      expect((await told(old.paid.id)).payout?.state).toBe("exact");
      expect(listsAsked(await pass(providerOf(old)))).toStrictEqual([]);

      const changed = {
        ...old,
        paid: { ...old.paid, balance_transaction: "txn_another1debit" },
      };

      await hint(db, A, old.paid.id);
      expect(listsAsked(await pass(providerOf(changed)))).toStrictEqual([
        old.paid.id,
      ]);
      expect((await told(old.paid.id)).payout?.state).toBe("exact");
    });

    it("calls a list unread only when the read that ended it failed", async () => {
      const members = Array.from({ length: 4 }, () => component());
      const provider = { ...providerOf(paying(members)), pageSize: 2 };
      const said: unknown[] = [];

      for (const why of ["read_failed", null]) {
        let answer = await start(db, id);
        const { ticket } = answer;

        while (isRecord(answer.next)) {
          const next = nextOf(answer);
          answer = await record(
            db,
            id,
            ticket,
            why !== null && next.stage === "payout_members"
              ? failedList(A.account, next, why)
              : answerOf(A.account, next, provider),
          );

          if (next.stage === "payout_members") {
            said.push(answer.unread);
          }
        }

        await waitFor(1);
      }

      expect(said).toStrictEqual(["read_failed", null, null, null]);
    });

    it("puts no bank line beside a payout of nothing", async () => {
      const one = paying([
        component({ amount: 1000, fee: 0 }),
        component({
          amount: -1000,
          fee: 0,
          type: "refund",
          reporting_category: "refund",
        }),
      ]);

      await pass(providerOf(one));
      const org = { tenant: A.tenant, entity: A.entity, finance };

      await send(
        db,
        org,
        "confirm_bank_evidence",
        confirming(org, await addAccount(db, org), {
          p_bank_date: new Date(one.paid.arrival_date * 1000)
            .toISOString()
            .slice(0, 10),
          p_direction: "money_in",
          p_amount_minor: 123_456,
        }),
      );
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        amount_minor: 0,
        state: "exact",
        bank_difference_minor: null,
      });
      expect(answer.bank_lines).toStrictEqual([]);
    });

    it.each([
      [
        "money the provider takes back",
        "usd",
        [component(), component({ amount: -5000, fee: 0 })],
        -4059,
        59,
      ],
      [
        "a currency without cents",
        "jpy",
        [
          component({ currency: "jpy", amount: 12_000, fee: 432 }),
          component({ currency: "jpy", amount: -2000, fee: 0 }),
        ],
        9568,
        432,
      ],
      [
        "a fee the provider gives back",
        "usd",
        [component(), component({ amount: -1000, fee: -59 })],
        0,
        0,
      ],
    ])(
      "adds up %s",
      async (_what, currency, members, amount, transactionFees) => {
        const one = { paid: payout({ amount, currency }), members };

        await pass({
          ...providerOf(one),
          components: [{ ...debitOf(one.paid), currency }, ...members],
          members: {
            [one.paid.id]: [{ ...debitOf(one.paid), currency }, ...members],
          },
        });

        const answer = await told(one.paid.id);
        expect(answer.payout).toMatchObject({
          amount_minor: amount,
          state: "exact",
          difference_minor: 0,
        });
        expect(answer.composition).toMatchObject({
          transaction_fees_minor: transactionFees,
          own_fees_minor: 0,
        });
        expect(wholeOf(answer)).toBe(amount);
      },
    );

    it("can't be rolled back while a snapshot is kept", async () => {
      const one = paying([component()]);
      await pass(providerOf(one));

      const statements = readFileSync(ROLLBACK, "utf-8")
        .replace(/^BEGIN;$/m, "")
        .replace(/^COMMIT;[\s\S]*$/m, "");

      await expect(attempt(db, statements, [])).resolves.toMatchObject({
        ok: false,
        code: "23514",
      });
      expect((await told(one.paid.id)).payout?.state).toBe("exact");
    });
  },
);
