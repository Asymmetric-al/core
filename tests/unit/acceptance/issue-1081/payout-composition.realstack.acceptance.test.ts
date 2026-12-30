import * as fc from "fast-check";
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
  DAY,
  FAIL,
  accountId,
  answerOf,
  command,
  component,
  countOf,
  failedList,
  hint,
  kept as settlementFacts,
  listed as balancePage,
  memberPage,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  record,
  said,
  sha,
  start,
  state,
} from "../issue-1080/settlement-kit";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  addAccount,
  confirming,
  send,
  takingBack,
} from "../issue-1086/bank-evidence-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  READ_PAYOUT,
  READ_PAYOUTS,
  askPayout,
  charge,
  copiesOfGift,
  debitOf,
  disputed,
  givingFor,
  ownFee,
  providerOf,
  readPayout,
  readPayouts,
  refunded,
  shares,
  twoPayouts,
  wholeOf,
} from "./payout-story";

async function fastestOfThree<Answer>(read: () => Promise<Answer>) {
  const times: number[] = [];

  while (times.length < 3) {
    const from = performance.now();
    await read();
    times.push(performance.now() - from);
  }

  return Math.min(...times);
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1081: what each payout is made of",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let A: Side;
    let B: Side;
    let id: string;
    let finance: Staff;

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("BEGIN");
      ({ A, B } = await seedTwoTenants(db));
      id = await accountId(db, A.account);
      finance = await staff(db, A, "finance");
      await grantAllEntities(db, finance);
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
    });

    it("shows two payouts by gift and Fund, to the cent", async () => {
      const { first, second } = await twoPayouts(db, A);

      const { answer } = await readAll(
        db,
        id,
        A.account,
        providerOf(first, second),
      );

      expect(answer).toMatchObject({ outcome: "kept", next: null });

      const one = await readPayout(db, finance, first.paid.id, {
        entity: A.entity,
      });

      expect(one).toMatchObject({ outcome: "found" });
      expect(one.payout).toMatchObject({
        amount_minor: 16_702,
        state: "exact",
        problems: [],
        difference_minor: 0,
        transaction_count: 4,
      });
      expect(shares(one)).toStrictEqual({
        "Clean water": { gifts: 8500, refunds: 0, disputes: 0, total: 8500 },
        "School meals": { gifts: 4000, refunds: 0, disputes: 0, total: 4000 },
        "Teacher training": {
          gifts: 5000,
          refunds: 0,
          disputes: 0,
          total: 5000,
        },
      });
      expect(one.composition).toMatchObject({
        transaction_fees_minor: 598,
        own_fees_minor: 200,
        unattributed: [],
        other: [],
      });
      expect(wholeOf(one)).toBe(16_702);

      const two = await readPayout(db, finance, second.paid.id, {
        entity: A.entity,
      });

      expect(two.payout).toMatchObject({
        amount_minor: 6592,
        state: "exact",
        difference_minor: 0,
        transaction_count: 4,
      });
      expect(shares(two)).toStrictEqual({
        "Clean water": {
          gifts: 2499,
          refunds: -600,
          disputes: -2500,
          total: -601,
        },
        "School meals": {
          gifts: 4000,
          refunds: -400,
          disputes: 0,
          total: 3600,
        },
        "Teacher training": {
          gifts: 5501,
          refunds: 0,
          disputes: 0,
          total: 5501,
        },
      });
      expect(two.composition).toMatchObject({
        transaction_fees_minor: 1908,
        own_fees_minor: 0,
        unattributed: [],
        other: [],
      });
      expect(wholeOf(two)).toBe(6592);
    });

    const told = async (payoutId: string, who = finance) =>
      await readPayout(db, who, payoutId, { entity: A.entity });

    const pass = async (provider: Parameters<typeof readAll>[3]) =>
      await readAll(db, id, A.account, provider);

    const listsAsked = ({ asked }: Awaited<ReturnType<typeof pass>>) =>
      asked.flatMap((next) =>
        next.stage === "payout_members" ? [next.payout] : [],
      );

    const observationsOf = async (componentId: string) =>
      (await settlementFacts(db, "settlement_components", A.tenant)).filter(
        (item) => item.component_id === componentId,
      );

    async function waitFor(hours: number) {
      await db.query(
        `UPDATE private.settlement_member_lists
            SET ask_after = ask_after - make_interval(hours => $2)
          WHERE tenant_id = $1`,
        [A.tenant, hours],
      );
    }

    async function snapshotsOf(payoutId: string) {
      return readRows(
        (
          await db.query(
            `SELECT s.revision, s.problems, s.member_count, s.pages, s.net::int AS net,
                    s.evidence_sha256 AS sha256, d.net::int AS debit_net,
                    (SELECT count(*)::int FROM private.settlement_snapshot_members m
                      WHERE m.payout_id = s.payout_id AND m.snapshot_revision = s.revision) AS members
               FROM private.settlement_snapshots s
               LEFT JOIN private.settlement_components d
                 ON d.settlement_account_id = s.settlement_account_id
                AND d.component_id = s.debit_component_id AND d.revision = s.debit_revision
              WHERE s.payout_id = $1 ORDER BY s.revision`,
            [payoutId],
          )
        ).rows,
      );
    }

    async function debitReads(payoutId: string) {
      const result = await db.query(
        `SELECT r.provider_request_id, r.evidence_sha256, s.revision AS snapshot,
                r.component_revision, c.first_status
           FROM private.settlement_debit_reads AS r
           JOIN private.settlement_accounts AS a
             ON (a.tenant_id, a.id) = (r.tenant_id, r.settlement_account_id)
           JOIN private.settlement_components AS c
             ON (c.tenant_id, c.settlement_account_id, c.component_id, c.revision)
              = (r.tenant_id, r.settlement_account_id, r.component_id, r.component_revision)
           LEFT JOIN private.settlement_snapshots AS s
             ON (s.tenant_id, s.settlement_account_id, s.payout_id, s.list_started_at)
              = (r.tenant_id, r.settlement_account_id, r.payout_id, r.list_started_at)
          WHERE r.tenant_id = $1 AND a.provider_account_id = $2 AND r.payout_id = $3
          ORDER BY r.list_started_at`,
        [A.tenant, A.account, payoutId],
      );

      return readRows(result.rows);
    }

    const plain = (amount: number, members: ComponentFacts[]) => ({
      paid: payout({ amount }),
      members,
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

    it("shows a difference of one cent and never spreads it", async () => {
      const { second } = await twoPayouts(db, A);
      const paid = { ...second.paid, amount: 6593 };
      await pass(providerOf({ ...second, paid }));
      const off = await told(paid.id);
      expect(off.payout).toMatchObject({
        state: "differs",
        problems: ["sum_differs"],
        difference_minor: 1,
      });
      expect(wholeOf(off)).toBe(6592);
      expect(shares(off)["Clean water"]).toMatchObject({ total: -601 });
    });

    it.each([
      [
        "its own movement isn't there",
        "debit_missing",
        (told_: ReturnType<typeof plain>) => ({
          ...providerOf(told_),
          components: told_.members,
          members: { [told_.paid.id]: told_.members },
        }),
      ],
      [
        "its own movement takes out another amount",
        "debit_differs",
        (told_: ReturnType<typeof plain>) => ({
          ...providerOf(told_),
          components: [debitOf(told_.paid, -940), ...told_.members],
          members: { [told_.paid.id]: told_.members },
        }),
      ],
      [
        "the payout list shows the debit but the balance does not",
        "debit_missing",
        (told_: ReturnType<typeof plain>) => ({
          ...providerOf(told_),
          components: told_.members,
        }),
      ],
      [
        "the payout list shows the full debit but the balance debit is a cent short",
        "debit_differs",
        (told_: ReturnType<typeof plain>) => ({
          ...providerOf(told_),
          components: [debitOf(told_.paid, -940), ...told_.members],
        }),
      ],
      [
        "a movement has another balance type",
        "balance_type",
        (told_: ReturnType<typeof plain>) =>
          providerOf({
            ...told_,
            members: told_.members.map((m) => ({
              ...m,
              balance_type: "issuing",
            })),
          }),
      ],
    ])("doesn't prove a payout when %s", async (_why, problem, change) => {
      const member = component();
      const one = plain(941, [member]);
      await pass(change(one));
      const answer = await told(one.paid.id);
      expect(answer.composition).toMatchObject({
        transaction_fees_minor: 59,
        transactions: [
          {
            transaction_id: member.id,
            amount_minor: 1000,
            fee_minor: 59,
            net_minor: 941,
          },
        ],
      });
      expect(wholeOf(answer)).toBe(941);
      expect(answer.payout).toMatchObject({
        amount_minor: 941,
        transaction_count: 1,
        state: "differs",
        problems: [problem],
        difference_minor: 0,
      });
    });

    it("proves a payout when its debit appears only in the balance", async () => {
      const one = plain(941, [component()]);
      await pass({
        ...providerOf(one),
        members: { [one.paid.id]: one.members },
      });
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: "exact",
        problems: [],
        transaction_count: 1,
        difference_minor: 0,
      });
      expect(wholeOf(answer)).toBe(941);
    });

    it("uses the balance even when the list has a conflicting transfer and the source is an unexpanded ID", async () => {
      const one = plain(941, [component()]);

      const provider = {
        ...providerOf(one),
        components: [
          { ...debitOf(one.paid), source_kind: null, source_livemode: null },
          ...one.members,
        ],
        members: { [one.paid.id]: [debitOf(one.paid, -940), ...one.members] },
      };

      await pass(provider);
      expect((await told(one.paid.id)).payout).toMatchObject({
        state: "exact",
        transaction_count: 1,
        problems: [],
      });
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
      await expect(snapshotsOf(one.paid.id)).resolves.toMatchObject([
        { debit_net: -941, members: 1 },
      ]);
    });

    it.each([
      ["another payout", { source_id: "po_another" }],
      ["an unidentified source", { source_id: null, source_kind: null }],
      ["another source kind", { source_kind: "charge" }],
      ["another movement", { type: "refund", reporting_category: "refund" }],
      ["an unknown reporting category", { reporting_category: "new_kind" }],
    ])(
      "does not fall back to an older debit when the latest balance names %s",
      async (_why, change) => {
        const one = plain(941, [component()]);
        const provider = providerOf(one);
        await pass(provider);
        expect((await told(one.paid.id)).payout?.state).toBe("exact");
        await pass({
          ...provider,
          components: [{ ...debitOf(one.paid), ...change }, ...one.members],
        });
        expect((await told(one.paid.id)).payout).toMatchObject({
          state: "differs",
          problems: ["debit_differs"],
          difference_minor: 0,
        });
      },
    );

    it("cannot borrow a debit seen only on another payout's list", async () => {
      const one = plain(941, [component()]);
      const other = plain(-941, [debitOf(one.paid)]);
      await pass({ ...providerOf(other), components: [debitOf(other.paid)] });
      await pass({
        components: one.members,
        payouts: [one.paid],
        members: { [one.paid.id]: one.members },
      });
      expect((await told(one.paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_missing"],
        transaction_count: 1,
      });
    });

    it.each([
      ["confirmed", "transfer", "usd", "payments", true],
      ["confirmed", "fee", "usd", "payments", true],
      ["list-only", "transfer", "usd", "payments", true],
      ["list-only", "fee", "usd", "payments", true],
      ["list-only", "fee", "eur", "issuing", true],
      ["confirmed", "transfer", "eur", "issuing", false],
    ] as const)(
      "never counts a %s payout debit as another payout's fee when the %s is listed first (%s, %s, own debit present %s)",
      async (proof, first, currency, balanceType, hasOwnDebit) => {
        const confirmed = proof === "confirmed";
        const transfer = payout({ amount: 941 });

        const other = payout({
          amount: 941,
          created: transfer.created + (first === "transfer" ? -60 : 60),
        });

        const debit = debitOf(transfer);
        const gift = component({ amount: 941, fee: 0 });
        const giving = await givingFor(db, A);
        const pi = await giving.cardGift([{ amount: 1882 }]);
        const larger = charge(pi, 1882, 0, transfer.created - DAY);

        const fee = {
          ...ownFee(941, debit.created),
          id: debit.id,
          currency,
          balance_type: balanceType,
        };

        const result = await pass({
          components: [
            ...(confirmed ? [debit] : []),
            ...(hasOwnDebit ? [debitOf(other)] : []),
            gift,
            larger,
          ],
          payouts: [transfer, other],
          members: {
            [transfer.id]: confirmed ? [gift] : [debit, gift],
            [other.id]: [larger, fee],
          },
        });

        expect(listsAsked(result)).toStrictEqual(
          first === "transfer"
            ? [transfer.id, other.id]
            : [other.id, transfer.id],
        );

        const asTransfer = {
          from_balance: confirmed,
          type: "payout",
          source_id: transfer.id,
        };

        const asFee = {
          from_balance: false,
          type: "stripe_fee",
          currency,
          balance_type: balanceType,
        };

        await expect(observationsOf(debit.id)).resolves.toMatchObject(
          confirmed || first === "transfer"
            ? [asTransfer, asFee]
            : [asFee, asTransfer],
        );

        const original = await told(transfer.id);
        const charged = await told(other.id);
        expect(original.payout?.problems.includes("debit_missing")).toBe(
          !confirmed,
        );
        expect(original).toMatchObject({
          payout: { transaction_count: 1, difference_minor: 0 },
          composition: { own_fees_minor: 0 },
        });
        expect(
          charged,
          `The transfer payout reports "${original.payout?.state}"`,
        ).toMatchObject({
          payout: {
            state: "differs",
            difference_minor: -941,
            transaction_count: 1,
            problems: [
              ...(hasOwnDebit ? [] : ["debit_missing"]),
              "in_another_payout",
              "sum_differs",
            ],
          },
          composition: {
            funds: [{ gifts_minor: 1882, total_minor: 1882 }],
            own_fees_minor: 0,
            transaction_fees_minor: 0,
            other_currency_count: 0,
            transactions: [{ transaction_id: larger.id }],
            other: [],
          },
        });
      },
    );

    it("rechecks an old fee when a later payout names it as its debit", async () => {
      const transfer = payout({ amount: 941 });

      const original = payout({
        amount: 941,
        created: transfer.created - 60 * DAY,
      });

      const larger = component({ amount: 1882, fee: 0 });

      const fee = {
        ...ownFee(941, original.created),
        id: debitOf(transfer).id,
      };

      const members = { [original.id]: [larger, fee] };
      await pass({
        components: [debitOf(original), larger],
        payouts: [original],
        members,
      });
      expect((await told(original.id)).payout?.state).toBe("exact");
      await waitFor(25);
      const member = component({ amount: 941, fee: 0 });

      const observed = await pass({
        components: [member],
        payouts: [transfer],
        members: { ...members, [transfer.id]: [member] },
      });

      expect(listsAsked(observed)).toContain(original.id);
      await expect(told(original.id)).resolves.toMatchObject({
        payout: { state: "differs", difference_minor: -941 },
        composition: { own_fees_minor: 0 },
      });
    });

    it("supersedes a missing debit when the payout names another missing debit", async () => {
      const one = plain(941, [component()]);
      const changed = { ...one.paid, balance_transaction: "txn_replacement" };
      await pass({ ...providerOf(one), components: one.members });
      await waitFor(1);
      await pass({
        ...providerOf({ ...one, paid: changed }),
        components: one.members,
      });
      expect((await told(one.paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_missing"],
      });

      await expect(snapshotsOf(one.paid.id)).resolves.toMatchObject([
        { revision: 1, debit_net: null, problems: ["debit_missing"] },
        { revision: 2, debit_net: null, problems: ["debit_missing"] },
      ]);
    });

    it("keeps the independent debit through repeated pages and follows balance corrections", async () => {
      const member = component();
      const one = plain(941, [member]);
      const paid = one.paid.id;
      const listed = { ...providerOf(one), pageSize: 1 };

      const missing = {
        ...listed,
        components: [member],
        members: {
          [paid]: [{ ...debitOf(one.paid), balance_type: "issuing" }, member],
        },
      };

      expect(listsAsked(await pass(missing))).toStrictEqual([paid, paid]);
      const before = await snapshotsOf(paid);
      expect(before).toMatchObject([
        { pages: 2, members: 1, debit_net: null, problems: ["debit_missing"] },
      ]);
      await waitFor(1);
      expect(
        listsAsked(
          await pass({
            ...missing,
            members: { [paid]: [member, debitOf(one.paid)] },
          }),
        ),
      ).toStrictEqual([paid, paid]);
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(before);

      const short = {
        ...listed,
        components: [member, debitOf(one.paid, -940)],
      };

      await waitFor(2);
      await pass(short);
      const off = await snapshotsOf(paid);
      expect(off).toMatchObject([
        ...before,
        { revision: 2, debit_net: -940, problems: ["debit_differs"] },
      ]);
      await waitFor(4);
      expect(listsAsked(await pass(short))).toStrictEqual([paid, paid]);
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(off);
      await waitFor(8);
      await pass(listed);
      await expect(snapshotsOf(paid)).resolves.toMatchObject([
        ...off,
        { revision: 3, debit_net: -941, problems: [] },
      ]);
      expect((await told(paid)).payout?.state).toBe("exact");
      expect(listsAsked(await pass(listed))).toStrictEqual([]);
      expect(listsAsked(await pass(short))).toStrictEqual([paid, paid]);
      expect((await told(paid)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_differs"],
        transaction_count: 1,
        difference_minor: 0,
      });
    });

    it("keeps one snapshot when the balance repeats 940 and the list repeats 941", async () => {
      const member = component();
      const one = plain(941, [member]);

      const provider = {
        ...providerOf(one),
        components: [debitOf(one.paid), { ...member, fee: 60, net: 940 }],
      };

      await pass(provider);
      const before = await snapshotsOf(one.paid.id);
      expect(before).toMatchObject([{ revision: 1, net: 941, problems: [] }]);

      for (const hours of [1, 2]) {
        await waitFor(hours);
        expect(listsAsked(await pass(provider))).toStrictEqual([one.paid.id]);
        expect((await told(one.paid.id)).payout?.state).toBe("exact");
        await expect(snapshotsOf(one.paid.id)).resolves.toStrictEqual(before);
        await expect(
          countOf(
            db,
            "SELECT count(*)::int AS n FROM private.settlement_components WHERE component_id = $1",
            [member.id],
          ),
        ).resolves.toBe(2);
      }

      await pass({
        ...provider,
        components: [debitOf(one.paid), { ...member, fee: 61, net: 939 }],
      });

      const revisions = await db.query(
        `SELECT m.component_revision, m.balance_revision
           FROM private.settlement_snapshot_members AS m
          WHERE m.tenant_id = $1 AND m.payout_id = $2 AND m.component_id = $3
          ORDER BY m.snapshot_revision`,
        [A.tenant, one.paid.id, member.id],
      );

      expect(readRows(revisions.rows)).toStrictEqual([
        { component_revision: 2, balance_revision: 1 },
        { component_revision: 2, balance_revision: 3 },
      ]);
      await expect(snapshotsOf(one.paid.id)).resolves.toMatchObject([
        ...before,
        { revision: 2, net: 941, problems: [] },
      ]);
    });

    const chargeIdOnly = (movement: ComponentFacts) => ({
      ...movement,
      source_kind: null,
      source_livemode: null,
      payment_intent: null,
      sha256: sha(`${movement.id}/${movement.source_id}/unexpanded`),
    });

    it("uses the balance's PaymentIntent when the list gives only the same Charge ID for that transaction", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const paid = charge(pi, 3000, 117, nowSeconds() - 2 * DAY);
      const one = plain(2883, [chargeIdOnly(paid)]);
      const provider = providerOf(one);
      const debit = debitOf(one.paid);

      await pass({ ...provider, components: [debit] });
      const before = await told(one.paid.id);
      expect(before.composition).toMatchObject({
        funds: [],
        unattributed: [
          { reason: "not_in_giving", count: 1, amount_minor: 3000 },
        ],
        transactions: [
          { transaction_id: paid.id, contribution_id: null, parts: [] },
        ],
      });
      expect(wholeOf(before)).toBe(2883);

      await pass({ ...provider, components: [debit, paid] });
      const confirmed = await told(one.paid.id);
      expect(confirmed.payout).toMatchObject({
        state: "exact",
        difference_minor: 0,
        transaction_count: 1,
      });
      expect(confirmed.composition).toMatchObject({
        funds: [{ gifts_minor: 3000, total_minor: 3000 }],
        transaction_fees_minor: 117,
        unattributed: [],
        transactions: [
          {
            transaction_id: paid.id,
            reason: null,
            parts: [{ amount_minor: 3000 }],
          },
        ],
      });
      expect(
        confirmed.composition?.transactions[0]?.contribution_id,
      ).toBeTypeOf("string");
      expect(wholeOf(confirmed)).toBe(2883);
    });

    it.each([
      ["inside", 2],
      ["outside", 5],
    ] as const)(
      "keeps one snapshot for a Charge ID-only list %s the balance overlap",
      async (where, daysAgo) => {
        const giving = await givingFor(db, A);
        const pi = await giving.cardGift([{ amount: 3000 }]);
        const paid = charge(pi, 3000, 117, nowSeconds() - daysAgo * DAY);
        const one = plain(2883, [chargeIdOnly(paid)]);

        const provider = {
          ...providerOf(one),
          components: [debitOf(one.paid), paid],
        };

        expect(listsAsked(await pass(provider))).toStrictEqual([one.paid.id]);
        const before = await told(one.paid.id);
        expect(before.payout?.state).toBe("exact");
        expect(before.composition).toMatchObject({
          funds: [{ gifts_minor: 3000, total_minor: 3000 }],
          unattributed: [],
        });

        const again = await pass(provider);
        expect(again.answer).toMatchObject({ outcome: "kept", next: null });
        expect(listsAsked(again)).toStrictEqual(
          where === "inside" ? [one.paid.id] : [],
        );
        await expect(snapshotsOf(one.paid.id)).resolves.toHaveLength(1);
        await expect(told(one.paid.id)).resolves.toStrictEqual(before);
      },
    );

    it("keeps both payouts disputed without new revisions when only one list expands the same Charge", async () => {
      const expanded = component();
      const unexpanded = chargeIdOnly(expanded);

      const first = payout({ amount: 941 });
      const second = payout({ amount: 941, created: first.created - 60 });

      const provider = {
        components: [debitOf(first), debitOf(second), expanded],
        payouts: [first, second],
        members: { [first.id]: [expanded], [second.id]: [unexpanded] },
      };

      async function reread() {
        await waitFor(25);
        expect(listsAsked(await pass(provider))).toStrictEqual([
          first.id,
          second.id,
        ]);

        return {
          components: (await observationsOf(expanded.id)).length,
          firstSnapshots: (await snapshotsOf(first.id)).length,
          secondSnapshots: (await snapshotsOf(second.id)).length,
        };
      }

      await pass(provider);
      const facts = await observationsOf(expanded.id);
      expect(
        facts.map((item) => [
          item.source_id,
          item.source_kind,
          item.payment_intent_id,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [expanded.source_id, "charge", expanded.payment_intent],
          [expanded.source_id, null, null],
        ]),
      );

      const settled = await reread();
      const again = await reread();
      expect.soft(again).toStrictEqual(settled);

      for (const paid of [first, second]) {
        const result = await told(paid.id);
        expect
          .soft(
            result.payout,
            paid.id === first.id ? "Expanded Charge" : "Unexpanded Charge",
          )
          .toMatchObject({
            state: "differs",
            problems: ["in_another_payout"],
            difference_minor: 0,
          });
      }
    });

    const reversalOf = (payment: ComponentFacts, created: number) =>
      component({
        type: "payment_failure_refund",
        reporting_category: "charge_failure",
        amount: -payment.amount,
        fee: 0,
        created,
        source_id: payment.source_id,
        payment_intent: payment.payment_intent,
      });

    const disputeSource = { source_kind: "dispute", source_id: "dp_example" };

    it("leaves a charge with a dispute source unlinked despite a posted gift's PaymentIntent", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);

      const movement = {
        ...charge(pi, 3000, 117, nowSeconds() - 4 * DAY),
        ...disputeSource,
      };

      const one = plain(2883, [movement]);

      await pass(providerOf(one));
      const result = await told(one.paid.id);
      expect(result.composition).toMatchObject({
        funds: [],
        unattributed: [{ count: 1, amount_minor: 3000 }],
        transactions: [
          { transaction_id: movement.id, contribution_id: null, parts: [] },
        ],
      });
      expect(wholeOf(result)).toBe(2883);
    });

    it("keeps the genuine charge paid when a charge failure with a dispute source shares its PaymentIntent", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const at = nowSeconds() - 4 * DAY;
      const paid = charge(pi, 3000, 0, at);
      const failure = { ...reversalOf(paid, at + DAY), ...disputeSource };
      const one = plain(0, [failure, paid]);

      await pass(providerOf(one));
      const result = await told(one.paid.id);
      expect(result.composition).toMatchObject({
        funds: [{ gifts_minor: 3000, total_minor: 3000 }],
        unattributed: [{ count: 1, amount_minor: -3000 }],
        transactions: [
          { transaction_id: failure.id, contribution_id: null, parts: [] },
          {
            transaction_id: paid.id,
            reason: null,
            parts: [{ amount_minor: 3000 }],
          },
        ],
      });
      expect(wholeOf(result)).toBe(0);
    });

    it("credits the paid retry when only the list identifies the reversal's Charge", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const at = nowSeconds() - 4 * DAY;
      const failed = { ...charge(pi, 3000, 0, at), type: "payment" };
      const reversal = reversalOf(failed, at + 60);
      const retry = { ...charge(pi, 3000, 0, at + 120), type: "payment" };
      const one = plain(3000, [retry, reversal, failed]);

      const missing = {
        ...chargeIdOnly(reversal),
        source_id: null,
        sha256: sha(`${reversal.id}/missing-source`),
      };

      await pass({
        ...providerOf(one),
        components: [debitOf(one.paid), failed, missing, retry],
      });
      const result = await told(one.paid.id);
      expect(result.payout?.state).toBe("exact");
      expect(result.composition).toMatchObject({
        funds: [{ gifts_minor: 3000, total_minor: 3000 }],
        unattributed: [{ reason: "payment_failed", count: 2, amount_minor: 0 }],
        transactions: [
          {
            transaction_id: retry.id,
            reason: null,
            parts: [{ amount_minor: 3000 }],
          },
          { transaction_id: reversal.id, reason: "payment_failed", parts: [] },
          { transaction_id: failed.id, reason: "payment_failed", parts: [] },
        ],
      });
      expect(wholeOf(result)).toBe(3000);
    });

    const repeatedAttempt = (transactionId: string) => ({
      funds: [],
      unattributed: [{ reason: "repeated", count: 1, amount_minor: 3000 }],
      transactions: [
        {
          transaction_id: transactionId,
          amount_minor: 3000,
          reason: "repeated",
          parts: [],
        },
      ],
    });

    it.each(["matching", "other"])(
      "withholds a separate charge when two lists disagree on one transaction's PaymentIntent (%s list first)",
      async (firstListed) => {
        const giving = await givingFor(db, A);
        const pi = await giving.cardGift([{ amount: 3000 }]);
        const at = nowSeconds() - 4 * DAY;
        const matching = charge(pi, 3000, 0, at);
        const separate = charge(pi, 3000, 0, at + 60);

        const other = {
          ...matching,
          payment_intent: await giving.cardGift([{ amount: 3000 }]),
          sha256: sha(`${matching.id}/other-payment`),
        };

        const first = payout({ amount: 3000 });
        const second = payout({ amount: 3000, created: first.created - 60 });
        const third = payout({ amount: 3000, created: first.created - 120 });
        const matchingFirst = firstListed === "matching";

        const read = await pass({
          components: [
            debitOf(first),
            debitOf(second),
            debitOf(third),
            separate,
          ],
          payouts: [first, second, third],
          members: {
            [first.id]: [matchingFirst ? matching : other],
            [second.id]: [matchingFirst ? other : matching],
            [third.id]: [separate],
          },
        });

        expect(listsAsked(read)).toStrictEqual([first.id, second.id, third.id]);
        const result = await told(third.id);
        expect(result.payout?.state).toBe("exact");
        expect(result.composition).toMatchObject(repeatedAttempt(separate.id));
        expect(wholeOf(result)).toBe(3000);
      },
    );

    it("withholds the third attempt when two lists name different Charges for one reversal of the same PaymentIntent", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const at = nowSeconds() - 4 * DAY;
      const first = charge(pi, 3000, 0, at);
      const second = charge(pi, 3000, 0, at + 60);
      const third = charge(pi, 3000, 0, at + 120);
      const reversal = reversalOf(first, at + DAY);

      const conflicting = {
        ...reversal,
        source_id: second.source_id,
        sha256: sha(`${reversal.id}/${second.source_id}`),
      };

      const left = plain(0, [reversal, first]);
      const right = plain(0, [conflicting, second]);
      const retry = plain(3000, [third]);
      const provider = providerOf(left, right, retry);
      await pass({
        ...provider,
        components: provider.components.filter(
          (item) => item.id !== reversal.id,
        ),
      });

      for (const { paid } of [left, right]) {
        const disputedPayout = await told(paid.id);
        expect(disputedPayout.payout).toMatchObject({
          state: "differs",
          problems: ["in_another_payout"],
          transaction_count: 2,
          difference_minor: 0,
        });
        expect(disputedPayout.composition?.funds).toStrictEqual([]);
        expect(wholeOf(disputedPayout)).toBe(0);
      }

      const result = await told(retry.paid.id);
      expect(result.payout).toMatchObject({
        state: "exact",
        transaction_count: 1,
        difference_minor: 0,
      });
      expect(result.composition).toMatchObject(repeatedAttempt(third.id));
      expect(wholeOf(result)).toBe(3000);
    });

    it("withholds both attempts when a list calls another payout's named debit a charge failure", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const at = nowSeconds() - 4 * DAY;
      const first = charge(pi, 3000, 0, at);
      const second = charge(pi, 3000, 0, at + 60);
      const original = payout({ amount: 3000 });
      const retry = payout({ amount: 3000 });

      const claimedFailure = {
        ...reversalOf(first, at + DAY),
        id: debitOf(original).id,
      };

      await pass({
        components: [first, second, debitOf(retry)],
        payouts: [original, retry],
        members: {
          [original.id]: [first],
          [retry.id]: [claimedFailure, second],
        },
      });

      const one = await told(original.id);
      const two = await told(retry.id);
      expect(one.payout).toMatchObject({
        problems: ["debit_missing"],
        transaction_count: 1,
        difference_minor: 0,
      });
      expect(two.payout).toMatchObject({
        problems: ["in_another_payout"],
        transaction_count: 1,
        difference_minor: 0,
      });
      expect(wholeOf(one)).toBe(3000);
      expect(wholeOf(two)).toBe(3000);
      expect.soft(two.composition).toMatchObject(repeatedAttempt(second.id));
      expect.soft(one.composition).toMatchObject(repeatedAttempt(first.id));
    });

    it("ignores an unfinished retry's PaymentIntent when the next reversal lists only the original charge ID", async () => {
      const giving = await givingFor(db, A);
      const at = nowSeconds() - 4 * DAY;
      const pi = await giving.cardGift([{ amount: 3000 }]);
      const failed = charge(pi, 3000, 0, at);
      const reversal = reversalOf(failed, at + 2 * DAY);
      const first = payout({ amount: 3000, created: at + DAY });
      const later = payout({ amount: 1000, created: at + 3 * DAY });

      const other = charge(
        await giving.cardGift([{ amount: 4000 }]),
        4000,
        0,
        at + 2 * DAY,
      );

      const provider = {
        components: [
          debitOf(first),
          debitOf(later),
          failed,
          chargeIdOnly(other),
        ],
        payouts: [first, later],
        members: { [first.id]: [failed], [later.id]: [reversal, other] },
      };

      await pass(provider);
      expect((await told(later.id)).payout).toMatchObject({
        state: "exact",
        transaction_count: 2,
      });

      const held = {
        funds: [],
        unattributed: [
          { reason: "payment_failed", count: 1, amount_minor: 3000 },
        ],
        transactions: [
          { transaction_id: failed.id, reason: "payment_failed", parts: [] },
        ],
      };

      expect((await told(first.id)).composition).toMatchObject(held);

      const { next, ticket } = await firstMemberPage(provider);
      expect(next.payout).toBe(later.id);

      const changed = {
        ...reversal,
        payment_intent: other.payment_intent,
        sha256: sha(`${reversal.id}/another-payment`),
      };

      const more = await record(
        db,
        id,
        ticket,
        memberPage(A.account, next, [changed], true),
      );

      expect(more.next).toMatchObject({
        payout: later.id,
        starting_after: reversal.id,
      });
      const pending = await told(first.id);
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
      await expect(told(later.id)).resolves.toMatchObject({
        payout: { state: "not_read", unread_class: "no_answer" },
        composition: null,
      });
      const after = await told(first.id);
      expect
        .soft(pending.composition, "While page two is pending")
        .toMatchObject(held);
      expect
        .soft(after.composition, "After page two fails")
        .toMatchObject(held);

      await waitFor(1);

      const retry = await pass({
        ...provider,
        members: {
          ...provider.members,
          [later.id]: [chargeIdOnly(reversal), other],
        },
      });

      expect(listsAsked(retry)).toStrictEqual([later.id]);
      await expect(told(first.id)).resolves.toMatchObject({
        composition: held,
      });
      await expect(told(later.id)).resolves.toMatchObject({
        payout: { state: "exact", transaction_count: 2 },
        composition: {
          funds: [{ gifts_minor: 4000, total_minor: 4000 }],
          unattributed: [
            { reason: "payment_failed", count: 1, amount_minor: -3000 },
          ],
        },
      });
    });

    it.each([
      ["original", "both expanded"],
      ["mistaken", "both expanded"],
      ["original", "original charge ID only"],
      ["mistaken", "original charge ID only"],
      ["original", "both charge IDs only"],
      ["mistaken", "both charge IDs only"],
    ])(
      "withholds both disputed gifts and honors the surviving reversal when the %s list arrives first (%s)",
      async (firstListed, sources) => {
        const giving = await givingFor(db, A);
        const at = nowSeconds() - 4 * DAY;

        const payment = async (amount: number) => ({
          ...charge(await giving.cardGift([{ amount }]), amount, 0, at),
          type: "payment",
        });

        const failed = await payment(3000);
        const paid = await payment(3000);
        const separate = await payment(1250);

        const reversal = reversalOf(failed, at + DAY);

        const mistaken = {
          ...reversal,
          source_id: paid.source_id,
          payment_intent: paid.payment_intent,
          sha256: sha(`${reversal.id}/mistaken`),
        };

        const first = payout({ amount: 1250 });

        const second = payout({
          amount: 3000,
          created: first.created + (firstListed === "original" ? -60 : 60),
        });

        const order =
          firstListed === "original"
            ? [first.id, second.id]
            : [second.id, first.id];

        const provider = {
          components: [debitOf(first), debitOf(second), failed, paid, separate],
          payouts: [first, second],
          members: {
            [first.id]: [
              sources === "both expanded" ? reversal : chargeIdOnly(reversal),
              failed,
              separate,
            ],
            [second.id]: [
              sources === "both charge IDs only"
                ? chargeIdOnly(mistaken)
                : mistaken,
              paid,
            ],
          },
        };

        expect(listsAsked(await pass(provider))).toStrictEqual(order);
        const original = await told(first.id);
        const conflicting = await told(second.id);

        for (const [result, gift, label] of [
          [original, failed, "Original gift"],
          [conflicting, paid, "Gift named by the conflicting copy"],
        ] as const) {
          const transaction = result.composition?.transactions.find(
            (item) => item.transaction_id === gift.id,
          );

          const disputedReversal = result.composition?.transactions.find(
            (item) => item.transaction_id === reversal.id,
          );

          expect(result.payout?.state).toBe("differs");
          expect(result.payout?.problems).toContain("in_another_payout");
          expect.soft(transaction?.reason, label).toBeTypeOf("string");
          expect.soft(transaction?.parts, label).toStrictEqual([]);
          expect.soft(disputedReversal?.contribution_id, label).toBeNull();
        }

        const separateFunds = [{ gifts_minor: 1250, total_minor: 1250 }];
        expect.soft(original.composition?.funds).toMatchObject(separateFunds);
        expect.soft(conflicting.composition?.funds).toStrictEqual([]);
        expect(wholeOf(original)).toBe(1250);
        expect(wholeOf(conflicting)).toBe(0);

        const paidFunds = [{ gifts_minor: 3000, total_minor: 3000 }];
        const independent = sources !== "both expanded";

        const rechecked = {
          ...provider,
          components: independent
            ? [...provider.components, reversal]
            : provider.components,
        };

        await waitFor(25);
        expect(listsAsked(await pass(rechecked))).toStrictEqual(order);
        const resolved = await told(second.id);
        expect(resolved.payout?.problems).toContain("in_another_payout");
        expect(resolved.composition?.funds).toMatchObject(
          independent ? paidFunds : [],
        );
        expect((await told(first.id)).composition?.funds).toMatchObject(
          separateFunds,
        );

        const corrected = {
          ...rechecked,
          members: { ...provider.members, [second.id]: [paid] },
        };

        await waitFor(25);
        expect(listsAsked(await pass(corrected))).toStrictEqual(order);
        await waitFor(25);
        await pass(corrected);

        const one = await told(first.id);
        const two = await told(second.id);
        expect(one.payout).toMatchObject({
          state: "exact",
          transaction_count: 3,
        });
        expect(two.payout).toMatchObject({
          state: "exact",
          transaction_count: 1,
        });
        expect(wholeOf(one)).toBe(1250);
        expect(wholeOf(two)).toBe(3000);
        expect.soft(one.composition).toMatchObject({
          funds: separateFunds,
          unattributed: [
            { reason: "payment_failed", count: 2, amount_minor: 0 },
          ],
        });
        expect
          .soft(
            one.composition?.transactions.find(
              (item) => item.transaction_id === failed.id,
            ),
          )
          .toMatchObject({ reason: "payment_failed", parts: [] });
        expect.soft(two.composition).toMatchObject({
          funds: paidFunds,
          unattributed: [],
          transactions: [{ transaction_id: paid.id, reason: null }],
        });
      },
    );

    it("keeps a 60-day list current when the balance first confirms a member and rereads it on a real correction", async () => {
      const member = component();
      const paid = payout({ created: nowSeconds() - 60 * DAY, amount: 941 });
      const provider = providerOf({ paid, members: [member] });
      await pass({ ...provider, components: [debitOf(paid)] });
      const before = await snapshotsOf(paid.id);
      expect(before).toMatchObject([{ revision: 1, net: 941, problems: [] }]);

      expect(listsAsked(await pass(provider))).toStrictEqual([]);
      expect((await told(paid.id)).payout?.state).toBe("exact");
      await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(before);

      const changed = { ...member, fee: 60, net: 940 };
      const corrected = providerOf({ paid, members: [changed] });
      const { requested, next, ticket } = await firstMemberPage(corrected);
      expect(requested).toStrictEqual({
        stage: "payout_members",
        payout: paid.id,
        starting_after: null,
      });
      await expect(
        record(db, id, ticket, answerOf(A.account, next, corrected)),
      ).resolves.toMatchObject({ outcome: "kept", next: null });
      expect((await told(paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["sum_differs"],
      });
      await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
        ...before,
        { revision: 2, net: 940 },
      ]);
    });

    it.each([
      ["known transaction", true],
      ["payout date", false],
    ])(
      "recovers an older debit by its ID on the first page using the %s",
      async (_reason, listed) => {
        const member = component();
        const older = nowSeconds() - 60 * DAY;

        const paid = payout({
          created: listed ? nowSeconds() - 2 * DAY : older,
          amount: 941,
        });

        const item = { ...debitOf(paid), created: older };

        const provider = {
          components: [member],
          payouts: [paid],
          members: { [paid.id]: listed ? [item, member] : [member] },
        };

        await pass(provider);
        expect((await told(paid.id)).payout?.problems).toStrictEqual([
          "debit_missing",
        ]);
        await waitFor(1);

        const { next, requested, ticket } = await firstMemberPage(provider);
        expect(requested).toMatchObject({
          stage: "payout_members",
          payout: paid.id,
          starting_after: null,
          debit_id: item.id,
        });

        const debit = { item, request_id: "req_independent" };

        const more = await record(db, id, ticket, {
          ...memberPage(A.account, next, [member], true),
          debit,
        });

        expect(more.next).toStrictEqual({
          stage: "payout_members",
          payout: paid.id,
          starting_after: member.id,
        });

        const page = memberPage(A.account, nextOf(more), [debitOf(paid, -940)]);
        await expect(
          record(db, id, ticket, { ...page, debit }),
        ).resolves.toMatchObject({
          refused: "22023",
          message: "settlement_page_unasked",
        });
        await expect(record(db, id, ticket, page)).resolves.toMatchObject({
          outcome: "kept",
          next: null,
        });
        expect((await told(paid.id)).payout).toMatchObject({
          state: "exact",
          transaction_count: 1,
          problems: [],
        });
        await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
          { debit_net: null, problems: ["debit_missing"] },
          { debit_net: -941, members: 1, pages: 2, net: 941 },
        ]);
        await expect(
          countOf(
            db,
            `SELECT count(*)::int AS n FROM private.settlement_components
          WHERE tenant_id = $1 AND component_id = $2 AND from_balance
            AND provider_request_id = 'req_independent'`,
            [A.tenant, item.id],
          ),
        ).resolves.toBe(1);
        expect(listsAsked(await pass(provider))).toStrictEqual([]);
      },
    );

    it.each([
      ["a non-transaction ID", "po_transfer"],
      ["an empty transaction ID", "txn_"],
      ["an oversized transaction ID", `txn_${"x".repeat(251)}`],
    ])(
      "finishes an old payout list without requesting %s from legacy evidence",
      async (_reason, reference) => {
        const member = component();

        const paid = payout({
          created: nowSeconds() - 60 * DAY,
          amount: 941,
          balance_transaction: reference,
        });

        const provider = {
          components: [member],
          payouts: [paid],
          members: { [paid.id]: [member] },
        };

        await pass(provider);
        await waitFor(1);
        const { ticket, next, requested } = await firstMemberPage(provider);
        expect(requested).not.toHaveProperty("debit_id");
        await expect(
          record(db, id, ticket, memberPage(A.account, next, [member])),
        ).resolves.toMatchObject({ outcome: "kept", next: null });
        await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
          { debit_net: null, problems: ["debit_missing"] },
        ]);
      },
    );

    it("retries a short historical debit until an independent correction proves the payout", async () => {
      const member = component();
      const paid = payout({ created: nowSeconds() - 60 * DAY, amount: 941 });

      const provider = {
        ...providerOf({ paid, members: [member] }),
        components: [member],
      };

      await pass(provider);
      await waitFor(1);
      const first = await firstMemberPage(provider);
      expect(first.requested).toHaveProperty(
        "debit_id",
        paid.balance_transaction,
      );
      const page = memberPage(A.account, first.next, [debitOf(paid), member]);
      await record(db, id, first.ticket, {
        ...page,
        debit: { item: debitOf(paid, -940), request_id: null },
      });
      const before = await snapshotsOf(paid.id);
      expect(before).toMatchObject([
        { debit_net: null, problems: ["debit_missing"] },
        { debit_net: -940, members: 1, problems: ["debit_differs"] },
      ]);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);

      await waitFor(2);
      const again = await firstMemberPage(provider);
      expect.soft(again.requested).toMatchObject({
        starting_after: null,
        debit_id: paid.balance_transaction,
      });

      const listed = { ...debitOf(paid), created: nowSeconds() - DAY };
      await expect(
        record(
          db,
          id,
          again.ticket,
          memberPage(A.account, again.next, [listed, member]),
        ),
      ).resolves.toMatchObject({ outcome: "kept", next: null });
      await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(before);
      expect((await told(paid.id)).payout).toMatchObject({
        state: "differs",
        problems: ["debit_differs"],
      });

      await waitFor(4);
      const repair = await firstMemberPage(provider);
      expect.soft(repair.requested).toMatchObject({
        starting_after: null,
        debit_id: paid.balance_transaction,
      });
      await expect(
        record(db, id, repair.ticket, {
          ...page,
          debit: { item: debitOf(paid), request_id: "req_corrected" },
        }),
      ).resolves.toMatchObject({ outcome: "kept", next: null });
      await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
        ...before,
        { revision: 3, debit_net: -941, members: 1, net: 941, problems: [] },
      ]);
      expect((await told(paid.id)).payout?.state).toBe("exact");
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
    });

    it("retries a disputed old debit after a second short debit and an unread list page", async () => {
      const member = component();
      const paid = payout({ created: nowSeconds() - 60 * DAY, amount: 941 });

      const provider = {
        ...providerOf({ paid, members: [member] }),
        components: [debitOf(paid, -940), member],
      };

      await pass(provider);
      expect((await told(paid.id)).payout?.problems).toStrictEqual([
        "debit_differs",
      ]);

      await waitFor(1);
      const retry = await firstMemberPage(provider);

      const more = await record(db, id, retry.ticket, {
        ...memberPage(A.account, retry.next, [member], true),
        debit: { item: debitOf(paid, -939), request_id: null },
      });

      expect(more.next).toStrictEqual({
        stage: "payout_members",
        payout: paid.id,
        starting_after: member.id,
      });
      await record(
        db,
        id,
        retry.ticket,
        failedList(A.account, nextOf(more), "no_answer"),
      );
      expect((await told(paid.id)).payout).toMatchObject({
        state: "not_read",
        unread_class: "no_answer",
      });

      await waitFor(2);
      const repair = await firstMemberPage(provider);
      expect(repair.requested).toHaveProperty(
        "debit_id",
        paid.balance_transaction,
      );
      await expect(
        record(db, id, repair.ticket, {
          ...memberPage(A.account, repair.next, [member]),
          debit: { item: debitOf(paid), request_id: null },
        }),
      ).resolves.toMatchObject({ outcome: "kept", next: null });
      expect((await told(paid.id)).payout?.state).toBe("exact");
      await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
        { revision: 1, debit_net: -940, problems: ["debit_differs"] },
        { revision: 2, debit_net: -941, problems: [] },
      ]);
    });

    it("validates a requested debit before storing anything from its page", async () => {
      const member = component();
      const paid = payout({ created: nowSeconds() - 60 * DAY, amount: 941 });
      const item = debitOf(paid);
      const provider = { components: [], payouts: [paid] };
      await pass(provider);
      await waitFor(1);
      const { ticket, next, requested } = await firstMemberPage(provider);
      expect(requested).toHaveProperty("debit_id", item.id);
      const page = memberPage(A.account, next, [member]);
      const debit = { item, request_id: null };

      for (const [bad, message] of [
        [{ ...page, debit: null }, "settlement_page_malformed"],
        [{ ...page, debit: { item } }, "settlement_page_malformed"],
        [
          { ...page, debit: { ...debit, extra: true } },
          "settlement_page_malformed",
        ],
        [
          { ...page, debit: { ...debit, request_id: "bad" } },
          "settlement_page_malformed",
        ],
        [
          {
            ...page,
            debit: { ...debit, item: { ...item, description: "private" } },
          },
          "settlement_page_malformed",
        ],
        [
          {
            ...page,
            debit: { ...debit, item: { ...item, source_livemode: true } },
          },
          "live_mode_refused",
        ],
        [
          { ...page, debit: { ...debit, item: { ...item, id: "txn_wrong" } } },
          "settlement_page_unasked",
        ],
        [
          { ...failedList(A.account, next, "no_answer"), debit },
          "settlement_page_unasked",
        ],
        [{ ...page, debit_id: item.id }, "settlement_page_unasked"],
      ] as const) {
        await expect(record(db, id, ticket, bad)).resolves.toMatchObject({
          refused: "22023",
          message,
        });
      }

      await expect(
        record(db, id, ticket, {
          ...page,
          debit: { ...debit, item: { ...item, net: -940 } },
        }),
      ).resolves.toMatchObject({
        outcome: "kept",
        unread: "arithmetic",
        next: null,
      });
      await expect(
        countOf(
          db,
          "SELECT count(*)::int AS n FROM private.settlement_components WHERE tenant_id = $1",
          [A.tenant],
        ),
      ).resolves.toBe(0);
      await expect(snapshotsOf(paid.id)).resolves.toHaveLength(1);
    });

    it("refuses an unrequested separate debit on the balance or a recent payout list", async () => {
      const one = plain(941, [component()]);
      const provider = { ...providerOf(one), components: one.members };
      const debit = { item: debitOf(one.paid), request_id: null };
      const started = await start(db, id);
      const page = answerOf(A.account, nextOf(started), provider);
      await expect(
        record(db, id, started.ticket, { ...page, debit }),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_unasked",
      });

      let answer = await record(db, id, started.ticket, page);

      while (nextOf(answer).stage !== "payout_members") {
        answer = await record(
          db,
          id,
          started.ticket,
          answerOf(A.account, nextOf(answer), provider),
        );
      }

      expect(answer.next).not.toHaveProperty("debit_id");
      const members = memberPage(A.account, nextOf(answer), one.members);
      await expect(
        record(db, id, started.ticket, { ...members, debit }),
      ).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_page_unasked",
      });
      await record(db, id, started.ticket, members);
      expect((await told(one.paid.id)).payout?.problems).toStrictEqual([
        "debit_missing",
      ]);
    });

    it("reaches all 51 disputed payouts even when the newest 50 still disagree", async () => {
      const payouts = Array.from({ length: 51 }, () =>
        plain(942, [component()]),
      );

      const provider = providerOf(...payouts);
      const first = listsAsked(await pass(provider));
      expect(first).toHaveLength(50);
      await waitFor(25);
      const second = listsAsked(await pass(provider));
      expect(second).toHaveLength(50);
      expect(new Set([...first, ...second])).toEqual(
        new Set(payouts.map(({ paid }) => paid.id)),
      );
      await waitFor(25);
      const third = listsAsked(await pass(provider));
      expect(new Set([...second, ...third])).toEqual(
        new Set(payouts.map(({ paid }) => paid.id)),
      );
    });

    it.each([1, 4])(
      "rechecks a disputed amount when the payment is %i days old",
      async (age) => {
        const member = component({ created: nowSeconds() - age * DAY });
        const short = { ...member, fee: 60, net: 940 };
        const one = plain(941, [member]);
        await pass({
          ...providerOf(one),
          components: [debitOf(one.paid), short],
        });
        expect((await told(one.paid.id)).payout?.state).toBe("exact");

        if (age > 3) {
          await waitFor(1);
        }

        const revised = { ...one, members: [short] };
        expect(listsAsked(await pass(providerOf(revised)))).toStrictEqual([
          one.paid.id,
        ]);
        expect((await told(one.paid.id)).payout).toMatchObject({
          state: "differs",
          problems: ["sum_differs"],
        });
        await expect(snapshotsOf(one.paid.id)).resolves.toMatchObject([
          { revision: 1, net: 941, debit_net: -941 },
          { revision: 2, net: 940, debit_net: -941 },
        ]);
      },
    );

    it("keeps a movement in another currency out of every sum", async () => {
      const one = plain(941, [
        component(),
        component({ currency: "eur", amount: 700, fee: 0 }),
      ]);

      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: "differs",
        problems: ["currency"],
        transaction_count: 2,
      });
      expect(wholeOf(answer)).toBe(941);
      expect(answer.composition).toMatchObject({ other_currency_count: 1 });
    });

    it("reads a list of 250 to its end, goes on after a crash and freezes each movement once", async () => {
      const members = Array.from({ length: 250 }, (_, n) =>
        component({ created: nowSeconds() - 3 * DAY - n }),
      );

      const one = plain(941 * 250, members);
      const provider = providerOf(one);
      let answer = await start(db, id);
      const first = answer.ticket;

      while (nextOf(answer).starting_after === null) {
        answer = await record(
          db,
          id,
          first,
          answerOf(A.account, nextOf(answer), provider),
        );
      }

      while (nextOf(answer).stage !== "payout_members") {
        answer = await record(
          db,
          id,
          first,
          answerOf(A.account, nextOf(answer), provider),
        );
      }

      const page = answerOf(A.account, nextOf(answer), provider);
      answer = await record(db, id, first, page);
      expect(nextOf(answer).starting_after).toBe(members[98]?.id);
      await expect(record(db, id, first, page)).resolves.toMatchObject({
        refused: "22023",
        message: "settlement_cursor_changed",
      });
      await expect(snapshotsOf(one.paid.id)).resolves.toHaveLength(0);
      await db.query(
        "UPDATE private.settlement_accounts SET lease_until = now() - interval '1 second' WHERE tenant_id = $1",
        [A.tenant],
      );
      const { asked } = await pass(provider);
      expect(asked.map((next) => next.stage)).toStrictEqual([
        "payout_members",
        "payout_members",
      ]);
      await expect(snapshotsOf(one.paid.id)).resolves.toMatchObject([
        {
          revision: 1,
          problems: [],
          pages: 3,
          member_count: 250,
          members: 250,
        },
      ]);
    });

    it("ends only the list that can't be read, says since when, and asks again later", async () => {
      const bad = plain(941, [component()]);
      const good = plain(941, [component()]);
      const provider = providerOf(bad, good);
      let answer = await start(db, id);
      const { ticket } = answer;

      while (isRecord(answer.next)) {
        const next = nextOf(answer);
        answer = await record(
          db,
          id,
          ticket,
          next.payout === bad.paid.id
            ? failedList(A.account, next, "no_answer")
            : answerOf(A.account, next, provider),
        );
      }

      expect(answer).toMatchObject({ outcome: "kept", unread: "no_answer" });
      expect((await told(good.paid.id)).payout?.state).toBe("exact");
      const row = await state(db, A.account);
      expect(row.last_complete_pass_at).toBeInstanceOf(Date);
      expect(row.payouts_complete_until).toBeInstanceOf(Date);
      expect(row).toMatchObject({
        last_failure_class: "no_answer",
        last_failure_object_id: bad.paid.id,
        unread_payouts: {},
      });
      const unread = await told(bad.paid.id);
      expect(unread.payout).toMatchObject({
        state: "not_read",
        unread_class: "no_answer",
        difference_minor: null,
      });
      expect(unread.composition).toBeNull();
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
      await waitFor(1);
      expect(listsAsked(await pass(provider))).toStrictEqual([bad.paid.id]);
      expect((await told(bad.paid.id)).payout).toMatchObject({
        state: "exact",
        unread_class: null,
      });
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
    });

    it("keeps since when a list has had no answer, also when the reason changes", async () => {
      const one = plain(941, [component()]);
      const provider = providerOf(one);

      async function failFor(why: Parameters<typeof failedList>[2]) {
        let answer = await start(db, id);
        const { ticket } = answer;

        while (isRecord(answer.next)) {
          const next = nextOf(answer);
          answer = await record(
            db,
            id,
            ticket,
            next.payout === one.paid.id
              ? failedList(A.account, next, why)
              : answerOf(A.account, next, provider),
          );
        }

        return (await told(one.paid.id)).payout;
      }

      const first = await failFor("no_answer");
      expect(first?.unread_class).toBe("no_answer");
      expect(first?.unread_since).toBeTypeOf("string");
      await waitFor(1);
      await expect(failFor("read_failed")).resolves.toMatchObject({
        unread_class: "read_failed",
        unread_since: first?.unread_since,
      });
      await waitFor(2);
      await pass(provider);
      expect((await told(one.paid.id)).payout).toMatchObject({
        state: "exact",
        unread_class: null,
        unread_since: null,
      });
    });

    it("withholds an interrupted list after an account-wide refusal and starts again outside the overlap", async () => {
      const member = component({ created: nowSeconds() - 4 * DAY });
      const one = plain(941, [member]);
      const paid = one.paid.id;

      const provider = {
        ...providerOf(one),
        components: [
          debitOf(one.paid),
          {
            ...member,
            source_kind: null,
            source_livemode: null,
            payment_intent: null,
          },
        ],
      };

      await pass(provider);
      expect((await told(paid)).payout?.state).toBe("exact");
      const before = await snapshotsOf(paid);
      await db.query(
        `UPDATE private.settlement_accounts
            SET complete_until = now() - interval '2 days'
          WHERE tenant_id = $1`,
        [A.tenant],
      );
      const { ticket, next } = await firstMemberPage(provider);
      const added = component();

      const held = await record(
        db,
        id,
        ticket,
        memberPage(A.account, next, [added], true),
      );

      expect(nextOf(held).starting_after).toBe(added.id);
      await expect(
        said(db, FAIL, [id, ticket, "rate_limited", null]),
      ).resolves.toStrictEqual({ outcome: "recorded" });
      expect.soft(await told(paid)).toMatchObject({
        payout: { state: "not_read", transaction_count: null },
        composition: null,
      });
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(before);
      const retried = await pass(provider);
      expect.soft(listsAsked(retried)).toStrictEqual([paid]);
      expect(
        retried.asked.find((step) => step.stage === "payout_members")
          ?.starting_after,
      ).toBeNull();
      expect((await told(paid)).payout?.state).toBe("exact");
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(before);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
    });

    it("withholds a previously exact composition after a list changes mid-read and retries outside the balance overlap", async () => {
      const member = component({ created: nowSeconds() - 4 * DAY });
      const one = plain(941, [member]);
      const paid = one.paid.id;

      const provider = {
        ...providerOf(one),
        components: [
          debitOf(one.paid),
          {
            ...member,
            source_kind: null,
            source_livemode: null,
            payment_intent: null,
          },
        ],
      };

      await pass(provider);
      expect((await told(paid)).payout?.state).toBe("exact");
      const before = await snapshotsOf(paid);
      await db.query(
        `UPDATE private.settlement_accounts
            SET complete_until = now() - interval '2 days'
          WHERE tenant_id = $1`,
        [A.tenant],
      );

      const repeated = component();

      const failed = await pass({
        ...provider,
        members: { [paid]: [repeated, repeated] },
        pageSize: 1,
      });

      expect(listsAsked(failed)).toStrictEqual([paid, paid]);
      expect(failed.answer).toMatchObject({ outcome: "kept", unread: null });
      const unread = await told(paid);
      expect.soft(unread.payout).toMatchObject({
        state: "not_read",
        unread_class: "changed",
        transaction_count: null,
      });
      expect.soft(unread.payout?.unread_since).toBeTypeOf("string");
      expect.soft(unread.composition).toBeNull();
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(before);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);

      await waitFor(1);
      expect(listsAsked(await pass(provider))).toStrictEqual([paid]);
      expect((await told(paid)).payout).toMatchObject({
        state: "exact",
        unread_class: null,
        unread_since: null,
        transaction_count: 1,
      });
      await expect(snapshotsOf(paid)).resolves.toStrictEqual(before);
      expect(listsAsked(await pass(provider))).toStrictEqual([]);
    });

    it("throws a list away that names a movement twice, and keeps nothing of a wrong sum", async () => {
      const twice = component();
      const repeated = plain(1882, [twice, twice]);

      const one = await pass({
        ...providerOf(repeated),
        components: [debitOf(repeated.paid), twice],
        pageSize: 2,
      });

      expect(one.answer).toMatchObject({ outcome: "kept", unread: null });
      expect((await told(repeated.paid.id)).payout).toMatchObject({
        state: "not_read",
        unread_class: "changed",
      });
      const wrong = { ...component(), net: 900 };
      const sums = plain(900, [wrong]);
      const two = await pass({ ...providerOf(sums), components: [] });
      expect(two.answer).toMatchObject({ unread: "arithmetic" });
      expect((await told(sums.paid.id)).payout).toMatchObject({
        state: "not_read",
        unread_class: "arithmetic",
      });
      await expect(
        countOf(
          db,
          "SELECT count(*)::int AS n FROM private.settlement_components WHERE component_id = $1",
          [wrong.id],
        ),
      ).resolves.toBe(0);
    });

    it("writes nothing for the same evidence in another order, and a new snapshot when a fact changed", async () => {
      const members = [component(), component({ amount: 2000 })];
      const one = plain(2883, members);
      const provider = providerOf(one);
      await pass(provider);
      const [before] = await snapshotsOf(one.paid.id);
      expect(before).toMatchObject({ problems: ["sum_differs"], net: 2882 });
      await waitFor(1);
      const again = providerOf({ ...one, members: members.toReversed() });
      expect(listsAsked(await pass(again))).toStrictEqual([one.paid.id]);
      await expect(snapshotsOf(one.paid.id)).resolves.toStrictEqual([before]);

      await waitFor(2);
      const paid = { ...one.paid, amount: 2882 };
      await pass(providerOf({ paid, members }));
      const later = await snapshotsOf(one.paid.id);
      expect(later).toMatchObject([before, { revision: 2, problems: [] }]);
      expect((await told(paid.id)).payout?.state).toBe("exact");

      const [first, ...rest] = members;

      const moved = [
        { ...(first ?? component()), available_on: nowSeconds() + 3 * DAY },
        ...rest,
      ];

      const stopped = await start(db, id);
      await record(
        db,
        id,
        stopped.ticket,
        answerOf(
          A.account,
          nextOf(stopped),
          providerOf({ paid, members: moved }),
        ),
      );
      expect((await told(paid.id)).payout?.state).toBe("not_read");
      await db.query(
        "UPDATE private.settlement_accounts SET lease_until = now() - interval '1 second' WHERE tenant_id = $1",
        [A.tenant],
      );
      await pass(providerOf({ paid, members: moved }));
      expect((await told(paid.id)).payout?.state).toBe("exact");
      await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
        ...later,
        { revision: 3, problems: [] },
      ]);
    });

    it.each([
      ["a manual payout", { automatic: false }, "not_attributable"],
      ["an instant payout", { method: "instant" }, "not_attributable"],
      [
        "a payout the provider lists nothing for",
        { reconciliation_status: "not_applicable" },
        "not_attributable",
      ],
      [
        "a payout the provider is still listing",
        { reconciliation_status: "in_progress" },
        "waiting",
      ],
    ])("never asks what %s is made of", async (_kind, over, expected) => {
      const one = {
        paid: payout({ amount: 941, ...over }),
        members: [component()],
      };

      const read = await pass(providerOf(one));
      expect(listsAsked(read)).toStrictEqual([]);
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: expected,
        difference_minor: null,
        transaction_count: null,
      });
      expect(answer.composition).toBeNull();
      await expect(snapshotsOf(one.paid.id)).resolves.toHaveLength(0);
    });

    it("says when the provider no longer knows a payout", async () => {
      const one = plain(941, [component()]);
      await pass(providerOf(one));
      await hint(db, A, one.paid.id);
      await pass({ ...providerOf(one), payouts: [] });
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: "gone",
        unread_class: "missing",
      });
      expect(answer.composition).toBeNull();
    });

    it("shows a kind it doesn't know, a reserve and a conversion apart from every Fund", async () => {
      const one = plain(941 - 100 - 50 - 7, [
        component(),
        component({
          amount: -100,
          fee: 0,
          type: "reserved_funds",
          reporting_category: "risk_reserved_funds",
        }),
        component({
          amount: -50,
          fee: 0,
          type: "currency_conversion",
          reporting_category: "currency_conversion",
        }),
        component({
          amount: -7,
          fee: 0,
          type: "something_new",
          reporting_category: "something_new",
        }),
      ]);

      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.payout).toMatchObject({
        state: "unknown_kind",
        problems: [],
        difference_minor: 0,
      });
      expect(answer.composition).toMatchObject({
        funds: [],
        unattributed: [
          { reason: "not_in_giving", count: 1, amount_minor: 1000 },
        ],
        transaction_fees_minor: 59,
        own_fees_minor: 0,
        other: [
          { class: null, count: 1, amount_minor: -7 },
          { class: "conversion", count: 1, amount_minor: -50 },
          { class: "reserve", count: 1, amount_minor: -100 },
        ],
      });

      const reasons = answer.composition?.transactions.map((row) => [
        row.class ?? "unknown",
        row.reason,
      ]);

      expect(Object.fromEntries(reasons ?? [])).toStrictEqual({
        charge: "not_in_giving",
        reserve: null,
        conversion: null,
        unknown: null,
      });
      expect(wholeOf(answer)).toBe(784);
    });

    it("leaves whole and unattributed what Giving doesn't answer to the cent", async () => {
      const giving = await givingFor(db, A);
      const open = await giving.cardGift([{ amount: 3000 }]);
      const less = await giving.cardGift([{ amount: 3000 }]);
      const waiting = await giving.cardGift([{ amount: 2000 }], false);
      const refund = await giving.refund(open, 400);
      const dispute = await giving.dispute(open, 1500, "needs_response");
      const at = nowSeconds() - 4 * DAY;

      const one = plain(3000 + 2999 + 2000 - 401 - 1500 - 300, [
        charge(open, 3000, 0, at),
        charge(less, 2999, 0, at),
        charge(waiting, 2000, 0, at),
        refunded(refund, open, 401, at),
        disputed(dispute, open, 1500, 0, at),
        refunded("re_never1seen", open, 300, at),
      ]);

      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.payout?.state).toBe("exact");
      expect(answer.composition?.unattributed).toStrictEqual([
        { reason: "amount_differs", count: 2, amount_minor: 2598 },
        { reason: "dispute_open", count: 1, amount_minor: -1500 },
        { reason: "gift_not_posted", count: 1, amount_minor: 2000 },
        { reason: "not_in_giving", count: 1, amount_minor: -300 },
      ]);
      expect(shares(answer)).toStrictEqual({
        "R1a fund": { gifts: 3000, refunds: 0, disputes: 0, total: 3000 },
      });
      expect(wholeOf(answer)).toBe(one.paid.amount);
      expect(
        answer.composition?.transactions.filter((row) => row.reason !== null),
      ).toSatisfy((rows: { parts: unknown[] }[]) =>
        rows.every((row) => row.parts.length === 0),
      );

      const known = answer.composition?.transactions.map((row) => [
        row.reason,
        row.contribution_id !== null,
      ]);

      expect(known).toHaveLength(6);
      expect(
        known?.filter(
          ([reason, linked]) => (reason !== "not_in_giving") !== linked,
        ),
      ).toStrictEqual([]);
    });

    it("adds up to the listed net, whatever the list holds and in whatever order", async () => {
      const giving = await givingFor(db, A);

      const gifts = [
        await giving.cardGift([{ amount: 3333 }, { amount: 1 }]),
        await giving.cardGift([{ amount: 7000 }]),
        await giving.cardGift([{ amount: 2500 }], false),
        "pi_neverseen",
      ];

      const refund = await giving.refund(gifts[1] ?? "", 700);
      const at = nowSeconds() - 4 * DAY;
      const cents = fc.integer({ min: 1, max: 9_999_999 });
      const small = fc.integer({ min: 0, max: 999 });

      const kinds = fc.constantFrom(
        "charge",
        "refund",
        "dispute",
        "fee",
        "other",
        "euro",
      );

      const movement = fc
        .record({ kind: kinds, gift: fc.nat({ max: 3 }), cents, small })
        .map(({ kind, gift, cents: amount, small: fee }) => {
          const pi = gifts[gift] ?? "";

          const made = {
            charge: () => charge(pi, amount, fee, at),
            refund: () => refunded(refund, pi, amount, at),
            dispute: () => disputed("dp_neverseen", pi, amount, fee, at),
            fee: () => ownFee(amount, at),
            euro: () => component({ currency: "eur", amount, fee }),
            other: () =>
              component({
                amount: -amount,
                fee,
                type: "something_new",
                reporting_category: "something_new",
              }),
          };

          return made[kind]();
        });

      const exact = [
        charge(gifts[0] ?? "", 3334, 20, at),
        refunded(refund, gifts[1] ?? "", 700, at),
      ];

      await fc.assert(
        fc.asyncProperty(
          fc.array(movement, { maxLength: 12 }).chain((made) => {
            const all = [...exact, ...made];

            return fc.record({
              members: fc.constant(all),
              shuffled: fc.shuffledSubarray(all, {
                minLength: all.length,
                maxLength: all.length,
              }),
              amount: cents,
              charges: fc.constant(
                all.filter(
                  (item) =>
                    item.reporting_category === "charge" &&
                    item.payment_intent === gifts[0],
                ).length,
              ),
              refunds: fc.constant(
                all.filter(
                  (item) =>
                    item.source_id === refund &&
                    item.payment_intent === gifts[1],
                ).length,
              ),
            });
          }),
          async ({ members, shuffled, amount, charges, refunds }) => {
            const one = plain(amount, members);
            await pass(providerOf(one));
            const answer = await told(one.paid.id);

            const net = members
              .filter((item) => item.currency === "usd")
              .reduce((sum, item) => sum + item.net, 0);

            expect(wholeOf(answer)).toBe(net);
            expect(answer.payout?.difference_minor).toBe(amount - net);

            const fund = {
              gifts: charges === 1 ? 3334 : 0,
              refunds: refunds === 1 ? -700 : 0,
              disputes: 0,
            };

            const total = fund.gifts + fund.refunds;
            expect(shares(answer)).toStrictEqual(
              total === 0 ? {} : { "R1a fund": { ...fund, total } },
            );

            for (const row of answer.composition?.transactions ?? []) {
              expect(row.class === null && row.reason !== null).toBe(false);
              expect(
                row.parts.reduce((sum, part) => sum + part.amount_minor, 0),
              ).toBe(row.parts.length === 0 ? 0 : row.amount_minor);
            }

            const [kept] = await snapshotsOf(one.paid.id);
            await waitFor(1);
            await pass(providerOf({ ...one, members: shuffled }));
            await expect(snapshotsOf(one.paid.id)).resolves.toStrictEqual([
              kept,
            ]);
          },
        ),
        {
          numRuns: 20,
          plugins: [
            fc.beforeEach(async () => {
              await db.query("SAVEPOINT listed");
            }),
            fc.afterEach(async () => {
              await db.query("ROLLBACK TO SAVEPOINT listed");
            }),
          ],
        },
      );
    });

    it("names no missionary and no donor", async () => {
      const giving = await givingFor(db, A);

      const pi = await giving.cardGift([
        { amount: 2500, missionary: await worker(db, A, "standard") },
        { amount: 500 },
      ]);

      const one = plain(3000, [charge(pi, 3000, 0, nowSeconds() - 4 * DAY)]);
      await pass(providerOf(one));
      const answer = await told(one.paid.id);
      expect(answer.composition?.funds).toMatchObject([
        { name: "R1a fund", total_minor: 500 },
        { fund_id: null, name: null, total_minor: 2500 },
      ]);

      const whole = JSON.stringify(
        await askPayout(db, finance, one.paid.id, { entity: A.entity }),
      );

      for (const name of ["Rest1 worker", "Field partner", "Sample Giver"]) {
        expect(whole).not.toContain(name);
      }
    });

    it("pages the transactions and the payouts, each once, with the same sums on every page", async () => {
      const { first, second } = await twoPayouts(db, A);
      await pass(providerOf(first, second));
      const whole = await told(first.paid.id);

      const one = await readPayout(db, finance, first.paid.id, {
        entity: A.entity,
        limit: 3,
      });

      const two = await readPayout(db, finance, first.paid.id, {
        entity: A.entity,
        limit: 3,
        after: one.composition?.next_after ?? null,
      });

      expect(two.composition?.next_after).toBeNull();
      expect([
        ...(one.composition?.transactions ?? []),
        ...(two.composition?.transactions ?? []),
      ]).toStrictEqual(whole.composition?.transactions);
      expect(shares(two)).toStrictEqual(shares(whole));

      const newest = await readPayouts(db, finance, {
        entity: A.entity,
        limit: 1,
      });

      expect(newest).toMatchObject({
        has_more: true,
        payouts: [{ payout_id: second.paid.id }],
        readings: [{ livemode: false, failure_class: null }],
      });
      await expect(
        readPayouts(db, finance, {
          entity: A.entity,
          before: {
            created: new Date(second.paid.created * 1000).toISOString(),
            id: second.paid.id,
          },
        }),
      ).resolves.toMatchObject({
        has_more: false,
        payouts: [{ payout_id: first.paid.id, state: "exact" }],
      });
    });

    it("freezes a payout of 10,000 gifts within the worker's 5 seconds and reads it without a wait that grows with their square", async () => {
      const giving = await givingFor(db, A);
      const pi = await giving.cardGift([{ amount: 600 }, { amount: 400 }]);
      await copiesOfGift(db, pi, 10_000);
      const paid = payout({ amount: 9_410_000 });
      const provider = { components: [debitOf(paid)], payouts: [paid] };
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

      await db.query(
        `INSERT INTO private.settlement_components (tenant_id, settlement_account_id, component_id,
           revision, amount, fee, net, currency, balance_type, type, reporting_category, first_status,
           provider_created_at, available_on, source_id, payment_intent_id, fee_parts,
           evidence_sha256, recorded_at)
         SELECT a.tenant_id, a.id, 'txn_many' || n, 1, 1000, 59, 941, 'usd', 'payments', 'charge',
                'charge', 'available', now() - n * interval '1 second', now(), 'ch_many' || n,
                $2 || n, '[]', $3, now()
           FROM private.settlement_accounts AS a, generate_series(1, 9900) AS n
          WHERE a.tenant_id = $1`,
        [A.tenant, pi, "a".repeat(64)],
      );
      await db.query("ANALYZE private.settlement_components");

      answer = await record(
        db,
        id,
        ticket,
        memberPage(A.account, nextOf(answer), [debitOf(paid)], true),
      );
      await db.query(
        `UPDATE private.settlement_member_lists
            SET pages = 99, component_ids = component_ids
              || ARRAY(SELECT 'txn_many' || n FROM generate_series(1, 9900) AS n)
          WHERE tenant_id = $1`,
        [A.tenant],
      );

      const last = Array.from({ length: 100 }, (_, n) =>
        component({ payment_intent: `${pi}${9901 + n}` }),
      );

      const frozen = performance.now();

      await expect(
        record(db, id, ticket, memberPage(A.account, nextOf(answer), last)),
      ).resolves.toMatchObject({ outcome: "kept", next: null });
      expect(performance.now() - frozen, "freezing").toBeLessThan(5000);

      await expect(
        fastestOfThree(async () => await told(paid.id)),
        "opening",
      ).resolves.toBeLessThan(3000);
      const opened = await told(paid.id);
      expect(opened.payout).toMatchObject({
        state: "exact",
        transaction_count: 10_000,
      });
      expect(shares(opened)["R1a fund"]).toMatchObject({ total: 10_000_000 });
      expect(opened.composition?.transactions).toHaveLength(100);

      await expect(
        fastestOfThree(
          async () => await readPayouts(db, finance, { entity: A.entity }),
        ),
        "the list",
      ).resolves.toBeLessThan(3000);
    });

    it("puts the bank lines beside a payout with their difference and confirms none", async () => {
      const { second } = await twoPayouts(db, A);
      await pass(providerOf(second));
      const org = { tenant: A.tenant, entity: A.entity, finance };
      const account = await addAccount(db, org);

      const day = (offset: number) =>
        new Date((second.paid.arrival_date + offset * DAY) * 1000)
          .toISOString()
          .slice(0, 10);

      const seen = async (offset: number, cents: number) =>
        readText(
          (
            await send(
              db,
              org,
              "confirm_bank_evidence",
              confirming(org, account, {
                p_bank_date: day(offset),
                p_direction: cents < 0 ? "money_out" : "money_in",
                p_amount_minor: Math.abs(cents),
              }),
            )
          ).observation_id,
        );

      expect((await told(second.paid.id)).payout).toMatchObject({
        bank_difference_minor: null,
      });
      await seen(1, 6593);
      await seen(-9, 6592);
      await seen(0, -6592);
      const near = await told(second.paid.id);
      expect(near.payout?.bank_difference_minor).toBe(1);
      expect(near.bank_lines).toMatchObject([
        { bank_date: day(1), amount_minor: 6593, difference_minor: 1 },
      ]);
      const equal = await seen(2, 6592);
      const same = await told(second.paid.id);
      expect(same.payout).toMatchObject({
        bank_difference_minor: 0,
        state: "exact",
      });
      expect(
        same.bank_lines?.map((line) => line.difference_minor),
      ).toStrictEqual([0, 1]);
      await expect(
        readPayouts(db, finance, { entity: A.entity }),
      ).resolves.toMatchObject({ payouts: [{ bank_difference_minor: 0 }] });
      await send(db, org, "withdraw_bank_evidence", takingBack(org, equal));
      expect((await told(second.paid.id)).payout?.bank_difference_minor).toBe(
        1,
      );
    });

    it("answers only staff who may see accounting, for their own organization and Legal Entity", async () => {
      const one = plain(941, [component()]);
      await pass(providerOf(one));
      const foreign = await staff(db, B, "finance");
      await grantAllEntities(db, foreign);
      await expect(
        readPayout(db, foreign, one.paid.id, { entity: B.entity }),
      ).resolves.toMatchObject({ outcome: "not_found" });
      await expect(
        readPayout(db, foreign, one.paid.id, { entity: A.entity }),
      ).resolves.toMatchObject({ outcome: "not_found" });
      await expect(
        readPayout(db, { ...foreign, tenant: A.tenant }, one.paid.id, {
          entity: A.entity,
        }),
      ).rejects.toThrow("42501");
      await expect(
        readPayouts(db, foreign, { entity: B.entity }),
      ).resolves.toMatchObject({ payouts: [], readings: [] });
      await expect(
        readPayout(db, finance, one.paid.id, { entity: A.otherEntity }),
      ).resolves.toMatchObject({ outcome: "not_found" });

      for (const kind of ["development", "member_care", "mobilizer"] as const) {
        const other = await staff(db, A, kind);
        await grantAllEntities(db, other);
        await expect(told(one.paid.id, other)).rejects.toThrow("42501");
        await expect(
          readPayouts(db, other, { entity: A.entity }),
        ).rejects.toThrow("42501");
      }

      for (const [sql, params] of [
        [READ_PAYOUT, [A.tenant, A.entity, one.paid.id, null, 10]],
        [READ_PAYOUTS, [A.tenant, A.entity, null, null, 10]],
      ] as const) {
        await expect(command(db, sql, [...params])).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      }
    });

    it("never changes or deletes a snapshot", async () => {
      const one = plain(941, [component()]);
      await pass(providerOf(one));

      for (const table of [
        "settlement_snapshots",
        "settlement_snapshot_members",
      ]) {
        for (const sql of [
          `UPDATE private.${table} SET tenant_id = tenant_id`,
          `DELETE FROM private.${table}`,
          `TRUNCATE private.${table} CASCADE`,
        ]) {
          await expect(attempt(db, sql, [])).resolves.toMatchObject({
            ok: false,
          });
        }
      }
    });

    it("refuses a page of members it didn't ask for", async () => {
      const one = plain(941, [component()]);
      const provider = providerOf(one);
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

      const next = nextOf(answer);
      const page = memberPage(A.account, next, one.members);

      for (const [bad, message] of [
        [{ ...page, payout: "po_another" }, "settlement_page_unasked"],
        [{ ...page, stage: "balance" }, "settlement_page_unasked"],
        [{ ...page, starting_after: "txn_1" }, "settlement_cursor_changed"],
        [memberPage(A.account, next, [], true), "settlement_page_malformed"],
        [{ ...page, unread: "no_answer" }, "settlement_page_malformed"],
        [
          { ...failedList(A.account, next, "because") },
          "settlement_page_malformed",
        ],
        [
          memberPage(A.account, next, [
            { ...component(), description: "Ada Giver" },
          ]),
          "settlement_page_malformed",
        ],
        [
          memberPage(A.account, next, [component({ source_livemode: true })]),
          "live_mode_refused",
        ],
        [{ ...page, account: "acct_other" }, "settlement_account_mismatch"],
      ] as const) {
        await expect(record(db, id, ticket, bad)).resolves.toMatchObject({
          refused: "22023",
          message,
        });
      }

      await expect(snapshotsOf(one.paid.id)).resolves.toHaveLength(0);
    });

    it("keeps the separate response on a failed list private and immutable without proving settlement", async () => {
      const paid = payout({ created: nowSeconds() - 60 * DAY, amount: 941 });
      const member = component();
      const debit = debitOf(paid);

      const provider = {
        components: [member],
        payouts: [paid],
        members: { [paid.id]: [member] },
      };

      await pass(provider);
      await waitFor(1);
      const list = await firstMemberPage(provider);
      expect(list.requested).toHaveProperty("debit_id", debit.id);

      const more = await record(db, id, list.ticket, {
        ...memberPage(A.account, list.next, [member], true),
        debit: { item: debit, request_id: null },
      });

      await record(
        db,
        id,
        list.ticket,
        failedList(A.account, nextOf(more), "no_answer"),
      );
      await expect(debitReads(paid.id)).resolves.toStrictEqual([
        {
          provider_request_id: null,
          evidence_sha256: debit.sha256,
          snapshot: null,
          component_revision: 1,
          first_status: debit.status,
        },
      ]);
      await expect(told(paid.id)).resolves.toMatchObject({
        payout: { state: "not_read", unread_class: "no_answer" },
        composition: null,
      });

      await role(db, "tenant_guard");
      await db.query("SELECT tenant_guard.enter($1)", [B.tenant]);
      await expect(
        db.query(
          "SELECT count(*)::int AS n FROM private.settlement_debit_reads",
        ),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      await role(db, null);

      for (const statement of [
        "UPDATE private.settlement_debit_reads SET provider_request_id = NULL",
        "DELETE FROM private.settlement_debit_reads",
        "TRUNCATE private.settlement_debit_reads",
      ]) {
        await db.query("SAVEPOINT change");
        await expect(db.query(statement)).rejects.toThrow(
          "posted_fact_immutable",
        );
        await db.query("ROLLBACK TO SAVEPOINT change");
      }
    });

    it("requires a fresh debit when a failed list left a newer revision outside the last snapshot", async () => {
      const created = nowSeconds() - DAY;
      const paid = payout({ created, amount: 941 });
      const member = component({ created: created - 1 });
      const debit = debitOf(paid);
      const members = { [paid.id]: [member] };
      await pass({ components: [debit, member], payouts: [paid], members });
      const original = await snapshotsOf(paid.id);
      expect(original).toMatchObject([
        { revision: 1, debit_net: -941, problems: [] },
      ]);

      const revised = component({
        ...member,
        fee: 60,
        net: 940,
        fee_parts: [{ amount: 60, currency: "usd", type: "stripe_fee" }],
        sha256: sha("revised_fee"),
      });

      const nextDebit = debitOf(paid, -940);
      const revisedMembers = { [paid.id]: [revised] };

      const failed = await firstMemberPage({
        components: [nextDebit, revised],
        payouts: [paid],
        members: revisedMembers,
      });

      await record(
        db,
        id,
        failed.ticket,
        failedList(A.account, failed.next, "no_answer"),
      );
      await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(original);
      expect((await told(paid.id)).payout?.state).toBe("not_read");

      const corrected = { ...paid, amount: 940, sha256: sha("corrected") };

      const provider = {
        components: [revised],
        payouts: [corrected],
        members: revisedMembers,
      };

      await waitFor(1);
      const retry = await firstMemberPage(provider);
      expect.soft(retry.requested).toHaveProperty("debit_id", debit.id);
      await record(
        db,
        id,
        retry.ticket,
        memberPage(A.account, retry.next, [revised]),
      );
      await expect(
        askPayout(db, finance, paid.id, { entity: A.entity }),
      ).resolves.toMatchObject({
        payout: { state: "not_read", unread_class: "read_failed" },
        composition: null,
        cost_evidence: null,
      });
      await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(original);

      await waitFor(2);

      const repair = await firstMemberPage({
        ...provider,
        components: [nextDebit, revised],
      });

      expect(repair.requested).not.toHaveProperty("debit_id");
      await record(
        db,
        id,
        repair.ticket,
        memberPage(A.account, repair.next, [revised]),
      );
      await expect(
        askPayout(db, finance, paid.id, { entity: A.entity }),
      ).resolves.toMatchObject({
        payout: { state: "exact", difference_minor: 0 },
        cost_evidence: { total_minor: 60 },
      });
      await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
        ...original,
        { revision: 2, debit_net: -940, problems: [] },
      ]);
    });

    it.each([
      [-940, -941],
      [-941, -940],
    ])(
      "requires a fresh debit after conflicting balance pages report %i then %i",
      async (first, last) => {
        const created = nowSeconds() - DAY;
        const paid = payout({ created, amount: 941 });
        const member = component({ created });
        const short = debitOf(paid, -940);

        const provider = {
          components: [short, member],
          payouts: [paid],
          members: { [paid.id]: [member] },
        };

        await pass(provider);
        const before = await snapshotsOf(paid.id);
        expect(before).toMatchObject([{ problems: ["debit_differs"] }]);

        await waitFor(1);
        const initial = await start(db, id);
        const { ticket } = initial;
        let answer = initial;

        for (const item of [debitOf(paid, first), member]) {
          answer = await record(
            db,
            id,
            ticket,
            balancePage(A.account, nextOf(answer), [item], true),
          );
        }

        answer = await record(
          db,
          id,
          ticket,
          balancePage(A.account, nextOf(answer), [debitOf(paid, last)]),
        );

        while (nextOf(answer).stage !== "payout_members") {
          answer = await record(
            db,
            id,
            ticket,
            answerOf(A.account, nextOf(answer), provider),
          );
        }

        expect.soft(answer.next).toHaveProperty("debit_id", short.id);
        await record(
          db,
          id,
          ticket,
          memberPage(A.account, nextOf(answer), [member]),
        );
        await expect(
          askPayout(db, finance, paid.id, { entity: A.entity }),
        ).resolves.toMatchObject({
          payout: { state: "not_read", unread_class: "read_failed" },
          composition: null,
          cost_evidence: null,
        });
        await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(before);

        await waitFor(2);

        const repair = await firstMemberPage({
          ...provider,
          components: [member],
        });

        expect(repair.requested).toHaveProperty("debit_id", short.id);
        await record(db, id, repair.ticket, {
          ...memberPage(A.account, repair.next, [member]),
          debit: { item: debitOf(paid), request_id: "req_after_conflict" },
        });
        await expect(
          askPayout(db, finance, paid.id, { entity: A.entity }),
        ).resolves.toMatchObject({
          payout: { state: "exact", difference_minor: 0 },
          cost_evidence: { total_minor: 59 },
        });
      },
    );

    it("does not settle a corrected payout on a disputed debit omitted from the latest balance", async () => {
      const created = nowSeconds() - DAY;
      const pending = payout({ amount: 941, created, status: "pending" });
      const debit = debitOf(pending, -940);

      const member = component({
        created: created - DAY,
        available_on: created,
        fee: 60,
      });

      const members = { [pending.id]: [member] };
      await pass({ components: [debit, member], payouts: [pending], members });
      const before = await snapshotsOf(pending.id);
      expect(before).toMatchObject([
        { revision: 1, problems: ["debit_differs", "sum_differs"] },
      ]);

      const paid = {
        ...pending,
        amount: 940,
        status: "paid",
        sha256: sha(`${pending.id}/paid`),
      };

      const provider = { components: [member], payouts: [paid], members };
      await waitFor(1);
      await pass(provider);
      await expect(
        askPayout(db, finance, paid.id, { entity: A.entity }),
      ).resolves.toMatchObject({
        payout: { state: "not_read", unread_class: "read_failed" },
        composition: null,
        cost_evidence: null,
      });
      await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(before);

      await waitFor(2);
      const repair = await firstMemberPage(provider);
      expect(repair.requested).toHaveProperty("debit_id", debit.id);
      const confirmed = { ...debit, status: "available", sha256: sha("again") };

      await record(db, id, repair.ticket, {
        ...memberPage(A.account, repair.next, [member]),
        debit: { item: confirmed, request_id: "req_reconfirmed" },
      });
      expect((await told(paid.id)).payout?.state).toBe("exact");
      await expect(observationsOf(debit.id)).resolves.toHaveLength(1);
      await expect(debitReads(paid.id)).resolves.toStrictEqual([
        {
          provider_request_id: "req_reconfirmed",
          evidence_sha256: confirmed.sha256,
          snapshot: 2,
          component_revision: 1,
          first_status: debit.status,
        },
      ]);
    });

    it.each([
      {
        outcome: "keeps a short debit visible",
        change: "only the payout status changes",
        paidAmount: 941,
        fee: 59,
        initialProblems: ["debit_differs"],
        composition: { transactions: [{ net_minor: 941 }] },
        afterMissing: {
          state: "differs",
          problems: ["debit_differs"],
          difference_minor: 0,
          transaction_count: 1,
          unread_class: null,
        },
      },
      {
        outcome: "requires fresh debit evidence",
        change: "the payout amount changes",
        paidAmount: 940,
        fee: 60,
        initialProblems: ["debit_differs", "sum_differs"],
        composition: null,
        afterMissing: {
          state: "not_read",
          problems: [],
          difference_minor: null,
          transaction_count: null,
          unread_class: "read_failed",
        },
      },
    ])(
      "$outcome after a 404 when $change",
      async ({
        paidAmount,
        fee,
        initialProblems,
        afterMissing,
        composition,
      }) => {
        const created = nowSeconds() - 7 * DAY;
        const pending = payout({ amount: 941, created, status: "pending" });
        const debit = debitOf(pending, -940);

        const member = component({
          created: created - DAY,
          available_on: created,
          fee,
        });

        const members = { [pending.id]: [member] };
        await pass({
          components: [debit, member],
          payouts: [pending],
          members,
        });
        expect((await told(pending.id)).payout).toMatchObject({
          status: "pending",
          state: "differs",
          amount_minor: 941,
          problems: initialProblems,
        });
        const before = await snapshotsOf(pending.id);
        expect(before).toMatchObject([
          {
            revision: 1,
            debit_net: -940,
            members: 1,
            problems: initialProblems,
          },
        ]);

        const paid = {
          ...pending,
          status: "paid",
          amount: paidAmount,
          sha256: sha(`${pending.id}/paid`),
        };

        const provider = { components: [], payouts: [paid], members };
        await waitFor(1);
        const retry = await firstMemberPage(provider);
        expect(retry.requested).toMatchObject({
          payout: paid.id,
          starting_after: null,
          debit_id: debit.id,
        });
        const page = memberPage(A.account, retry.next, [member]);
        const missing = await record(db, id, retry.ticket, page);
        await expect(snapshotsOf(paid.id)).resolves.toStrictEqual(before);
        await expect(told(paid.id)).resolves.toMatchObject({
          payout: { status: "paid", amount_minor: paidAmount, ...afterMissing },
          composition,
        });
        expect(missing).toMatchObject({
          outcome: "kept",
          unread: afterMissing.unread_class,
          next: null,
        });

        await waitFor(2);
        const repair = await firstMemberPage(provider);
        expect(repair.requested).toHaveProperty("debit_id", debit.id);
        const confirmed = debitOf(paid);

        await expect(
          record(db, id, repair.ticket, {
            ...memberPage(A.account, repair.next, [member]),
            debit: { item: confirmed, request_id: "req_confirmed" },
          }),
        ).resolves.toMatchObject({ outcome: "kept", unread: null, next: null });
        await expect(debitReads(paid.id)).resolves.toStrictEqual([
          {
            provider_request_id: "req_confirmed",
            evidence_sha256: confirmed.sha256,
            snapshot: 2,
            component_revision: paidAmount === 940 ? 1 : 2,
            first_status: debit.status,
          },
        ]);
        expect((await told(paid.id)).payout).toMatchObject({
          status: "paid",
          state: "exact",
          amount_minor: paidAmount,
          transaction_count: 1,
          difference_minor: 0,
          problems: [],
        });
        await expect(snapshotsOf(paid.id)).resolves.toMatchObject([
          ...before,
          {
            revision: 2,
            debit_net: -paidAmount,
            net: paidAmount,
            problems: [],
          },
        ]);
      },
    );
  },
);
