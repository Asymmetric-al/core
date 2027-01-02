import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import { INTENTS } from "../issue-1041/accounting-effects-harness";
import {
  listOf,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import {
  dayIn,
  factOf,
  giftOn,
  noonOf,
  refundFailed,
  refundReview,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { secondsOn } from "../issue-1099/fees-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { enterAs } from "../issue-2681/wp8a-p2r1a-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeNamed, disputeTold } from "./dispute-books-harness";
import { closedForGood, notClear } from "./hard-close-harness";
import { givingKit } from "./openings-harness";
import {
  booksOpenedWith,
  linkedChecking,
  paidOn,
  processorFor,
  payoutReview,
  releasePayouts,
  settlementAccount,
} from "./payouts-harness";
import { faultsIn } from "./restore-check-harness";
import { released } from "./posted-gifts-harness";
import {
  BEFORE_THE_BOOKS,
  confirming,
  goingTo,
  moneyOf,
  previewedMoney,
  refundTold,
  sendMoney,
  settlingMoney,
  stagedBefore,
  takingMoneyBack,
} from "./settle-money-harness";
import {
  DAY_AFTER,
  EMPTY,
  LAST_DAY,
  LATER,
  OPENING_CENTS,
  PAID,
  PAIR_NAMES,
  PAIRS,
  accountNamed,
  beyond,
  cameBack,
  centsOf,
  charged,
  familyOf,
  fits,
  isPartOf,
  isReady,
  made,
  pairNamed,
  uuidOf,
} from "./settle-money-sequences-model";
import type {
  Change,
  Entry,
  Movement,
  Named,
  Pair,
  Stands,
  Step,
} from "./settle-money-sequences-model";

const HAS_TO_GO = new Set(["changed", "gift_found", "cost_found"]);

const hasToGo = ({ state }: UnvalidatedFields) => HAS_TO_GO.has(String(state));

export async function sequenceBooks(db: Client) {
  const books = await booksOpenedWith(db, {
    processor: { water: OPENING_CENTS },
  });

  const { org, water, operating } = books;

  const early = await stagedBefore(db, org, [{ amount: 5000, fund: water }]);

  const unposted = await givingKit(db).given(org, noonOf(dayIn(-2, 6)), [
    { amount: 2500, fund: operating },
  ]);

  const given = dayIn(-3, 12);

  const gift = await giftOn(db, org, given, [{ amount: 5000, fund: water }]);

  const disputed = await giftOn(db, org, given, [
    { amount: 10_000, fund: operating },
  ]);

  const accounts = {
    expense: (await accountFor(db, org, "expense")).id,
    other_asset: (await accountFor(db, org, "other_asset")).id,
    other_liability: (await accountFor(db, org, "other_liability")).id,
    other_income: (await accountFor(db, org, "other_income")).id,
    bank: (await accountFor(db, org, "bank")).id,
  };

  const charges = [
    { slot: "gift", facts: charged(gift, given, 5000) },
    { slot: "disputed_gift", facts: charged(disputed, given, 10_000) },
  ];

  const before = [
    {
      slot: "early_payment_charge",
      facts: charged({ stage: early }, BEFORE_THE_BOOKS, 5000),
    },
    {
      slot: "early_top_up",
      facts: made("topup", false, BEFORE_THE_BOOKS, 3000, {
        source_id: "tu_early",
      }),
    },
    {
      slot: "early_refund",
      facts: made("refund", false, BEFORE_THE_BOOKS, 2300, {
        source_id: "re_early",
      }),
    },
  ];

  const start = [
    ...before.map((one) => ({ ...one, early: true })),
    ...charges.map((one) => ({ ...one, early: false })),
  ];

  await processorFor(db, org).counts(...start.map(({ facts }) => facts));

  const { rows } = await db.query(
    "SELECT max(p.preparation)::int AS last FROM private.accounting_native_preparations AS p WHERE p.tenant_id = $1",
    [org.tenant],
  );

  return {
    db,
    ...books,
    preparation: readInteger(readRow(rows[0]).last),
    early,
    unposted,
    gift,
    disputed,
    accounts,
    start,
    account: await settlementAccount(db, org),
  };
}

export type SequenceBooks = Awaited<ReturnType<typeof sequenceBooks>>;

export function sequenceIn(books: SequenceBooks, above: boolean) {
  const { db, org, water, operating, meals } = books;
  const reader = processorFor(db, org);

  const movements: Movement[] = books.start.map(({ slot, facts, early }) => ({
    slot,
    facts,
    first: facts,
    earlier: [],
    early,
  }));

  const known = new Map<string, Named>();
  const unheard = new Set<string>();
  const told = new Set<string>();
  const payouts: { id: string; listed: ComponentFacts[] }[] = [];
  const dispute = { over: false, id: "" };
  const other = { gift: null as Gift | null, charge: null as Gift | null };
  let linked = false;

  const find = (slot: string) => movements.find((one) => one.slot === slot);

  const movementOf = (named: Named) =>
    movements.find(({ facts }) => fits(facts, named)) ??
    movements.find(({ earlier }) => earlier.some((one) => fits(one, named)));

  const holds = ({ id }: ComponentFacts, facts: ComponentFacts) =>
    id === facts.id;

  function crossed(one: Movement, half: Movement) {
    const lists = payouts.map(
      ({ listed: list }) =>
        list.filter(
          (facts) => holds(facts, one.facts) || holds(facts, half.facts),
        ).length,
    );

    return Math.max(0, ...lists) === 1;
  }

  const halfOf = (one: Movement) =>
    movements.find(
      (half) =>
        half !== one &&
        one.facts.source_id !== null &&
        half.facts.source_id === one.facts.source_id &&
        familyOf(half.facts) === familyOf(one.facts) &&
        cameBack(half.facts) !== cameBack(one.facts),
    );

  const standsFor = (standing: Map<string, Stands>, { slot }: Movement) =>
    standing.get(slot) ?? EMPTY;

  const handStands = ({ entries }: Stands) =>
    entries.some(
      ({ id, hand, event }) =>
        hand &&
        event !== "money_taken_back" &&
        !entries.some(
          (one) => one.event === "money_taken_back" && one.undoes === id,
        ),
    );

  const isBookedByCore = ({ slot }: Movement) => {
    const [name = ""] = slot.split("/");

    return (
      (name === "refund" || name === "dispute") &&
      told.has(name) &&
      !told.has(`${name}/back`)
    );
  };

  function cancels(standing: Map<string, Stands>, one: Movement) {
    const half = halfOf(one);
    const own = standsFor(standing, one);

    if (
      half &&
      half.facts.currency === one.facts.currency &&
      half.facts.amount === -one.facts.amount &&
      half.early === one.early &&
      !crossed(one, half) &&
      !isBookedByCore(one)
    ) {
      const others = standsFor(standing, half);

      return (
        !handStands(own) &&
        !handStands(others) &&
        own.cents === -others.cents &&
        isPartOf(own.cents, one.facts.amount) &&
        (own.cents === 0 || familyOf(one.facts) === "dispute")
      );
    }

    if (!one.slot.startsWith("unposted")) {
      return false;
    }

    const whole = movements.filter(({ slot }) => slot.startsWith("unposted"));
    const [charge, refund] = whole;

    return (
      charge !== undefined &&
      refund !== undefined &&
      charge.facts.currency === refund.facts.currency &&
      charge.facts.amount === -refund.facts.amount &&
      whole.every((each) => {
        const stands = standsFor(standing, each);

        return stands.cents === 0 && !handStands(stands);
      }) &&
      !crossed(charge, refund)
    );
  }

  const settled = (standing: Map<string, Stands>, one: Movement) =>
    one.early ||
    (standsFor(standing, one).cents === centsOf(one) &&
      (one.facts.currency === "usd" || cancels(standing, one))) ||
    cancels(standing, one);

  const isRight = (
    standing: Map<string, Stands>,
    one: Movement,
    { event }: UnvalidatedFields,
  ) => {
    const half = event === "money_returned" ? halfOf(one) : undefined;

    return settled(standing, one) && (!half || settled(standing, half));
  };

  const coreHas = (one: Movement) => {
    const { reporting_category: category } = one.first;

    return (
      (category === "charge" && one.slot !== "outside_charge") ||
      ["refund", "dispute"].includes(one.slot.split("/")[0] ?? "")
    );
  };

  const differs = (one: Movement) =>
    coreHas(one) &&
    (one.facts.amount !== one.first.amount ||
      (one.slot === "gift" && other.gift !== null));

  function canStay(one: Movement): boolean {
    const gift = find(giftOf(one) ?? "");

    return (
      [one, halfOf(one)].some(
        (each) =>
          each !== undefined &&
          (each.facts.currency !== "usd" || differs(each)),
      ) ||
      (gift !== undefined && canStay(gift))
    );
  }

  async function learnDispute() {
    const id = await disputeNamed(db, dispute.id);

    const { rows } = await db.query(
      `SELECT s.step, s.kind,
              private.accounting_dispute_fact_id(s.gift_dispute_id, s.step) AS fact,
              private.accounting_money_excess_id(s.gift_dispute_id, s.step) AS excess
         FROM private.gift_dispute_steps AS s WHERE s.gift_dispute_id = $1`,
      [id],
    );

    for (const row of readRows(rows)) {
      const named = {
        source: dispute.id,
        category:
          row.kind === "opened" || row.kind === "lost"
            ? "dispute"
            : "dispute_reversal",
      };

      known.set(readText(row.fact), named);
      known.set(readText(row.excess), named);
    }
  }

  async function learnRefund(gift: string, refund: string) {
    known.set(await factOf(db, gift, refund), {
      source: refund,
      category: "refund",
    });
    known.set(await factOf(db, gift, refund, "refund_reinstatement"), {
      source: refund,
      category: "refund_failure",
    });
  }

  const dayOf = (slot: string) => {
    const [name, back] = slot.split("/");
    const pair = PAIRS[pairNamed(name)];
    const [offset, day] = (back ? pair.back : pair.on) ?? LATER;

    return dayIn(offset, day);
  };

  const disputedCents = above ? 12_000 : 10_000;

  async function becomes(one: Movement, over: Partial<ComponentFacts>) {
    one.earlier.push(one.facts);
    one.facts = {
      ...one.facts,
      ...over,
      sha256: createHash("sha256").update(randomUUID()).digest("hex"),
    };
    await reader.counts(one.facts);
  }

  async function hears(slot: string) {
    unheard.delete(slot);
    told.add(slot);
    const on = dayOf(slot);

    if (slot === "refund") {
      await refunded(db, org, books.gift, 2000, on, "re_gift");
      await learnRefund(books.gift.gift, "re_gift");
    } else if (slot === "refund/back") {
      await refundFailed(db, org, books.gift, 2000, on, "re_gift");
      await learnRefund(books.gift.gift, "re_gift");
    } else if (slot === "dispute" || slot === "dispute/back") {
      if (dispute.id === "") {
        dispute.id = await disputeTold(db, org, books.disputed, {
          status: "needs_response",
          cents: disputedCents,
          on: dayOf("dispute"),
          id: "du_gift",
        });
        told.add("dispute");
        unheard.delete("dispute");
      }

      if (slot === "dispute/back") {
        await disputeTold(db, org, books.disputed, {
          status: "won",
          cents: disputedCents,
          on,
          id: dispute.id,
        });
        dispute.over = true;
      }

      await learnDispute();
    } else if (slot === "early_payment" || slot === "early_payment/back") {
      await refundTold(db, org, { stage: books.early }, 5000, {
        on,
        id: "re_payment",
        status: slot === "early_payment" ? "succeeded" : "failed",
      });
    } else if (slot === "unposted_refund") {
      await refundTold(db, org, { stage: books.unposted }, 2500, {
        on,
        id: "re_unposted",
      });
    } else if (slot === "charge") {
      other.charge = await giftOn(db, org, on, [
        { amount: PAIRS.charge.cents, fund: meals },
      ]);
      const { stage } = other.charge;
      const charge = find("charge");

      if (charge) {
        await becomes(charge, { payment_intent: stage.pi });
      }
    }
  }

  const NAMES: Record<
    Pair,
    { source: string | null; payment: string | null; tells: boolean }
  > = {
    charge: { source: "ch_gift", payment: null, tells: true },
    refund: { source: "re_gift", payment: books.gift.stage.pi, tells: true },
    dispute: {
      source: "du_gift",
      payment: books.disputed.stage.pi,
      tells: true,
    },
    outside: { source: "re_outside", payment: null, tells: false },
    outside_dispute: { source: "du_outside", payment: null, tells: false },
    outside_charge: { source: "ch_outside", payment: null, tells: false },
    top_up: { source: "tu_late", payment: null, tells: false },
    early_top_up: { source: "tu_early", payment: null, tells: false },
    early_refund: { source: "re_early", payment: null, tells: false },
    early_payment: {
      source: "re_payment",
      payment: books.early.pi,
      tells: true,
    },
    unposted: {
      source: "ch_unposted",
      payment: books.unposted.pi,
      tells: false,
    },
    unposted_refund: {
      source: "re_unposted",
      payment: books.unposted.pi,
      tells: true,
    },
    adjustment: { source: null, payment: null, tells: false },
  };

  async function arrives(
    pair: Pair,
    back: boolean,
    { named = true, heard = true, later = false } = {},
  ) {
    const { family, cents } = PAIRS[pair];
    const slot = back ? `${pair}/back` : pair;
    const { source, payment, tells } = NAMES[pair];

    if (tells && heard && pair !== "charge" && !told.has(slot)) {
      await hears(slot);
    } else if (tells && !told.has(slot)) {
      unheard.add(slot);
    }

    const first = find(pair === "unposted_refund" ? "unposted" : pair);

    const second = find(
      pair === "unposted" ? "unposted_refund" : `${pair}/back`,
    );

    const isSecond = back || pair === "unposted_refund";
    const isLast = isSecond && first?.facts.created === secondsOn(LAST_DAY);
    const isLater = later && (isSecond || second === undefined);
    const usual = isLater ? LAST_DAY : dayOf(slot);

    const facts = made(
      family,
      back,
      isLast ? DAY_AFTER : usual,
      pair === "dispute" ? disputedCents : cents,
      {
        source_id: source,
        payment_intent: named || pair === "unposted" ? payment : null,
      },
    );

    movements.push({ slot, facts, first: facts, earlier: [], early: false });
    await reader.counts(facts);

    if (pair === "charge" && heard && !back) {
      await hears(slot);
    }
  }

  const has = (pair: Pair, back: boolean) =>
    find(back ? `${pair}/back` : pair) !== undefined ||
    PAIRS[pair][back ? "back" : "on"] === null ||
    (pair === "charge" && back);

  async function changes(one: Movement, how: Change) {
    const { amount } = one.first;

    if (how === "payment") {
      if (one.slot !== "gift" || other.gift) {
        return false;
      }

      other.gift = await giftOn(db, org, dayIn(-1, 9), [
        { amount: 5000, fund: operating },
      ]);
      await becomes(one, { payment_intent: other.gift.stage.pi });

      return true;
    }

    const next = {
      less: { amount: (amount / 5) * 4, net: (amount / 5) * 4 },
      more: { amount: (amount / 5) * 6, net: (amount / 5) * 6 },
      as_before: { amount, net: amount, currency: "usd" },
      currency: { currency: "eur" },
    }[how];

    await becomes(one, next);

    return true;
  }

  async function read() {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT i.id, e.id AS entry, i.source_event AS event, i.money_id, i.source_fact_id AS fact,
              i.money_component_id AS component, i.money_intent_id AS undoes, i.payout_id AS payout,
              d.stripe_payment_intent_id AS payment,
              COALESCE((
                SELECT jsonb_object_agg(l.fund_id, l.cents) FROM (
                  SELECT n.fund_id, sum(COALESCE(n.debit_amount, -n.credit_amount)) AS cents
                    FROM private.accounting_effect_lines AS n
                   WHERE n.tenant_id = i.tenant_id
                     AND n.posting_intent_id = i.id
                     AND n.account_role = 'processor_clearing'
                   GROUP BY n.fund_id) AS l), '{}') AS funds
         FROM ${INTENTS} AS i
         JOIN ${ENTRIES} AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
         LEFT JOIN public.posted_gifts AS g ON g.id = i.posted_gift_id
         LEFT JOIN public.donations AS d ON d.id = g.donation_id
        WHERE i.tenant_id = $1
        ORDER BY i.admitted_at, i.id`,
      [org.tenant],
    );

    const entries = readRows(rows).map((row): Entry => {
      const funds = Object.fromEntries(
        Object.entries(readRow(row.funds)).map(([fund, cents]) => [
          fund,
          Number(cents),
        ]),
      );

      const event = readText(row.event);

      return {
        id: readText(row.id),
        entry: readText(row.entry),
        event,
        hand: row.money_id !== null,
        undoes: row.undoes === null ? null : readText(row.undoes),
        payout: row.payout === null ? null : readText(row.payout),
        component: row.component === null ? null : readText(row.component),
        names:
          event === "gift_posted"
            ? { category: "charge", payment: readText(row.payment) }
            : (known.get(readText(row.money_id ?? row.fact)) ?? null),
        funds,
        cents: Object.values(funds).reduce((sum, cents) => sum + cents, 0),
      };
    });

    const standing = new Map<string, Stands>();
    const nowhere: Entry[] = [];

    for (const entry of entries) {
      if (entry.payout === null) {
        const source =
          entry.event === "money_taken_back"
            ? entries.find(({ id }) => id === entry.undoes)
            : entry;

        const one =
          source?.component === null || source === undefined
            ? source?.names && movementOf(source.names)
            : movements.find(({ facts }) => facts.id === source.component);

        if (one) {
          const { cents, entries: others } = standsFor(standing, one);
          standing.set(one.slot, {
            cents: cents + entry.cents,
            entries: [...others, entry],
          });
        } else if (entry.cents !== 0) {
          nowhere.push(entry);
        }
      }
    }

    return { entries, standing, nowhere };
  }

  type Read = Awaited<ReturnType<typeof read>>;

  async function monthEnd() {
    await enterAs(db, "tenant_guard", org.tenant);

    const { rows } = await db.query(
      `WITH books AS (
         SELECT max(p.preparation) AS preparation FROM private.accounting_native_preparations AS p
          WHERE p.tenant_id = $1 AND p.legal_entity_id = $2)
       SELECT 'gifts' AS area, c.state, c.items
         FROM books, private.close_gifts($1, $2, books.preparation, $3) AS c
        UNION ALL
       SELECT 'gift_changes', c.state, c.items
         FROM books, private.close_gift_changes($1, $2, books.preparation, $3) AS c
        UNION ALL
       SELECT 'payouts', c.state, c.items
         FROM books, private.close_payouts($1, $2, books.preparation, $3) AS c`,
      [org.tenant, org.entity, month(-1)],
    );

    await role(db, null);
    const areas = readRows(rows);

    return {
      clear: areas.every(({ state }) => state === "clear"),
      items: areas.flatMap(({ area, items }) =>
        listOf(items).map((item): UnvalidatedFields => ({
          area: readText(area),
          ...item,
        })),
      ),
    };
  }

  async function listed() {
    const answer = await moneyOf(db, org);

    if ("error" in answer) {
      throw new Error("Expected the list");
    }

    return {
      decide: listOf(readRow(answer.decide).rows),
      settled: listOf(readRow(answer.settled).rows),
    };
  }

  const moneyIdOf = ({ facts }: Movement) =>
    uuidOf(`money:movement:${books.account}:${facts.id}`);

  const giftOf = ({ slot }: Movement) =>
    ({ refund: "gift", dispute: "disputed_gift" })[slot.split("/")[0] ?? ""];

  function giftsOf(one: Movement) {
    const slot = giftOf(one) ?? one.slot;

    const gifts = {
      gift: [books.gift, other.gift],
      disputed_gift: [books.disputed],
      charge: [other.charge],
    }[slot];

    return gifts?.flatMap((gift) => gift?.gift ?? []) ?? [];
  }

  function movementNamed(money: string) {
    const named = known.get(money);

    return (
      movements.find((one) => moneyIdOf(one) === money) ??
      (named && movementOf(named))
    );
  }

  function wrong(what: string, labels: string[] = []): never {
    throw new Error([what, ...labels].join(": "));
  }

  const isInReviewAtGiving = ({ slot }: Movement) =>
    slot.startsWith("early_payment")
      ? !told.has("early_payment") || told.has("early_payment/back")
      : slot.startsWith("unposted") && !told.has("unposted_refund");

  const isOpenDispute = ({ slot }: Movement) =>
    slot === "dispute" && !dispute.over;

  async function ledgerOf() {
    const { rows } = await db.query(
      `SELECT l.fund_id, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
         FROM ${LINES} AS l
        WHERE l.tenant_id = $1 AND l.account_role = 'processor_clearing'
        GROUP BY l.fund_id`,
      [org.tenant],
    );

    return Object.fromEntries(
      readRows(rows).map(({ fund_id: fund, cents }) => [
        readText(fund),
        Number(cents),
      ]),
    );
  }

  async function reviewed() {
    const gifts = listOf((await reviewOf(db, org)).gifts);
    const refunds = listOf((await refundReview(db, org)).refunds);

    return JSON.stringify([gifts, refunds]);
  }

  const factsNaming = (one: Movement) =>
    [...known].flatMap(([fact, named]) => (fits(one.facts, named) ? fact : []));

  async function addsUp(now: Read) {
    const ledger = await ledgerOf();
    const sums = new Map<string, number>([[water, OPENING_CENTS]]);

    for (const { funds } of now.entries) {
      for (const [fund, cents] of Object.entries(funds)) {
        sums.set(fund, (sums.get(fund) ?? 0) + cents);
      }
    }

    for (const fund of new Set([...sums.keys(), ...Object.keys(ledger)])) {
      if ((sums.get(fund) ?? 0) !== (ledger[fund] ?? 0)) {
        wrong("The Funds don't add up");
      }
    }
  }

  const isOnlyItsGift = ({ entries }: Stands) =>
    entries.length === 1 && entries[0]?.event === "gift_posted";

  function neverMore(before: Read, now: Read) {
    for (const one of movements) {
      const stands = standsFor(now.standing, one);
      const own = stands.cents;
      const was = standsFor(before.standing, one).cents;

      if (
        own !== was &&
        beyond(own, centsOf(one)) &&
        Math.abs(own) > Math.abs(was) &&
        !isOnlyItsGift(stands)
      ) {
        wrong("More stands than the movement", [one.slot]);
      }
    }
  }

  function inOneFund(now: Read) {
    for (const one of movements) {
      const half = cameBack(one.facts) ? halfOf(one) : undefined;

      if (half) {
        const pair = [one, half].map((each) => ({
          facts: each.facts,
          stands: standsFor(now.standing, each),
        }));

        const isByHand = pair.every(
          ({ facts, stands: { cents, entries } }) =>
            facts.currency === "usd" &&
            facts.amount === cents &&
            entries.length > 0 &&
            entries.every(({ hand }) => hand),
        );

        const left = new Map<string, number>();

        for (const { funds } of pair.flatMap(({ stands }) => stands.entries)) {
          for (const [fund, cents] of Object.entries(funds)) {
            left.set(fund, (left.get(fund) ?? 0) + cents);
          }
        }

        if (
          isByHand &&
          one.facts.amount === -half.facts.amount &&
          [...left.values()].some((cents) => cents !== 0)
        ) {
          wrong("The halves stand in two Funds", [one.slot]);
        }
      }
    }
  }

  function closesOnlyWhole({ now, end, open, unfinished }: Found) {
    if (
      end.clear &&
      (open.length > 0 || unfinished.length > 0 || now.nowhere.length > 0)
    ) {
      wrong("The month closes with a difference", [
        ...open.map(({ slot }) => slot),
        ...now.nowhere.map(({ event }) => event),
        `${unfinished.length} unfinished`,
      ]);
    }
  }

  const paymentOf = ({ slot, facts }: Movement) => {
    const pair = PAIR_NAMES.find((name) => name === slot.split("/")[0]);

    return facts.payment_intent ?? (pair ? NAMES[pair].payment : null);
  };

  function namesEach({ now, end, open, unfinished }: Found) {
    for (const one of open) {
      const payment = paymentOf(one);

      const ids = new Set([
        one.facts.id,
        ...movements.flatMap((each) =>
          payment !== null && paymentOf(each) === payment ? each.facts.id : [],
        ),
        ...standsFor(now.standing, one).entries.map(({ entry }) => entry),
        ...factsNaming(one),
        ...giftsOf(one),
        ...unfinished.flatMap(({ id, listed: list }) =>
          list.some((facts) => holds(facts, one.facts)) ? id : [],
        ),
      ]);

      if (
        !end.items.some(
          ({ id, state }) => ids.has(String(id)) || state === "balance_differs",
        )
      ) {
        wrong("The month doesn't name it", [one.slot]);
      }
    }
  }

  function marksWhatIsWrong({ now, list, open }: Found) {
    const marked = new Set(
      list.settled.flatMap((row) =>
        hasToGo(row) ? movementNamed(readText(row.money_id)) : [],
      ),
    );

    for (const one of open.filter((each) => !canStay(each))) {
      const half = halfOf(one);
      const stands = standsFor(now.standing, one);

      const isWrong =
        handStands(stands) &&
        (coreHas(one)
          ? beyond(stands.cents, centsOf(one))
          : stands.cents !== centsOf(one));

      if (isWrong && !marked.has(one) && !(half && marked.has(half))) {
        wrong("No entry is marked to take back", [one.slot]);
      }
    }

    for (const { confirm, money_id: money } of list.decide) {
      const one = confirm === true ? movementNamed(readText(money)) : undefined;
      const half = one && halfOf(one);

      if (half && !canStay(half) && !settled(now.standing, half)) {
        wrong("The opposite of a wrong entry is offered", [half.slot]);
      }
    }
  }

  async function waysOut({ now, list, end, open }: Found) {
    const rows = new Set(
      list.decide.map(({ money_id: money }) => movementNamed(readText(money))),
    );

    const settledOnes = movements.filter((one) => !open.includes(one));
    const offered = settledOnes.find((one) => !one.early && rows.has(one));

    if (offered) {
      wrong("A settled movement is offered", [offered.slot]);
    }

    const alone = open.filter((one) => !rows.has(one) && !isOpenDispute(one));
    const reviews = alone.length > 0 ? await reviewed() : "";

    for (const one of alone) {
      const { entries } = standsFor(now.standing, one);

      const items = end.items.filter(
        ({ id }) =>
          id === one.facts.id || entries.some(({ entry }) => entry === id),
      );

      const waitsForGiving =
        isInReviewAtGiving(one) ||
        (one.facts.reporting_category === "charge" &&
          one.facts.payment_intent !== null);

      if (
        !waitsForGiving &&
        one.facts.currency === "usd" &&
        (entries.length === 0 || items.length === 0) &&
        !factsNaming(one).some((fact) => reviews.includes(fact))
      ) {
        wrong("Nothing leads out", [one.slot]);
      }
    }
  }

  async function restores() {
    const faults = await faultsIn(db, org, books.preparation);

    if (faults.length > 0) {
      wrong("The restore check finds something");
    }
  }

  async function look() {
    const now = await read();
    const end = await monthEnd();
    const list = await listed();
    const open = movements.filter((one) => !settled(now.standing, one));

    const unfinished = payouts.filter(
      ({ id }) =>
        !now.entries.some(
          ({ payout, event }) => payout === id && event === "payout_left",
        ),
    );

    return { now, list, end, open, unfinished };
  }

  type Found = Awaited<ReturnType<typeof look>>;

  async function check(before: Read | null) {
    const found = await look();

    if (before) {
      neverMore(before, found.now);
    }

    await addsUp(found.now);
    inOneFund(found.now);
    closesOnlyWhole(found);
    namesEach(found);
    marksWhatIsWrong(found);
    await waysOut(found);
    await restores();

    return found;
  }

  const FUNDS = [water, operating, meals];

  async function sends(money: JsonObject, row: UnvalidatedFields) {
    const preview = await previewedMoney(db, org, money);

    const answer = await sendMoney(db, org, settlingMoney(org, money, preview));

    const went = "outcome" in answer && answer.outcome === "applied";

    if (!went && (row.reason === null || money.take_back === true)) {
      throw new Error("The list offers what can't be done");
    }

    if (went) {
      await settle(db);
    }

    return went;
  }

  async function decides(row: UnvalidatedFields, to: number, fund: number) {
    const money = readText(row.money_id);

    if (row.confirm === true) {
      return await sends(confirming(money), row);
    }

    const roles = Array.isArray(row.roles) ? row.roles.map(String) : [];
    const chosen = roles[to % roles.length] ?? "expense";

    const funds = Array.isArray(row.funds)
      ? listOf(row.funds).map(({ fund_id: id }) => readText(id))
      : FUNDS;

    const isCost = chosen === "expense";

    return await sends(
      goingTo(
        money,
        chosen,
        books.accounts[accountNamed(chosen)],
        row.fund_is_fixed === true
          ? null
          : (funds[fund % funds.length] ?? null),
        isCost
          ? {
              expense_function: "management",
              activity_region: "united_states",
            }
          : {},
      ),
      row,
    );
  }

  const canGo = ({ state }: UnvalidatedFields) =>
    state !== "taken_back" && state !== "answers" && state !== "came_back";

  async function pays(but: number) {
    const day = PAID[payouts.length];

    const members = movements.filter(
      ({ facts, early }, index) =>
        !early &&
        facts.currency === "usd" &&
        !payouts.some(({ listed: list }) =>
          list.some((one) => holds(one, facts)),
        ) &&
        facts.created <= secondsOn(dayIn(-1, 21)) &&
        (but >> (index % 8)) % 2 === 0,
    );

    const cents = members.reduce((sum, { facts }) => sum + facts.net, 0);

    if (!day || cents <= 0) {
      return false;
    }

    const paid = paidOn(day.left, day.arrives, cents);
    const facts = members.map((one) => one.facts);
    await reader.pays(paid, facts);

    if (!linked) {
      await linkedChecking(db, org);
      linked = true;
    }

    payouts.push({ id: paid.id, listed: facts });

    return true;
  }

  function monthsToTry(review: UnvalidatedFields, rows: UnvalidatedFields[]) {
    if (isReady(review)) {
      return [null];
    }

    return rows.length > 0 ? [month(-3), month(-2), month(-1)] : [];
  }

  async function releasesOnce() {
    let went = false;

    const gifts = await reviewOf(db, org);

    for (const start of monthsToTry(gifts, listOf(gifts.gifts))) {
      if (start === null || isReady(await reviewOf(db, org, start))) {
        await released(db, org, {}, start);
        went = true;
      }
    }

    const refunds = await refundReview(db, org);

    for (const start of monthsToTry(refunds, listOf(refunds.refunds))) {
      const asked = { p_period_start: start };

      if (start === null || isReady(await refundReview(db, org, asked))) {
        await releaseRefunds(db, org, asked);
        went = true;
      }
    }

    if (isReady(await payoutReview(db, org))) {
      await releasePayouts(db, org);
      went = true;
    }

    return went;
  }

  async function releases() {
    let went = true;

    while (went) {
      went = await releasesOnce();
    }
  }

  async function take(
    step: Step,
    list: Awaited<ReturnType<typeof listed>>,
  ): Promise<"booked" | "changed" | null> {
    if (step.kind === "arrives") {
      const back = has(step.pair, step.back) ? !step.back : step.back;

      if (has(step.pair, back)) {
        return null;
      }

      await arrives(step.pair, back, step);

      return "changed";
    }

    if (step.kind === "hears") {
      const slots = [...unheard];
      const slot = slots[step.of % slots.length];

      if (slot === undefined) {
        return null;
      }

      await hears(slot);

      return "changed";
    }

    if (step.kind === "loses") {
      if (dispute.id === "" || dispute.over) {
        return null;
      }

      await disputeTold(db, org, books.disputed, {
        status: "lost",
        cents: disputedCents,
        on: dayIn(-1, 4),
        id: dispute.id,
      });
      dispute.over = true;
      await learnDispute();

      return "changed";
    }

    if (step.kind === "changes") {
      const late = movements.filter(({ early }) => !early).toReversed();
      const one = late[step.of % late.length];
      const half = one && step.both ? halfOf(one) : undefined;

      if (!one || !(await changes(one, step.how))) {
        return null;
      }

      if (half && !half.early) {
        await changes(half, step.how);
      }

      return "changed";
    }

    if (step.kind === "decides") {
      const row = list.decide[step.row % list.decide.length];

      return row && (await decides(row, step.to, step.fund)) ? "booked" : null;
    }

    if (step.kind === "takes_back") {
      const rows = list.settled.filter(canGo);
      const row = rows[step.row % rows.length];

      return row && (await sends(takingMoneyBack(readText(row.money_id)), row))
        ? "booked"
        : null;
    }

    if (step.kind === "pays") {
      return (await pays(step.but)) ? "changed" : null;
    }

    await releases();

    return "booked";
  }

  async function finishes() {
    for (const slot of unheard) {
      await hears(slot);
    }

    for (const pair of ["dispute", "refund", "early_payment"] as const) {
      if (find(`${pair}/back`) && !find(pair)) {
        await arrives(pair, false);
      }
    }

    if (find("unposted_refund") && !find("unposted")) {
      await arrives("unposted", false);
    }

    if (find("unposted") && !find("unposted_refund")) {
      await arrives("unposted_refund", false);
    }

    if (above && dispute.id !== "" && !dispute.over) {
      await take({ kind: "loses" }, { decide: [], settled: [] });
    }
  }

  async function drains() {
    let isDone = false;
    let rounds = 0;
    let isFree = true;

    while (!isDone && rounds < 14) {
      let went = false;
      const hasReleased = isFree;
      rounds += 1;

      if (isFree) {
        await releases();
      }

      isFree = false;
      const list = await listed();

      const last = list.settled.find(hasToGo);

      if (last) {
        const one = movementNamed(readText(last.money_id));
        const now = await read();

        const hopeless = one !== undefined && canStay(one) && rounds > 6;

        if (
          last.state !== "changed" ||
          (!hopeless && one && !isRight(now.standing, one, last))
        ) {
          went = await sends(takingMoneyBack(readText(last.money_id)), last);
          isFree = went;
        }
      }

      if (!went) {
        const row = list.decide.find(({ reason }) => reason === null);

        if (row) {
          went = await decides(row, rounds, rounds);
        }
      }

      if (!went) {
        isDone = hasReleased;
        isFree = true;
      }
    }
  }

  async function ends(): Promise<"closed" | "open"> {
    await finishes();
    await drains();
    const { now, open, unfinished, end } = await check(null);
    const stuck = open.filter((one) => !canStay(one));

    const left = unfinished.filter(({ listed: list }) =>
      list.every((facts) => {
        const one = movements.find((each) => holds(facts, each.facts));

        return (
          one !== undefined &&
          !canStay(one) &&
          one.facts.reporting_category !== "other_adjustment" &&
          one.facts.amount === facts.amount
        );
      }),
    );

    if (stuck.length > 0 || left.length > 0) {
      wrong("The end leaves a movement open", [
        ...stuck.map(({ slot }) => slot),
        `${left.length} unfinished`,
      ]);
    }

    if (open.length > 0 || unfinished.length > 0) {
      return "open";
    }

    if (now.nowhere.length > 0 || other.gift) {
      return "open";
    }

    if (!end.clear && movements.some(canStay)) {
      return "open";
    }

    if (!end.clear) {
      wrong("The month stays open without a difference");
    }

    try {
      await closedForGood(db, org, month(-3), month(-2), month(-1));
    } catch {
      wrong("The months don't close", await notClear(db, org, month(-1)));
    }

    const faults = await faultsIn(db, org, books.preparation);

    if (faults.length > 0) {
      wrong("The restore check finds something after the close");
    }

    return "closed";
  }

  async function run(steps: Step[], start: Found) {
    let last = start;
    let taken = 0;

    for (const step of steps) {
      const did = await take(step, last.list);

      if (did !== null) {
        taken += 1;
        last = await check(did === "booked" ? last.now : null);
      }
    }

    return { taken, end: await ends() };
  }

  return { run, check };
}
