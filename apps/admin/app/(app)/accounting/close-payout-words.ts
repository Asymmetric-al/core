import type { CloseItem } from "@asym/api/admin/accounting/close-answer";
import { PAYOUT_EVENTS } from "@asym/api/admin/accounting/processor-payouts";

import { TAKE_IT_BACK } from "./booked-words";
import { COST_UNREAD } from "./cost-words";
import {
  PAYOUT_WAITS,
  payoutName,
  unclearArrival,
} from "./payout-release-words";

import { REFUND_NAMES } from "./refund-words";
import type { LeftOutWords } from "./release-words";

type Words = ReadonlyMap<string, string>;

const NOT_RELEASED = "Not released yet";

const NOT_IN_BOOKS = "Not in these books yet";

const OTHER_CURRENCY = "It’s in a currency Asym can’t record yet";

const DISAGREES = "Your payment processor and these books don’t agree on this";

const titlesOf = (
  words: Record<string, LeftOutWords>,
  prefix: string,
): [string, string][] =>
  Object.entries(words).flatMap(([code, { title }]) =>
    code.startsWith(prefix) ? [[code.slice(prefix.length), title]] : [],
  );

const PAYOUT_STATES: Words = new Map([
  ...titlesOf(PAYOUT_WAITS, "payout_"),
  ["exact", NOT_RELEASED],
  [
    "not_attributable",
    "Your payment processor doesn’t list which transactions are in it",
  ],
  ["payout_in_other_currency", OTHER_CURRENCY],
  [
    "by_hand_differs",
    "Someone booked it by hand with other funds than Asym works out now. Take that entry back under “Entries”, then release the payout",
  ],
]);

const COST_STATES: Words = new Map([
  ...titlesOf(COST_UNREAD, "cost_"),
  ["cost", NOT_RELEASED],
  ["no_cost", NOT_RELEASED],
  ["transfer", NOT_RELEASED],
  ["cost_in_other_currency", OTHER_CURRENCY],
]);

const OPENINGS: Words = new Map([
  [
    "processor_clearing",
    "Your opening balances for money at your payment processor aren’t what it held then",
  ],
  [
    "payout_in_transit",
    "Your opening balances for payouts on their way aren’t what your payment processor had sent then",
  ],
]);

const MOVED: Words = new Map([
  ["charge", "Payment"],
  ["charge_failure", "Failed payment"],
  ["refund", "Refund"],
  ["refund_failure", "Failed refund"],
  ["dispute", "Dispute"],
  ["dispute_reversal", "Dispute won back"],
]);

const MOVEMENTS: Words = new Map([
  ["payment_failed", "Payment that failed after its gift was posted"],
  ["payout_not_read", "Payout that Asym hasn’t read yet"],
  ["dispute_above_gift", "Part of a dispute above what its gift had left"],
  ["gift_not_posted", "Payment whose gift isn’t posted in Contributions yet"],
  ["before_the_opening", "Transaction only partly in your opening balances"],
  [
    "movement_not_ready",
    "A kind of transaction Asym can’t record without your team",
  ],
]);

const ENTRIES: Words = new Map([
  ...Object.entries(REFUND_NAMES),
  ["gift_posted", "Gift"],
  ["processor_cost", "Fee"],
  ["processor_cost_returned", "Returned fee"],
  ["payout_returned", "Payout that came back"],
  ["payout_taken_back", "Payout step that was taken back"],
]);

const BY_HAND: Words = new Map([
  ["money_settled", "Decision of your team"],
  ["money_returned", "Money that moved back"],
]);

const ENTRY_STATES: Words = new Map([
  ["not_at_the_processor", "Your payment processor never counted this money"],
  ["amount_differs", "Your payment processor counted another amount"],
  ["left_behind", "Your payment processor already paid out without it"],
  ["booked_twice", "Your books have this money twice"],
]);

type Told = CloseItem & { state: string; what: string };

function accountWords({ state, date }: Told) {
  if (state === "disconnected") {
    return "An account at your payment processor was disconnected before Asym saw it empty";
  }

  return date === null
    ? "Asym hasn’t read your payment processor’s records yet"
    : "Asym has read your payment processor’s records only up to this day";
}

function openingWords({ state, what, unclearPayouts }: Told) {
  if (state === "payout_arrival_unclear" && unclearPayouts !== undefined) {
    return [
      "At your payment processor when your books opened",
      unclearArrival(unclearPayouts),
    ];
  }

  return state === "opening_not_read"
    ? "Asym hasn’t read what your payment processor held when your books opened"
    : (OPENINGS.get(what) ?? DISAGREES);
}

export const needsMoneyTakeBack = ({ kind, what }: CloseItem) =>
  kind === "entry" && BY_HAND.has(what ?? "");

function entryWords({ state, what }: Told) {
  const byHand = BY_HAND.get(what);
  const why = ENTRY_STATES.get(state) ?? DISAGREES;

  return byHand === undefined
    ? [ENTRIES.get(what) ?? "Entry", why]
    : [byHand, why, TAKE_IT_BACK];
}

function payoutWords({ id, state, what, amountCents }: Told) {
  const event = PAYOUT_EVENTS.find((one) => one === what);

  const name = event
    ? payoutName({ event, amount: amountCents ?? 0 })
    : "Payout";

  return [
    state === "by_hand_differs" && id ? `${name} (${id})` : name,
    state === "" ? NOT_RELEASED : (PAYOUT_STATES.get(state) ?? NOT_IN_BOOKS),
  ];
}

const OF_A_KIND: Words = new Map([
  ["not_in_giving", "at your payment processor that Giving doesn’t know"],
  [
    "amount_differs",
    "that your payment processor changed after a payout had counted it",
  ],
]);

function movementWords({ state, what }: Told) {
  const why = OF_A_KIND.get(state);

  return why === undefined
    ? (MOVEMENTS.get(state) ?? DISAGREES)
    : `${MOVED.get(what) ?? "Transaction"} ${why}`;
}

const balanceWords = ({ state, what }: Told) =>
  state === "balance_differs" && what === "processor_clearing"
    ? "What these books say your payment processor held at the end of this month isn’t what the processor says"
    : DISAGREES;

const WORDS = new Map<string, (item: Told) => string | string[]>([
  ["provider_account", accountWords],
  ["opening", openingWords],
  ["payout", payoutWords],
  [
    "processor_cost",
    ({ state }) => ["Fee", COST_STATES.get(state) ?? NOT_IN_BOOKS],
  ],
  ["provider_movement", movementWords],
  ["entry", entryWords],
  ["balance", balanceWords],
]);

export const providerWords = (item: CloseItem): string[] =>
  [
    WORDS.get(item.kind)?.({
      ...item,
      state: item.state ?? "",
      what: item.what ?? "",
    }) ?? DISAGREES,
  ].flat();
