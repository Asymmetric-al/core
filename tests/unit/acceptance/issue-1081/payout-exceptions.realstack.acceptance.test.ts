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
  countOf,
  failedList,
  hint,
  listed as balancePage,
  memberPage,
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
  secondEntityBinding,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { payoutReturn } from "./payout-return-fixtures";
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

const DEBIT_ROLLBACK = new URL(
  "../../../../supabase/migrations/rollback_20270357366724_al1081_independent_payout_debit.sql",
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

    const unexpanded = (movement: ComponentFacts) => ({
      ...movement,
      source_kind: null,
      source_livemode: null,
      payment_intent: null,
    });

    it.each([
      { returnFirst: true, expanded: true },
      { returnFirst: true, expanded: false },
      { returnFirst: false, expanded: true },
      { returnFirst: false, expanded: false },
    ])(
      "uses only the clean answer to move a charge-only failure (return first: $returnFirst, expanded: $expanded)",
      async ({ returnFirst, expanded }) => {
        const { failed, returned } = await retried();
        const first = paying([failed], nowSeconds() - 3 * DAY);

        const reversal = {
          ...unexpanded(returned),
          created: nowSeconds() - DAY,
        };

        await pass({
          ...providerOf(first),
          components: [debitOf(first.paid), failed, reversal],
        });
        const before = await told(first.paid.id);
        expect(before.composition).toMatchObject({
          funds: [],
          unattributed: [
            { reason: "payment_failed", count: 1, amount_minor: 3000 },
          ],
        });

        const refresh = await start(db, id);

        const disputedReturn = {
          ...payoutReturn(first.paid.id),
          id: reversal.id,
          created: reversal.created,
        };

        const unrelated = component({ created: reversal.created });

        const conflicting = {
          ...returned,
          created: reversal.created,
          payment_intent: "pi_another_payment",
        };

        const [firstPage, lastPage] = returnFirst
          ? [disputedReturn, conflicting]
          : [conflicting, disputedReturn];

        const page = await record(
          db,
          id,
          refresh.ticket,
          balancePage(A.account, nextOf(refresh), [firstPage, unrelated], true),
        );

        expect(page.outcome).toBe("kept");
        await expect(told(first.paid.id)).resolves.toStrictEqual(before);

        let next = await record(
          db,
          id,
          refresh.ticket,
          balancePage(A.account, nextOf(page), [lastPage], false),
        );

        expect(next.outcome).toBe("kept");
        await expect(told(first.paid.id)).resolves.toStrictEqual(before);

        const corrected = {
          ...providerOf(first),
          components: [
            debitOf(first.paid),
            failed,
            expanded ? conflicting : reversal,
          ],
        };

        while (isRecord(next.next)) {
          next = await record(
            db,
            id,
            refresh.ticket,
            answerOf(A.account, nextOf(next), corrected),
          );
        }

        await expect(told(first.paid.id)).resolves.toStrictEqual(before);

        await pass(corrected);
        const after = await told(first.paid.id);

        expect(shares(after)).toStrictEqual(
          expanded
            ? {
                "R1a fund": {
                  gifts: 3000,
                  refunds: 0,
                  disputes: 0,
                  total: 3000,
                },
              }
            : {},
        );
        expect(after.composition?.unattributed).toStrictEqual(
          expanded ? [] : before.composition?.unattributed,
        );
        await pass({
          ...providerOf(first),
          components: [debitOf(first.paid), failed, reversal],
        });
        await expect(told(first.paid.id)).resolves.toStrictEqual(after);
      },
    );

    it.each([true, false])(
      "keeps the confirmed failure through duplicate pages with a missing Charge (expanded first: %s)",
      async (expandedFirst) => {
        const { failed, returned } = await retried();
        const first = paying([failed], nowSeconds() - 3 * DAY);
        const expanded = { ...returned, created: nowSeconds() - DAY };
        const reversal = unexpanded(expanded);
        const unknown = { ...reversal, source_id: null };

        const provider = {
          ...providerOf(first),
          components: [debitOf(first.paid), failed, reversal],
        };

        await pass(provider);
        const before = await told(first.paid.id);
        expect(before.composition?.unattributed).toStrictEqual([
          { reason: "payment_failed", count: 1, amount_minor: 3000 },
        ]);

        const refresh = await start(db, id);

        const [early, late] = expandedFirst
          ? [expanded, unknown]
          : [unknown, expanded];

        const page = await record(
          db,
          id,
          refresh.ticket,
          balancePage(
            A.account,
            nextOf(refresh),
            [early, component({ created: reversal.created })],
            true,
          ),
        );

        expect(page.outcome).toBe("kept");
        await expect(told(first.paid.id)).resolves.toStrictEqual(before);

        let next = await record(
          db,
          id,
          refresh.ticket,
          balancePage(A.account, nextOf(page), [late], false),
        );

        expect(next.outcome).toBe("kept");
        await expect(told(first.paid.id)).resolves.toStrictEqual(before);

        while (isRecord(next.next)) {
          next = await record(
            db,
            id,
            refresh.ticket,
            answerOf(A.account, nextOf(next), provider),
          );
        }

        await expect(told(first.paid.id)).resolves.toStrictEqual(before);
        await pass(provider);
        await expect(told(first.paid.id)).resolves.toStrictEqual(before);
      },
    );

    it("holds the failed charge identified only by a completed list during a disputed return", async () => {
      const { failed, returned } = await retried();
      const first = paying([failed], nowSeconds() - 2 * DAY);
      const reversal = { ...returned, created: nowSeconds() - DAY };
      const later = paying([reversal, component({ amount: 4000, fee: 0 })]);
      const provider = providerOf(first, later);

      const components = provider.components.map((item) =>
        item.id === reversal.id
          ? { ...unexpanded(item), source_id: null }
          : item,
      );

      await pass({ ...provider, components });

      const expected = [
        { reason: "payment_failed", count: 1, amount_minor: 3000 },
      ];

      expect(
        (await told(first.paid.id)).composition?.unattributed,
      ).toStrictEqual(expected);

      const refresh = await start(db, id);

      const disputedReturn = {
        ...payoutReturn(later.paid.id),
        id: reversal.id,
        created: reversal.created,
      };

      const page = await record(
        db,
        id,
        refresh.ticket,
        balancePage(A.account, nextOf(refresh), [disputedReturn], true),
      );

      expect(page.outcome).toBe("kept");
      const result = await told(first.paid.id);
      expect(shares(result)).toStrictEqual({});
      expect(result.composition?.unattributed).toStrictEqual(expected);
    });

    it("keeps the list's failure evidence when the balance has an unexpanded source", async () => {
      const { failed, returned } = await retried();
      const first = paying([failed], nowSeconds() - 2 * DAY);
      const reversal = { ...returned, created: nowSeconds() - 2 * DAY };
      const later = paying([reversal, component({ amount: 4000, fee: 0 })]);
      const provider = providerOf(first, later);

      const components = provider.components.map((item) =>
        item.id === reversal.id ? unexpanded(item) : item,
      );

      await pass({ ...provider, components });
      const result = await told(first.paid.id);
      expect(shares(result)).toStrictEqual({});
      expect(result.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 1, amount_minor: 3000 },
      ]);

      const corrected = provider.components.map((item) =>
        item.id === reversal.id
          ? { ...item, payment_intent: "pi_another_payment" }
          : item,
      );

      await pass({ ...provider, components: corrected });
      expect(shares(await told(first.paid.id))).toMatchObject({
        "R1a fund": { total: 3000 },
      });
    });

    it("uses the listed reversal for a corrected charge even after the balance named another charge", async () => {
      const { failed, returned } = await retried();
      const other = await giving.cardGift([{ amount: 3000 }]);
      const paid = charge(other, 3000, 0, at);
      const first = paying([paid, failed], nowSeconds() - 2 * DAY);
      const reversal = { ...returned, created: nowSeconds() - 2 * DAY };
      const later = paying([reversal, component({ amount: 4000, fee: 0 })]);
      const provider = providerOf(first, later);

      const obsolete = {
        ...reversal,
        source_id: paid.source_id,
        payment_intent: paid.payment_intent,
      };

      await pass({ components: [obsolete], payouts: [] });
      await pass({
        ...provider,
        components: provider.components.map((item) =>
          item.id === reversal.id ? unexpanded(item) : item,
        ),
      });

      const result = await told(first.paid.id);
      expect(shares(result)).toMatchObject({ "R1a fund": { total: 3000 } });
      expect(result.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 1, amount_minor: 3000 },
      ]);

      const debit = result.composition?.transactions.find(
        (item) => item.transaction_id === failed.id,
      );

      expect(debit).toMatchObject({ reason: "payment_failed", parts: [] });
      expect(debit?.contribution_id).toBeTypeOf("string");
      const reversed = await told(later.paid.id);
      expect(
        reversed.composition?.transactions.find(
          (item) => item.transaction_id === reversal.id,
        ),
      ).toMatchObject({
        contribution_id: debit?.contribution_id,
        reason: "payment_failed",
        parts: [],
      });
      expect(wholeOf(result)).toBe(6000);
    });

    it("uses a reversal's charge ID alone to exclude the failed attempt and keep its paid retry", async () => {
      const { failed, returned, second } = await retried();
      const reversal = unexpanded(returned);
      const first = paying([failed], nowSeconds() - 3 * DAY);
      const later = paying([reversal, second]);
      await pass({
        ...providerOf(first),
        components: [debitOf(first.paid), failed, reversal],
      });
      const before = await told(first.paid.id);
      expect(before.composition).toMatchObject({
        funds: [],
        unattributed: [
          { reason: "payment_failed", count: 1, amount_minor: 3000 },
        ],
      });

      await pass(providerOf(first, later));
      await expect(told(first.paid.id)).resolves.toStrictEqual(before);
      const retry = await told(later.paid.id);
      expect(shares(retry)).toMatchObject({ "R1a fund": { total: 3000 } });
      expect(retry.composition?.unattributed).toStrictEqual([
        { reason: "payment_failed", count: 1, amount_minor: -3000 },
      ]);
      expect(
        retry.composition?.transactions.find(
          (item) => item.transaction_id === reversal.id,
        ),
      ).toMatchObject({
        contribution_id: null,
        reason: "payment_failed",
        parts: [],
      });
      expect(wholeOf(retry)).toBe(0);
    });

    async function firstMemberPage(provider: Parameters<typeof pass>[0]) {
      let answer = await start(db, id);
      const { ticket } = answer;

      while (nextOf(answer).stage !== "payout_members") {
        answer = await record(
          db,
          id,
          ticket,
          answerOf(A.account, nextOf(answer), provider),
        );
      }

      return { ticket, next: nextOf(answer), requested: answer.next };
    }

    async function failAfterFirstPage(
      provider: Parameters<typeof pass>[0],
      payoutId: string,
      partial: ComponentFacts,
    ) {
      const { next, ticket } = await firstMemberPage(provider);
      expect(next.payout).toBe(payoutId);

      const more = await record(
        db,
        id,
        ticket,
        memberPage(A.account, next, [partial], true),
      );

      expect(more.next).toMatchObject({
        payout: payoutId,
        starting_after: partial.id,
      });
      await expect(
        record(
          db,
          id,
          ticket,
          failedList(A.account, nextOf(more), "no_answer"),
        ),
      ).resolves.toMatchObject({
        outcome: "kept",
        unread: "no_answer",
        next: null,
      });
    }

    it("keeps a failed payment out of Funds when an unfinished list omits the reversal's PaymentIntent", async () => {
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const failed = charge(pi, 3000, 0, nowSeconds() - 2 * DAY);

      const reversal = opposite(
        failed,
        "charge_failure",
        "payment_failure_refund",
      );

      const first = paying([failed], nowSeconds() - 2 * DAY);
      const later = paying([reversal, component({ amount: 4000, fee: 0 })]);
      const provider = providerOf(first, later);

      await pass({ ...providerOf(first), components: provider.components });
      expect(shares(await told(first.paid.id))).toStrictEqual({});
      await failAfterFirstPage(provider, later.paid.id, unexpanded(reversal));

      const incomplete = await told(first.paid.id);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
      const reread = await told(first.paid.id);

      for (const result of [reread, incomplete]) {
        expect(shares(result)).toStrictEqual({});
        expect(result.composition?.unattributed).toStrictEqual([
          { reason: "payment_failed", count: 1, amount_minor: 3000 },
        ]);
      }
    });

    it("keeps a pre-upgrade reversal when a failed list omits its source and PaymentIntent", async () => {
      const { failed, returned } = await retried();
      const first = paying([failed], at);
      const debit = debitOf(first.paid);
      await pass({ components: [], payouts: [] });
      await expect(
        countOf(
          db,
          `SELECT private.keep_settlement_observations(
             a.tenant_id, a.id, $3::jsonb, NULL, NULL) AS n
             FROM private.settlement_accounts AS a
            WHERE a.tenant_id = $1 AND a.provider_account_id = $2`,
          [A.tenant, A.account, JSON.stringify([debit, failed, returned])],
        ),
      ).resolves.toBe(3);

      const { ticket, next, requested } = await firstMemberPage(
        providerOf(first),
      );

      expect(requested).toMatchObject({
        payout: first.paid.id,
        debit_id: debit.id,
      });
      await expect(
        record(db, id, ticket, {
          ...memberPage(A.account, next, [failed]),
          debit: { item: debit, request_id: "req_recovered" },
        }),
      ).resolves.toMatchObject({ outcome: "kept", next: null });

      const before = await told(first.paid.id);
      expect(before.payout?.state).toBe("exact");
      expect(before.composition).toMatchObject({
        funds: [],
        unattributed: [
          { reason: "payment_failed", count: 1, amount_minor: 3000 },
        ],
      });

      const partial = {
        ...returned,
        source_id: null,
        source_kind: null,
        source_livemode: null,
        payment_intent: null,
      };

      const later = paying([partial, component({ amount: 4000, fee: 0 })]);
      const provider = providerOf(first, later);
      await failAfterFirstPage(provider, later.paid.id, partial);
      await expect(told(first.paid.id)).resolves.toStrictEqual(before);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
      await expect(told(first.paid.id)).resolves.toStrictEqual(before);

      await waitFor(1);
      expect(listsAsked(await pass(provider))).toStrictEqual([later.paid.id]);
      const retriedList = await told(later.paid.id);
      expect(
        retriedList.composition?.transactions.find(
          (item) => item.transaction_id === returned.id,
        ),
      ).toMatchObject({
        contribution_id: null,
        reason: "payment_failed",
        parts: [],
      });
      await expect(told(first.paid.id)).resolves.toStrictEqual(before);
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

    it("leaves a charge unlinked when the list gives it another charge's PaymentIntent", async () => {
      const first = await giving.cardGift([{ amount: 3000 }]);
      const second = await giving.cardGift([{ amount: 3000 }]);
      const agreed = charge(first, 3000, 0, at);
      const conflict = charge(second, 3000, 0, at - 1);
      const one = paying([agreed, { ...conflict, payment_intent: first }]);

      await pass({
        ...providerOf(one),
        components: [debitOf(one.paid), agreed, conflict],
      });

      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: "exact",
        amount_minor: 6000,
      });
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 3000, refunds: 0, disputes: 0, total: 3000 },
      });
      expect(answer.composition).toMatchObject({
        transactions: [
          { transaction_id: agreed.id, reason: null },
          {
            transaction_id: conflict.id,
            contribution_id: null,
            reason: "identity_differs",
            parts: [],
          },
        ],
        unattributed: [
          { reason: "identity_differs", count: 1, amount_minor: 3000 },
        ],
      });
      expect(wholeOf(answer)).toBe(6000);
    });

    it("distinguishes a missing source from a conflicting one without guessing a gift", async () => {
      const first = await giving.cardGift([{ amount: 3000 }]);
      const second = await giving.cardGift([{ amount: 2000 }]);
      const listed = charge(first, 3000, 0, at);
      const conflict = charge(second, 2000, 0, at - 1);

      const missing = {
        source_id: null,
        source_kind: null,
        source_livemode: null,
        payment_intent: null,
      };

      const unknown = component({
        ...missing,
        amount: 3000,
        fee: 0,
        created: at - 2,
      });

      const one = paying([listed, conflict, unknown]);
      await pass({
        ...providerOf(one),
        components: [
          debitOf(one.paid),
          { ...listed, ...missing },
          { ...conflict, source_id: listed.source_id },
          unknown,
        ],
      });
      const answer = await told(one.paid.id);
      expect(shares(answer)).toMatchObject({ "R1a fund": { total: 3000 } });
      expect(answer.composition?.transactions).toMatchObject([
        { transaction_id: listed.id, reason: null },
        {
          transaction_id: conflict.id,
          contribution_id: null,
          reason: "identity_differs",
          parts: [],
        },
        {
          transaction_id: unknown.id,
          contribution_id: null,
          reason: "not_in_giving",
          parts: [],
        },
      ]);
      expect(wholeOf(answer)).toBe(8000);
    });

    it("keeps a refund unassigned when only the other entity has the referenced payment", async () => {
      const other = {
        ...A,
        entity: A.otherEntity,
        otherEntity: A.entity,
        ...(await secondEntityBinding(db, A)),
      };

      const otherGiving = await givingFor(db, other);
      const pi = await otherGiving.cardGift([{ amount: 3000 }]);
      const refund = await otherGiving.refund(pi, 400);
      const own = await giving.cardGift([{ amount: 5000 }]);

      await role(db, null);

      const observation = await db.query(
        `INSERT INTO private.gift_refunds
           (tenant_id, donation_id, account, livemode, refund_id, amount, currency, state, posted)
         SELECT tenant_id, donation_id, $1, livemode, refund_id, amount, currency, state, posted
           FROM private.gift_refunds
          WHERE tenant_id = $2 AND refund_id = $3 AND account = $4`,
        [A.account, A.tenant, refund, other.account],
      );

      expect(observation.rowCount).toBe(1);

      const out = refunded(refund, pi, 400, at);
      const one = paying([charge(own, 5000, 0, at - 1), out]);
      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.composition?.transactions).toMatchObject([
        {
          transaction_id: out.id,
          reason: "not_in_giving",
          contribution_id: null,
          parts: [],
        },
        { reason: null },
      ]);
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 5000, refunds: 0, disputes: 0, total: 5000 },
      });
      expect(wholeOf(answer)).toBe(4600);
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
        {
          ...opposite(taken, "dispute_reversal", "adjustment", -1500),
          created: at + 1,
        },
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
      const sharedGift = await giving.cardGift([{ amount: 3000 }]);
      const replacement = await giving.cardGift([{ amount: 3000 }]);
      const separate = await giving.cardGift([{ amount: 1100 }]);
      const same = charge(sharedGift, 3000, 0, at);
      const own = charge(replacement, 3000, 0, at);
      const unrelated = charge(separate, 1100, 0, at - 1);
      const first = paying([same, unrelated], nowSeconds() - 3 * DAY);
      const second = paying([same]);

      const provider = {
        ...providerOf(first, second),
        components: [
          debitOf(first.paid),
          debitOf(second.paid),
          same,
          own,
          unrelated,
        ],
      };

      await pass(provider);

      for (const { paid } of [first, second]) {
        const result = await told(paid.id);
        expect(result.payout).toMatchObject({
          state: "differs",
          problems: ["in_another_payout"],
          difference_minor: 0,
        });
        expect(result.composition?.unattributed).toStrictEqual([
          { reason: "repeated", count: 1, amount_minor: 3000 },
        ]);
        expect(result.composition?.transactions[0]).toMatchObject({
          transaction_id: same.id,
          amount_minor: 3000,
          reason: "repeated",
          parts: [],
        });
        expect(wholeOf(result)).toBe(paid.amount);
      }

      expect(shares(await told(first.paid.id))).toMatchObject({
        "R1a fund": { total: 1100 },
      });
      expect(shares(await told(second.paid.id))).toStrictEqual({});

      await waitFor(24);
      await pass(provider);
      await waitFor(24);

      const corrected = {
        ...provider,
        members: {
          ...provider.members,
          [first.paid.id]: [debitOf(first.paid), own, unrelated],
        },
      };

      expect(listsAsked(await pass(corrected))).toStrictEqual([
        second.paid.id,
        first.paid.id,
      ]);
      expect((await told(first.paid.id)).payout?.state).toBe("exact");
      expect(shares(await told(first.paid.id))).toMatchObject({
        "R1a fund": { total: 4100 },
      });
      expect(shares(await told(second.paid.id))).toMatchObject({
        "R1a fund": { total: 3000 },
      });
      await waitFor(24);
      expect(listsAsked(await pass(corrected))).toStrictEqual([second.paid.id]);
      expect((await told(second.paid.id)).payout).toMatchObject({
        state: "exact",
        problems: [],
      });
      await waitFor(24);
      expect(listsAsked(await pass(corrected))).toStrictEqual([]);
    });

    it("restarts paging when a separate reversal removes a Fund share already shown", async () => {
      const { failed, returned } = await retried();

      const one = paying([
        failed,
        component({ amount: 1200, fee: 0, created: at - 1 }),
        component({ amount: 700, fee: 0, created: at - 2 }),
      ]);

      const provider = providerOf(one);
      await pass(provider);
      const first = await told(one.paid.id, { limit: 2 });
      const after = first.composition?.next_after ?? null;
      expect(after).toMatch(/^\d{1,9}\/txn_[A-Za-z0-9_]{1,250}$/);
      expect(first.composition?.transactions[0]).toMatchObject({
        transaction_id: failed.id,
        reason: null,
        parts: [{ name: "R1a fund", amount_minor: 3000 }],
      });

      await pass({
        ...provider,
        components: [
          ...provider.components,
          { ...returned, created: nowSeconds() - 3600 },
        ],
      });
      const fresh = await told(one.paid.id);
      expect(fresh.payout).toMatchObject({
        state: "exact",
        transaction_count: 3,
      });
      expect(fresh.composition?.funds).toStrictEqual([]);
      expect(fresh.composition?.transactions[0]).toMatchObject({
        transaction_id: failed.id,
        reason: "payment_failed",
        parts: [],
      });
      await expect(
        countOf(
          db,
          "SELECT count(*)::int AS n FROM private.settlement_snapshots WHERE tenant_id = $1 AND payout_id = $2",
          [A.tenant, one.paid.id],
        ),
      ).resolves.toBe(1);
      await expect(told(one.paid.id, { after })).resolves.toStrictEqual({
        outcome: "list_changed",
      });
    });

    it("restarts paging when equal gifts swap Funds without changing the totals", async () => {
      const water = await fundNamed(db, A, "Clean water");
      const meals = await fundNamed(db, A, "School meals");
      const first = await giving.cardGift([{ amount: 1751, fund: water }]);
      const second = await giving.cardGift([{ amount: 1751, fund: meals }]);

      const one = paying([
        charge(first, 1751, 0, at),
        charge(second, 1751, 0, at - 1),
      ]);

      await pass(providerOf(one));
      const before = await told(one.paid.id, { limit: 1 });
      const after = before.composition?.next_after ?? null;
      expect(after).not.toBeNull();
      expect(before.composition?.transactions[0]?.parts).toMatchObject([
        { fund_id: water, amount_minor: 1751 },
      ]);

      await correct(first, "fund_correction", { fundId: meals });
      await correct(second, "fund_correction", { fundId: water });
      const fresh = await told(one.paid.id);
      expect(fresh.composition?.funds).toStrictEqual(before.composition?.funds);
      expect(fresh.composition?.transactions).toMatchObject([
        { parts: [{ fund_id: meals, amount_minor: 1751 }] },
        { parts: [{ fund_id: water, amount_minor: 1751 }] },
      ]);
      await expect(told(one.paid.id, { after })).resolves.toStrictEqual({
        outcome: "list_changed",
      });
    });

    it("continues through tied transaction times when only the bank evidence changes", async () => {
      const firstId = `txn_${"z".repeat(250)}`;

      const one = paying([
        component({ id: "txn_A", amount: 201, fee: 0, created: at }),
        component({ id: firstId, amount: 1900, fee: 0, created: at }),
        component({ id: "txn_a", amount: 340, fee: 0, created: at }),
      ]);

      await pass(providerOf(one));
      const first = await told(one.paid.id, { limit: 1 });
      const after = first.composition?.next_after ?? null;
      expect(after).toMatch(/^\d{1,9}\/txn_[A-Za-z0-9_]{1,250}$/);
      expect(first.composition?.transactions).toMatchObject([
        { transaction_id: firstId },
      ]);
      expect(first.bank_lines).toStrictEqual([]);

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
          p_amount_minor: 2441,
        }),
      );
      await expect(told(one.paid.id, { limit: 1 })).resolves.toMatchObject({
        composition: { next_after: after },
      });
      await expect(
        told(one.paid.id, { after, limit: 2 }),
      ).resolves.toMatchObject({
        outcome: "found",
        payout: { bank_difference_minor: 0 },
        bank_lines: [{ amount_minor: 2441 }],
        composition: {
          next_after: null,
          transactions: [
            { transaction_id: "txn_a" },
            { transaction_id: "txn_A" },
          ],
        },
      });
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
        `1/${members[2]?.id}`,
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

    it("reads a changed old payout again and waits for its new debit in the balance", async () => {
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
      expect((await told(old.paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_missing"],
      });
      await waitFor(1);
      const debit = { ...debitOf(changed.paid), created: nowSeconds() - DAY };
      await pass({
        ...providerOf(changed),
        components: [debit, ...members],
      });
      expect((await told(old.paid.id)).payout?.state).toBe("exact");

      const short = { ...debit, amount: -2999, net: -2999 };

      const reread = await pass({
        ...providerOf(changed),
        components: [short, ...members],
      });

      expect(listsAsked(reread)).toStrictEqual([old.paid.id]);
      expect((await told(old.paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_differs"],
      });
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

    it.each([
      ["payout composition", ROLLBACK],
      ["independent payout debit", DEBIT_ROLLBACK],
    ])("can't roll back %s while a snapshot is kept", async (_change, file) => {
      const one = paying([component()]);
      await pass(providerOf(one));

      const statements = readFileSync(file, "utf-8")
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
