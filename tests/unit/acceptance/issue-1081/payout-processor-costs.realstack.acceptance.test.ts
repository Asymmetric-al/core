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
import {
  accountId,
  answerOf,
  component,
  DAY,
  listed,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  record,
  start,
} from "../issue-1080/settlement-kit";
import type { Provider } from "../issue-1080/settlement-kit";
import {
  askPayout,
  debitOf,
  fundNamed,
  givingFor,
  ownFee,
  providerOf,
  twoPayouts,
} from "./payout-story";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1081 and #1099: a fee is a cost once, separate from the gross gift and the payout",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let B: Side;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("BEGIN");
      ({ A, B } = await seedTwoTenants(db));
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
    });

    async function keep(provider: Provider, side = A) {
      const { answer, asked } = await readAll(
        db,
        await accountId(db, side.account),
        side.account,
        provider,
      );

      expect(answer).toMatchObject({ outcome: "kept", next: null });

      return asked.flatMap((next) =>
        next.stage === "payout_members" ? [next.payout] : [],
      );
    }

    async function readCosts(ids: string[], owner = A, caller = A) {
      await role(db, null);

      const account = await db.query<{ id: string }>(
        "SELECT id FROM private.settlement_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
        [owner.tenant, owner.account],
      );

      expect(account.rows).toHaveLength(1);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "tenant_guard");
      await db.query("SELECT tenant_guard.enter($1)", [caller.tenant]);

      const result = await db.query(
        `SELECT component_id, revision, state, class, amount::int, fee::int, net::int,
                currency, cost_minor::int, cost_role, ordinary_fee_minor::int,
                provider_account_id, livemode, legal_entity_id, source_id
           FROM private.settlement_processor_costs($1, $2::text[])
           ORDER BY array_position($2::text[], component_id)`,
        [account.rows[0]?.id, ids],
      );

      await role(db, null);

      return readRows(result.rows);
    }

    async function detail(payoutId: string, side = A) {
      const finance = await staff(db, side, "finance");
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants
           (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [side.tenant, finance.assignment, side.entity],
      );

      return await askPayout(db, finance, payoutId, {
        entity: side.entity,
        limit: 1,
      });
    }

    it("shows a whole-payout fee check on the first page without exposing references from the independent read", async () => {
      const { first, second } = await twoPayouts(db, A);
      await keep(providerOf(first, second));
      const told = await detail(first.paid.id);

      expect(told).toMatchObject({
        payout: { state: "exact", amount_minor: 16_702 },
        cost_evidence: {
          cost_count: 4,
          total_minor: 798,
          missing: 0,
          differs: 0,
          unclassified: 0,
        },
      });
      expect(Object.keys(readRow(told.cost_evidence)).toSorted()).toStrictEqual(
        ["cost_count", "differs", "missing", "total_minor", "unclassified"],
      );
      await expect(detail(second.paid.id)).resolves.toMatchObject({
        payout: { state: "exact", amount_minor: 6592 },
        cost_evidence: {
          cost_count: 3,
          total_minor: 1908,
          missing: 0,
          differs: 0,
          unclassified: 0,
        },
      });
      await expect(detail(first.paid.id, B)).resolves.toStrictEqual({
        outcome: "not_found",
      });
    });

    it("a one-cent discrepancy withholds the transfer proof but never hides independent fees", async () => {
      const { second } = await twoPayouts(db, A);
      const off = { ...second, paid: { ...second.paid, amount: 6593 } };
      await keep(providerOf(off));
      await expect(detail(second.paid.id)).resolves.toMatchObject({
        payout: { state: "differs", difference_minor: 1 },
        cost_evidence: null,
      });
      await expect(
        readCosts(second.members.map((item) => item.id)),
      ).resolves.toMatchObject([
        { cost_minor: 146 },
        { cost_minor: 262 },
        { cost_minor: null },
        { cost_minor: 1500 },
      ]);
    });

    it("distinguishes missing, conflicting and unclassified cost evidence even when the list adds up", async () => {
      const absent = component();
      const changed = component();

      const unsupported = component({
        fee_parts: [{ amount: 59, currency: "usd", type: "future" }],
      });

      const ordinary = component();
      const paid = payout({ amount: 3764 });
      const members = [absent, changed, unsupported, ordinary];
      const provider = providerOf({ paid, members });

      const corrected = component({
        ...changed,
        amount: 1001,
        fee: 60,
        fee_parts: [{ amount: 60, currency: "usd", type: "stripe_fee" }],
      });

      await keep({
        ...provider,
        components: [debitOf(paid), corrected, unsupported, ordinary],
      });

      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", amount_minor: 3764 },
        cost_evidence: {
          cost_count: 1,
          total_minor: null,
          missing: 1,
          differs: 1,
          unclassified: 1,
        },
      });
      await expect(readCosts([absent.id, changed.id])).resolves.toMatchObject([
        { state: "not_read", cost_minor: null },
        { state: "cost", cost_minor: 60 },
      ]);
    });

    it("withholds costs for contradictory transfer IDs until the payout clears them", async () => {
      const incorrect = component();
      const failure = component();

      const paid = payout({
        amount: 941,
        balance_transaction: incorrect.id,
        failure_balance_transaction: failure.id,
      });

      await keep({
        components: [incorrect, failure],
        payouts: [paid],
        members: { [paid.id]: [] },
      });

      await expect(
        readCosts([incorrect.id, failure.id]),
      ).resolves.toMatchObject([
        { state: "transfer_conflict", cost_minor: null },
        { state: "transfer_conflict", cost_minor: null },
      ]);

      await keep({
        components: [],
        payouts: [
          {
            ...paid,
            balance_transaction: null,
            failure_balance_transaction: null,
          },
        ],
        members: { [paid.id]: [] },
      });
      await expect(
        readCosts([incorrect.id, failure.id]),
      ).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
        { state: "cost", cost_minor: 59 },
      ]);
    });

    async function chargedReturn(side: Side = A) {
      const giving = await givingFor(db, side);
      const relief = await fundNamed(db, side, "Relief");
      const pi = await giving.cardGift([{ amount: 1000, fund: relief }]);

      return component({ payment_intent: pi });
    }

    function failedPayout(returnId: string, created: number) {
      const failed = payout({
        amount: 941,
        status: "failed",
        created,
        failure_balance_transaction: returnId,
      });

      return { failed, original: component({ amount: 941, fee: 0 }) };
    }

    async function expectHeld(
      payoutId: string,
      transactionId: string,
      type: "charge" | "payout_failure" = "charge",
    ) {
      await expect(readCosts([transactionId])).resolves.toMatchObject([
        { state: "transfer_conflict", cost_minor: null },
      ]);
      await expect(detail(payoutId)).resolves.toMatchObject({
        payout: {
          state: "exact",
          transaction_count: 1,
          amount_minor: 941,
          difference_minor: 0,
        },
        cost_evidence: { total_minor: null, unclassified: 1 },
        composition: {
          funds: [],
          unattributed: [],
          own_fees_minor: 0,
          transaction_fees_minor: 0,
          other: [{ class: null, count: 1, amount_minor: 941 }],
          transactions: [
            {
              transaction_id: transactionId,
              class: null,
              reason: "identity_differs",
              contribution_id: null,
              parts: [],
              type,
              amount_minor: 1000,
              fee_minor: 59,
              net_minor: 941,
            },
          ],
        },
      });
    }

    it.each(["failed", "paid"])(
      "keeps the net but attributes no gift or cost for a named payout return when the %s list comes first",
      async (first) => {
        const movement = await chargedReturn();
        const paid = payout({ amount: 941 });

        const { failed, original } = failedPayout(
          movement.id,
          paid.created + (first === "failed" ? 60 : -60),
        );

        const lists = await keep({
          components: [debitOf(failed), debitOf(paid), original, movement],
          payouts: [failed, paid],
          members: { [failed.id]: [original], [paid.id]: [movement] },
        });

        expect(lists).toStrictEqual(
          first === "failed" ? [failed.id, paid.id] : [paid.id, failed.id],
        );
        await expectHeld(paid.id, movement.id);
      },
    );

    const payoutReturn = (payoutId: string, fee = 0) =>
      component({
        amount: 941 + fee,
        fee,
        type: "payout_failure",
        reporting_category: "payout_reversal",
        source_kind: "payout",
        source_id: payoutId,
        payment_intent: null,
      });

    it.each(["replaced", "cleared"])(
      "restores the gift and its cost after a late return claim is %s",
      async (correction) => {
        const movement = await chargedReturn();
        const paid = payout({ amount: 941, created: nowSeconds() - 60 * DAY });

        const { failed, original } = failedPayout(
          movement.id,
          nowSeconds() - DAY,
        );

        await keep({
          components: [debitOf(paid), movement],
          payouts: [paid],
          members: { [paid.id]: [movement] },
        });

        const before = await detail(paid.id);
        await role(db, null);

        const gift = await db.query<{ id: string }>(
          `SELECT id FROM public.donations
           WHERE tenant_id = $1 AND stripe_payment_intent_id = $2`,
          [A.tenant, movement.payment_intent],
        );

        expect(gift.rows).toHaveLength(1);
        expect(before).toMatchObject({
          composition: {
            funds: [{ name: "Relief", gifts_minor: 1000 }],
            transaction_fees_minor: 59,
            transactions: [{ contribution_id: gift.rows[0]?.id }],
          },
          cost_evidence: { total_minor: 59 },
        });

        const later = {
          components: [debitOf(failed), original],
          payouts: [failed],
          members: { [failed.id]: [original], [paid.id]: [movement] },
        };

        await expect(keep(later)).resolves.toContain(paid.id);
        await expectHeld(paid.id, movement.id);
        await expect(keep(later)).resolves.not.toContain(paid.id);

        const returned = payoutReturn(failed.id);
        const replacement = correction === "cleared" ? null : returned.id;

        const corrected = {
          ...later,
          components: replacement === null ? [] : [returned],
          payouts: [{ ...failed, failure_balance_transaction: replacement }],
        };

        await expect(keep(corrected)).resolves.toContain(paid.id);
        await expect(detail(paid.id)).resolves.toMatchObject({
          payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
          composition: before.composition,
          cost_evidence: { total_minor: 59, unclassified: 0 },
        });
        await expect(readCosts([movement.id])).resolves.toMatchObject([
          { state: "cost", cost_minor: 59 },
        ]);
        await expect(keep(corrected)).resolves.not.toContain(paid.id);
        await expect(keep(later)).resolves.toContain(paid.id);
        await expectHeld(paid.id, movement.id);

        const snapshots = await db.query(
          `SELECT s.revision, s.net::int AS net, m.declared_return AS held
             FROM private.settlement_snapshots AS s
             JOIN private.settlement_snapshot_members AS m
               ON (m.tenant_id, m.settlement_account_id, m.payout_id, m.snapshot_revision)
                = (s.tenant_id, s.settlement_account_id, s.payout_id, s.revision)
             JOIN private.settlement_components AS c
               ON (c.tenant_id, c.settlement_account_id, c.component_id, c.revision)
                = (m.tenant_id, m.settlement_account_id, m.component_id, m.component_revision)
            WHERE s.tenant_id = $1 AND s.payout_id = $2 AND c.component_id = $3
            ORDER BY s.revision`,
          [A.tenant, paid.id, movement.id],
        );

        expect(snapshots.rows).toStrictEqual([
          { revision: 1, net: 941, held: false },
          { revision: 2, net: 941, held: true },
          { revision: 3, net: 941, held: false },
          { revision: 4, net: 941, held: true },
        ]);

        const revisions = await db.query(
          `SELECT failure_balance_transaction_id AS claim
             FROM private.processor_payouts
            WHERE tenant_id = $1 AND payout_id = $2 ORDER BY revision`,
          [A.tenant, failed.id],
        );

        expect(revisions.rows).toStrictEqual([
          { claim: movement.id },
          { claim: replacement },
          { claim: movement.id },
        ]);
      },
    );

    it("recognizes a failed payment again when the payout corrects its return ID", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);

      const payment = component({
        payment_intent: pi,
        type: "payment",
        amount: 3000,
        fee: 0,
      });

      const reversal = component({
        amount: -3000,
        fee: 0,
        type: "payment_failure_refund",
        reporting_category: "charge_failure",
        source_id: payment.source_id,
        payment_intent: pi,
      });

      const paid = payout({ amount: 3000 });

      const { failed, original } = failedPayout(
        reversal.id,
        nowSeconds() - DAY,
      );

      const members = { [failed.id]: [original], [paid.id]: [payment] };

      await keep({
        components: [
          debitOf(failed),
          debitOf(paid),
          original,
          payment,
          reversal,
        ],
        payouts: [failed, paid],
        members,
      });
      await expect(readCosts([reversal.id])).resolves.toMatchObject([
        { state: "transfer_conflict" },
      ]);

      const returned = payoutReturn(failed.id);

      await keep({
        components: [returned],
        payouts: [{ ...failed, failure_balance_transaction: returned.id }],
        members,
      });
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", difference_minor: 0 },
        composition: {
          funds: [],
          unattributed: [
            { reason: "payment_failed", amount_minor: 3000, count: 1 },
          ],
          transactions: [
            { transaction_id: payment.id, reason: "payment_failed", parts: [] },
          ],
        },
      });
      await expect(readCosts([reversal.id])).resolves.toMatchObject([
        { state: "no_cost" },
      ]);
    });

    it("keeps every current claim across payouts until the last one is withdrawn", async () => {
      const movement = await chargedReturn();
      const paid = payout({ amount: 941 });
      const one = failedPayout(movement.id, nowSeconds() - DAY);
      const two = failedPayout(movement.id, nowSeconds() - DAY - 60);

      const members = {
        [one.failed.id]: [one.original],
        [two.failed.id]: [two.original],
        [paid.id]: [movement],
      };

      await keep({
        components: [
          debitOf(paid),
          movement,
          debitOf(one.failed),
          one.original,
          debitOf(two.failed),
          two.original,
        ],
        payouts: [one.failed, two.failed, paid],
        members,
      });
      await expectHeld(paid.id, movement.id);

      const clearSecond = { ...two.failed, failure_balance_transaction: null };

      await keep({
        components: [],
        payouts: [{ ...one.failed, failure_balance_transaction: null }],
        members,
      });
      await expectHeld(paid.id, movement.id);
      await keep({
        components: [],
        payouts: [clearSecond],
        unread: [two.failed.id],
        members,
      });
      await expectHeld(paid.id, movement.id);
      await keep({ components: [], payouts: [clearSecond], members });
      await expect(detail(paid.id)).resolves.toMatchObject({
        composition: {
          funds: [{ gifts_minor: 1000 }],
          transaction_fees_minor: 59,
        },
        cost_evidence: { total_minor: 59 },
      });
    });

    it("keeps the current debit ahead of a return and restores its cost only after both change", async () => {
      const movement = await chargedReturn();
      const paid = payout({ amount: 941 });

      const { failed, original } = failedPayout(
        movement.id,
        nowSeconds() - DAY,
      );

      const debited = payout({ amount: 941, balance_transaction: movement.id });

      const members = {
        [paid.id]: [movement],
        [failed.id]: [original],
        [debited.id]: [],
      };

      await keep({
        components: [debitOf(paid), movement, debitOf(failed), original],
        payouts: [failed, debited, paid],
        members,
      });
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: {
          state: "differs",
          transaction_count: 0,
          difference_minor: 941,
        },
        composition: { funds: [], transactions: [] },
      });

      await db.query(
        `UPDATE private.settlement_member_lists
            SET ask_after = ask_after - interval '1 hour'
          WHERE tenant_id = $1 AND payout_id = $2`,
        [A.tenant, paid.id],
      );

      const corrected = { ...debited, balance_transaction: "txn_real_debit" };

      await keep({
        components: [debitOf(corrected)],
        payouts: [corrected],
        members,
      });
      await expectHeld(paid.id, movement.id);

      await keep({
        components: [],
        payouts: [{ ...failed, failure_balance_transaction: null }],
        members,
      });
      await expect(
        readCosts([movement.id, corrected.balance_transaction]),
      ).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
        { state: "transfer", cost_minor: null },
      ]);
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: {
          funds: [{ gifts_minor: 1000 }],
          transaction_fees_minor: 59,
        },
        cost_evidence: { total_minor: 59 },
      });
    });

    it("keeps a pinned payout return out of fees after a payout stops naming it", async () => {
      const paid = payout({ amount: 941 });

      const { failed, original } = failedPayout(
        "txn_return",
        paid.created - DAY,
      );

      const movement = { ...payoutReturn(failed.id), id: "txn_return" };
      const fee = { ...ownFee(-941, movement.created), id: movement.id };
      const components = [debitOf(failed), debitOf(paid), original, movement];
      const members = { [failed.id]: [original], [paid.id]: [fee] };
      await keep({ components, payouts: [failed, paid], members });
      await keep({
        components,
        payouts: [{ ...failed, failure_balance_transaction: null }, paid],
        members,
      });
      await expect(readCosts([movement.id])).resolves.toMatchObject([
        { state: "transfer", cost_minor: null },
      ]);
      await expect(detail(paid.id)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: {
          funds: [],
          own_fees_minor: 0,
          transaction_fees_minor: 0,
          other: [{ class: null, count: 1, amount_minor: 941 }],
          transactions: [{ class: null, reason: "identity_differs" }],
        },
      });
    });

    async function withdrawnReturn() {
      const charge = await chargedReturn();
      const paid = payout({ amount: 941, created: charge.created });
      const { failed, original } = failedPayout(charge.id, paid.created - DAY);

      const movement = {
        ...payoutReturn(failed.id, 59),
        id: charge.id,
        created: charge.created,
      };

      const components = [debitOf(failed), debitOf(paid), original, movement];
      const members = { [failed.id]: [original], [paid.id]: [movement] };

      await keep({ components, payouts: [failed, paid], members });
      await expectHeld(paid.id, movement.id, "payout_failure");

      const cleared = { ...failed, failure_balance_transaction: null };

      await expect(
        keep({ components, payouts: [cleared, paid], members }),
      ).resolves.toContain(paid.id);
      await expectHeld(paid.id, movement.id, "payout_failure");

      const corrected = {
        components: [charge],
        payouts: [cleared, paid],
        members: { ...members, [paid.id]: [charge] },
      };

      return { charge, corrected, movement, paid };
    }

    async function expectReleased(payoutId: string, transactionId: string) {
      await expect(readCosts([transactionId])).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
      ]);
      await expect(detail(payoutId)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: {
          funds: [{ name: "Relief", gifts_minor: 1000 }],
          other: [],
          own_fees_minor: 0,
          transaction_fees_minor: 59,
          transactions: [{ transaction_id: transactionId, class: "charge" }],
        },
        cost_evidence: { cost_count: 1, total_minor: 59, unclassified: 0 },
      });
    }

    it("holds a fee-bearing return after claim withdrawal until both reads identify a charge", async () => {
      const { charge, corrected, paid } = await withdrawnReturn();

      await expect(keep(corrected)).resolves.toContain(paid.id);
      await expectReleased(paid.id, charge.id);
    });

    it.each(["charge", "return"])(
      "does not release a gift or its fee when conflicting balance pages end with the %s",
      async (last) => {
        const { charge, corrected, movement, paid } = await withdrawnReturn();
        const id = await accountId(db, A.account);
        const initial = await start(db, id);

        const pages =
          last === "charge"
            ? [movement, debitOf(paid), charge]
            : [charge, debitOf(paid), movement];

        let answer = initial;

        for (const [index, item] of pages.entries()) {
          answer = await record(
            db,
            id,
            initial.ticket,
            listed(A.account, nextOf(answer), [item], index < pages.length - 1),
          );
        }

        while (answer.next !== null) {
          expect(answer.outcome).toBe("kept");
          expect(nextOf(answer).stage).not.toBe("balance");
          answer = await record(
            db,
            id,
            initial.ticket,
            answerOf(A.account, nextOf(answer), corrected),
          );
        }

        expect(answer.outcome).toBe("kept");
        await expectHeld(paid.id, charge.id);
        await keep({ ...corrected, components: [] });
        await expectHeld(paid.id, charge.id);

        await keep({
          ...corrected,
          components: [charge, debitOf(paid)],
          pageSize: 1,
        });
        await expectReleased(paid.id, charge.id);
      },
    );

    async function finishHistoricalPass(
      id: string,
      ticket: unknown,
      page: Awaited<ReturnType<typeof record>>,
      provider: Provider,
    ) {
      let answer = page;

      while (answer.next !== null) {
        expect(answer.outcome).toBe("kept");
        const next = nextOf(answer);
        const debit = provider.payouts.find((p) => p.id === next.payout);
        const body = answerOf(A.account, next, provider);

        answer = await record(
          db,
          id,
          ticket,
          debit && isRecord(answer.next) && "debit_id" in answer.next
            ? { ...body, debit: { item: debitOf(debit), request_id: null } }
            : body,
        );
      }

      expect(answer.outcome).toBe("kept");
    }

    async function conflictingHistory(last: string) {
      const created = nowSeconds() - 4 * DAY;
      const charge = { ...(await chargedReturn()), created };
      const paid = payout({ amount: 941, created });

      const movement = {
        ...payoutReturn("po_earlier", 59),
        id: charge.id,
        created,
      };

      const provider = {
        components: [],
        payouts: [paid],
        members: { [paid.id]: [charge] },
      };

      const id = await accountId(db, A.account);
      const initial = await start(db, id);

      const items =
        last === "charge"
          ? [movement, debitOf(paid), charge]
          : [charge, debitOf(paid), movement];

      let answer = initial;

      for (const [index, item] of items.entries()) {
        answer = await record(
          db,
          id,
          initial.ticket,
          listed(A.account, nextOf(answer), [item], index < items.length - 1),
        );
      }

      await finishHistoricalPass(id, initial.ticket, answer, provider);
      await expectHeld(paid.id, charge.id);

      return { charge, id, paid, provider };
    }

    it.each(["charge", "return"])(
      "rechecks an older disputed return by ID outside the overlap after a final %s",
      async (last) => {
        const { charge, id, paid, provider } = await conflictingHistory(last);

        await keep(provider);
        await expectHeld(paid.id, charge.id);

        const retry = await start(db, id);
        const next = nextOf(retry);

        expect(next.created_gte).toBeGreaterThan(charge.created);
        expect(retry.next).toMatchObject({
          stage: "balance",
          starting_after: null,
          return_id: charge.id,
        });

        const answer = await record(db, id, retry.ticket, {
          ...listed(A.account, next, []),
          return_check: { item: charge, request_id: "req_historical" },
        });

        await finishHistoricalPass(id, retry.ticket, answer, provider);
        await expectReleased(paid.id, charge.id);

        const later = await start(db, id);

        expect(later.next).not.toHaveProperty("return_id");
        await role(db, null);

        const pins = await db.query(
          `SELECT requested_return, checked_return, pins
             FROM private.settlement_balance_pages
            WHERE tenant_id = $1 AND requested_return = $2
            ORDER BY read_started_at`,
          [A.tenant, charge.id],
        );

        expect(pins.rows).toMatchObject([
          { requested_return: charge.id, checked_return: null, pins: [] },
          {
            requested_return: charge.id,
            checked_return: {
              request_id: "req_historical",
              sha256: charge.sha256,
              revision: last === "charge" ? 2 : 4,
            },
            pins: [],
          },
        ]);
      },
    );

    it("accepts only the requested historical lookup and holds both totals on bad arithmetic", async () => {
      const { charge, id, paid } = await conflictingHistory("charge");
      const retry = await start(db, id);
      const { ticket } = retry;
      const page = listed(A.account, nextOf(retry), []);
      const lookup = { item: charge, request_id: null };

      for (const [extra, message] of [
        [{ return_id: charge.id }, "settlement_page_unasked"],
        [{ debit: lookup }, "settlement_page_unasked"],
        [{ return_check: null }, "settlement_page_malformed"],
        [{ return_check: { item: charge } }, "settlement_page_malformed"],
        [
          { return_check: { ...lookup, request_id: "bad" } },
          "settlement_page_malformed",
        ],
        [
          { return_check: { ...lookup, item: { ...charge, id: "txn_other" } } },
          "settlement_page_unasked",
        ],
        [
          {
            return_check: {
              ...lookup,
              item: { ...charge, source_livemode: true },
            },
          },
          "live_mode_refused",
        ],
      ] as const) {
        await expect(
          record(db, id, ticket, { ...page, ...extra }),
        ).resolves.toMatchObject({ refused: "22023", message });
      }

      await expect(
        record(db, id, ticket, {
          ...page,
          return_check: { ...lookup, item: { ...charge, net: 940 } },
        }),
      ).resolves.toMatchObject({ outcome: "arithmetic", object_id: charge.id });
      await expectHeld(paid.id, charge.id);
      await expect(start(db, id)).resolves.toMatchObject({
        next: { return_id: charge.id },
      });
    });

    it.each([
      { last: "failure", source: "charge" },
      { last: "return", source: "charge" },
      { last: "failure", source: "dispute" },
      { last: "return", source: "dispute" },
    ])(
      "checks a $source source while a disputed reversal ends with the $last",
      async ({ last, source }) => {
        const charge = await chargedReturn();
        const paid = payout({ amount: 941 });

        const failure = component({
          amount: -1000,
          fee: 0,
          type: "payment_failure_refund",
          reporting_category: "charge_failure",
          source_id: source === "charge" ? charge.source_id : "dp_example",
          source_kind: source,
          payment_intent: charge.payment_intent,
        });

        const movement = { ...payoutReturn("po_elsewhere"), id: failure.id };
        const provider = providerOf({ paid, members: [charge] });

        const checkGift = async () => {
          if (source === "dispute") {
            await expectReleased(paid.id, charge.id);

            return;
          }

          await expect(detail(paid.id)).resolves.toMatchObject({
            composition: {
              funds: [],
              transactions: [{ transaction_id: charge.id, parts: [] }],
            },
          });
        };

        await keep({
          ...provider,
          components: [...provider.components, failure],
        });
        await checkGift();

        const id = await accountId(db, A.account);
        const initial = await start(db, id);

        const pages =
          last === "failure"
            ? [movement, debitOf(paid), failure]
            : [failure, debitOf(paid), movement];

        let answer = initial;

        for (const [index, item] of pages.entries()) {
          answer = await record(
            db,
            id,
            initial.ticket,
            listed(A.account, nextOf(answer), [item], index < pages.length - 1),
          );
        }

        await finishHistoricalPass(id, initial.ticket, answer, provider);
        await checkGift();
        await keep(provider);
        await checkGift();

        await keep({
          ...provider,
          components: [...provider.components, movement],
        });
        await expectReleased(paid.id, charge.id);
      },
    );

    it.each([
      {
        field: "fee breakdown",
        change: {
          fee_parts: [
            { amount: 40, currency: "usd", type: "stripe_fee" },
            { amount: 19, currency: "usd", type: "tax" },
          ],
        },
      },
      { field: "availability", change: { available_on: nowSeconds() } },
      { field: "creation time", change: { created: nowSeconds() - 5 * DAY } },
      { field: "exchange rate", change: { exchange_rate: "1.02" } },
      { field: "source ID", change: { source_id: null } },
    ])(
      "rereads an older payout list when only the $field differs",
      async ({ change, field }) => {
        const { charge, id, paid, provider } =
          await conflictingHistory("return");

        const retry = await start(db, id);
        const corrected = { ...charge, ...change };

        const answer = await record(db, id, retry.ticket, {
          ...listed(A.account, nextOf(retry), []),
          return_check: { item: corrected, request_id: "req_revised" },
        });

        await finishHistoricalPass(id, retry.ticket, answer, provider);

        const expected =
          field === "fee breakdown"
            ? { composition: { funds: [], transaction_fees_minor: 0 } }
            : {};

        await expect(detail(paid.id)).resolves.toMatchObject({
          ...expected,
          cost_evidence: { total_minor: null, differs: 1 },
        });

        await expect(
          keep({ ...provider, members: { [paid.id]: [corrected] } }),
        ).resolves.toContain(paid.id);
        await expectReleased(paid.id, charge.id);
      },
    );

    it("holds a listed gift and fee when a historical read agrees only on the net", async () => {
      const { charge, id, paid, provider } = await conflictingHistory("return");
      const retry = await start(db, id);

      const corrected = {
        ...charge,
        amount: 941,
        fee: 0,
        fee_parts: [],
      };

      expect(retry.next).toHaveProperty("return_id", charge.id);

      const answer = await record(db, id, retry.ticket, {
        ...listed(A.account, nextOf(retry), []),
        return_check: { item: corrected, request_id: "req_revised" },
      });

      await finishHistoricalPass(id, retry.ticket, answer, provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        cost_evidence: { total_minor: null, differs: 1 },
        composition: {
          funds: [],
          transaction_fees_minor: 0,
          transactions: [{ reason: "identity_differs", parts: [] }],
        },
      });
    });

    it("keeps the return conflict across rollout while a balance pass is open", async () => {
      const created = nowSeconds() - 4 * DAY;
      const charge = { ...(await chargedReturn()), created };
      const paid = payout({ amount: 941, created });
      const provider = providerOf({ paid, members: [charge] });
      const id = await accountId(db, A.account);
      const initial = await start(db, id);

      await db.query(
        `WITH prior AS (
           UPDATE private.settlement_accounts
              SET pass_pages = 1, pass_cursor = $3, pass_cursor_created = to_timestamp($4)
            WHERE tenant_id = $1 AND provider_account_id = $2
            RETURNING tenant_id, id
         )
         INSERT INTO private.settlement_components
           (tenant_id, settlement_account_id, component_id, revision, amount, fee, net, currency,
            balance_type, type, reporting_category, first_status, provider_created_at, available_on,
            source_id, source_kind, fee_parts, evidence_sha256, recorded_at)
         SELECT tenant_id, id, $3, 1, 941, 0, 941, 'usd', 'payments', 'payout_failure',
                 'payout_reversal', 'pending', to_timestamp($4), now(), 'po_earlier',
                 'payout', '[]', $5, now() FROM prior`,
        [A.tenant, A.account, charge.id, created, "a".repeat(64)],
      );

      const middle = await record(
        db,
        id,
        initial.ticket,
        listed(
          A.account,
          { ...nextOf(initial), starting_after: charge.id },
          [debitOf(paid)],
          true,
        ),
      );

      const page = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(middle), [charge]),
      );

      await finishHistoricalPass(id, initial.ticket, page, provider);
      await expectHeld(paid.id, charge.id);
      const retry = await start(db, id);
      expect(retry.next).toHaveProperty("return_id", charge.id);
    });

    it("gives another old return a turn after an unanswered lookup", async () => {
      const id = await accountId(db, A.account);
      const initial = await start(db, id);
      const created = nowSeconds() - 4 * DAY;
      const first = component({ id: "txn_first", created });
      const second = component({ id: "txn_second", created });
      const provider = { components: [], payouts: [] };

      const history = [
        { ...payoutReturn("po_one", 59), created, id: first.id },
        { ...payoutReturn("po_two", 59), created, id: second.id },
        first,
        second,
      ];

      let answer = initial;

      for (const [index, item] of history.entries()) {
        answer = await record(
          db,
          id,
          initial.ticket,
          listed(A.account, nextOf(answer), [item], index < history.length - 1),
        );
      }

      await finishHistoricalPass(id, initial.ticket, answer, provider);

      const skipped = await start(db, id);

      expect(skipped.next).toHaveProperty("return_id", first.id);

      const omitted = await record(
        db,
        id,
        skipped.ticket,
        listed(A.account, nextOf(skipped), []),
      );

      await expect(
        record(db, id, skipped.ticket, {
          ...answerOf(A.account, nextOf(omitted), provider),
          return_check: { item: first, request_id: null },
        }),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_unasked",
      });
      await finishHistoricalPass(id, skipped.ticket, omitted, provider);

      const next = await start(db, id);

      expect(next.next).toHaveProperty("return_id", second.id);

      const checked = await record(db, id, next.ticket, {
        ...listed(A.account, nextOf(next), []),
        return_check: { item: second, request_id: null },
      });

      await finishHistoricalPass(id, next.ticket, checked, provider);
      await expect(start(db, id)).resolves.toMatchObject({
        next: { return_id: first.id },
      });
    });

    it("counts a fee-free return once as a transfer before and after claim withdrawal", async () => {
      const paid = payout({ amount: 941 });

      const { failed, original } = failedPayout(
        "txn_return",
        paid.created - DAY,
      );

      const movement = { ...payoutReturn(failed.id), id: "txn_return" };
      const components = [debitOf(failed), debitOf(paid), original, movement];
      const members = { [failed.id]: [original], [paid.id]: [movement] };
      const cleared = { ...failed, failure_balance_transaction: null };

      for (const earlier of [failed, cleared]) {
        await expect(
          keep({ components, payouts: [earlier, paid], members }),
        ).resolves.toContain(paid.id);
        await expect(readCosts([movement.id])).resolves.toMatchObject([
          { state: "transfer", cost_minor: null },
        ]);
        await expect(detail(paid.id)).resolves.toMatchObject({
          payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
          composition: {
            funds: [],
            transaction_fees_minor: 0,
            own_fees_minor: 0,
            other: [{ class: "payout_reversal", count: 1, amount_minor: 941 }],
          },
          cost_evidence: { cost_count: 0, total_minor: 0, unclassified: 0 },
        });
      }
    });

    it("keeps a gift and its cost when only another account names the return", async () => {
      const movement = await chargedReturn(B);
      const paid = payout({ amount: 941 });

      const { failed, original } = failedPayout(
        movement.id,
        paid.created - DAY,
      );

      await keep({
        components: [debitOf(failed), original],
        payouts: [failed],
        members: { [failed.id]: [original] },
      });
      await keep(
        {
          components: [debitOf(paid), movement],
          payouts: [paid],
          members: { [paid.id]: [movement] },
        },
        B,
      );

      await expect(detail(paid.id, B)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
        composition: {
          funds: [{ gifts_minor: 1000 }],
          transaction_fees_minor: 59,
        },
        cost_evidence: { total_minor: 59, unclassified: 0 },
      });
    });

    it("holds an embedded cost on a payout for review without counting the debit as a fee", async () => {
      const paid = payout({ amount: 1000 });

      const debit = component({
        ...debitOf(paid),
        amount: -950,
        fee: 50,
        fee_parts: [{ amount: 50, currency: "usd", type: "stripe_fee" }],
      });

      await keep({ components: [debit], payouts: [] });

      await expect(readCosts([debit.id])).resolves.toMatchObject([
        { state: "transfer_conflict", cost_minor: null },
      ]);
    });

    it("replaces the current cost on a provider correction while retaining both source observations", async () => {
      const first = component();

      const revised = component({
        id: first.id,
        created: first.created,
        available_on: first.available_on,
        amount: first.amount,
        source_id: first.source_id,
        payment_intent: first.payment_intent,
        fee: 60,
      });

      await keep({ components: [first], payouts: [] });
      await keep({ components: [revised], payouts: [] });
      await keep({ components: [revised], payouts: [] });
      await expect(readCosts([first.id])).resolves.toMatchObject([
        { revision: 2, amount: 1000, net: 940, cost_minor: 60 },
      ]);

      const saved = await db.query(
        "SELECT revision, fee::int FROM private.settlement_components WHERE tenant_id = $1 AND component_id = $2 ORDER BY revision",
        [A.tenant, first.id],
      );

      expect(readRows(saved.rows)).toStrictEqual([
        { revision: 1, fee: 59 },
        { revision: 2, fee: 60 },
      ]);
    });

    it("leaves no cost on an ordinary zero-fee payment and keeps standalone tax and unlinked charges off supported funds", async () => {
      const free = component({ fee: 0 });

      const tax = {
        ...ownFee(125, nowSeconds() - DAY),
        type: "tax_fee",
        reporting_category: "tax",
      };

      const unlinked = component({
        source_kind: null,
        source_id: null,
        source_livemode: null,
        payment_intent: null,
      });

      const items = [free, tax, unlinked];
      await keep({ components: items, payouts: [] });
      await expect(
        readCosts(items.map((item) => item.id)),
      ).resolves.toMatchObject([
        { state: "no_cost", cost_minor: null },
        { state: "cost", class: "tax", cost_minor: 125, ordinary_fee_minor: 0 },
        { state: "cost", cost_minor: 59, ordinary_fee_minor: 0 },
      ]);
    });

    it("does not let a credit hide an unclassified charge that happens to add to zero", async () => {
      const netted = component({
        fee: 0,
        fee_parts: [
          { amount: 59, currency: "usd", type: "stripe_fee" },
          { amount: -59, currency: "usd", type: "tax" },
        ],
      });

      await keep({ components: [netted], payouts: [] });
      await expect(readCosts([netted.id])).resolves.toMatchObject([
        { state: "mixed_signs", cost_minor: null, ordinary_fee_minor: null },
      ]);
    });

    it("finds 27.06 of costs in the two printed payouts without treating either debit or the refund as a cost", async () => {
      const { first, second } = await twoPayouts(db, A);
      const provider = providerOf(first, second);
      await keep(provider);
      const ids = provider.components.map((item) => item.id);
      const costs = await readCosts([...ids, ...ids]);
      expect(costs).toMatchObject([
        { state: "transfer", cost_minor: null },
        {
          state: "cost",
          amount: 10_000,
          fee: 320,
          net: 9680,
          cost_minor: 320,
          ordinary_fee_minor: 320,
        },
        { state: "cost", cost_minor: 175 },
        { state: "cost", cost_minor: 103 },
        {
          state: "cost",
          class: "provider_fee",
          fee: 0,
          amount: -200,
          cost_minor: 200,
          ordinary_fee_minor: 0,
        },
        { state: "transfer", cost_minor: null },
        { state: "cost", cost_minor: 146 },
        { state: "cost", cost_minor: 262 },
        { state: "no_cost", class: "refund", cost_minor: null },
        {
          state: "cost",
          cost_role: "dispute_fee",
          cost_minor: 1500,
          ordinary_fee_minor: 0,
        },
      ]);
      expect(
        costs
          .filter((c) => c.state === "cost")
          .reduce((sum, c) => sum + Number(c.cost_minor), 0),
      ).toBe(2706);
    });

    it("holds only the unsupported, repeated, contradictory or mismatched occurrences", async () => {
      const at = nowSeconds() - DAY;

      const fee = (amount: number, type = "stripe_fee", currency = "usd") => ({
        amount,
        currency,
        type,
      });

      const items = [
        component({ reporting_category: "future" }),
        component({ fee_parts: [fee(59, "future")] }),
        component({ fee_parts: [fee(59, "stripe_fee", "eur")] }),
        component({ fee_parts: [fee(58)] }),
        component({ fee_parts: [] }),
        component({ fee: 60, fee_parts: [fee(30), fee(30)] }),
        component({
          ...ownFee(100, at),
          fee: 25,
          net: -125,
          fee_parts: [fee(25)],
        }),
        component({
          fee_parts: [fee(40), fee(14, "tax"), fee(5, "application_fee")],
        }),
      ];

      await keep({ components: items, payouts: [] });
      const results = await readCosts(items.map((item) => item.id));
      expect(results.map((row) => row.state)).toStrictEqual([
        "unknown_kind",
        "unknown_part",
        "other_currency",
        "fee_differs",
        "fee_differs",
        "repeated_part",
        "two_costs",
        "cost",
      ]);

      for (const row of results.slice(0, -1)) {
        expect(row).toMatchObject({
          cost_minor: null,
          ordinary_fee_minor: null,
          cost_role: null,
        });
      }

      expect(results.at(-1)).toMatchObject({
        cost_minor: 59,
        ordinary_fee_minor: 40,
      });
    });

    it("uses one independent balance fact even without a payout and never crosses accounts", async () => {
      const payment = component();
      const other = component({ id: payment.id, fee: 77 });
      await keep({ components: [payment], payouts: [] });
      await keep({ components: [other], payouts: [] }, B);
      await expect(readCosts([payment.id])).resolves.toMatchObject([
        {
          revision: 1,
          cost_minor: 59,
          provider_account_id: A.account,
          currency: "usd",
          livemode: false,
          legal_entity_id: A.entity,
          source_id: payment.source_id,
          cost_role: "processor_fee",
        },
      ]);
      await expect(readCosts([payment.id], B, A)).resolves.toStrictEqual([]);
      await expect(readCosts([payment.id], B, B)).resolves.toMatchObject([
        { cost_minor: 77 },
      ]);
    });

    it("returns the signs of standalone and embedded fee credits without inventing a negative expense on a gift", async () => {
      const separate = ownFee(-55, nowSeconds() - DAY);
      const embedded = component({ fee: -25 });
      await keep({ components: [separate, embedded], payouts: [] });
      await expect(
        readCosts([separate.id, embedded.id]),
      ).resolves.toMatchObject([
        { state: "cost", cost_minor: -55, ordinary_fee_minor: 0 },
        { state: "cost", cost_minor: -25, ordinary_fee_minor: 0 },
      ]);
    });
  },
);
