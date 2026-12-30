import type {
  KnownRefundOfMessage,
  ParkedProviderMessage,
} from "@asym/database/types";

import { parkedMoney } from "./parked-money";

const SUPPORT = "Support has to look at it.";

const NOT_YET = `Core can't record this yet. ${SUPPORT}`;

const UNKNOWN_CAUSE = "Core can't say what stopped this message.";

const causes = new Map<string, string>([
  ["not_read", "Core couldn't read this message."],
  ["incomplete", "The message leaves out something Core needs to record it."],
  ["no_gift", "No gift in Core belongs to this payment."],
  [
    "earlier_gift",
    "The gift was recorded before Core kept refunds and disputes on it.",
  ],
  ["payment_not_recorded", "The payment of the gift isn't recorded yet."],
  [
    "earlier_refund",
    "The gift already shows this refund from its earlier records, and the two don't agree or can't be compared.",
  ],
  [
    "refund_differs",
    "Core holds this refund with another amount or on another gift.",
  ],
  [
    "answer_differs",
    "Core made this refund itself, and the amount it was told then is another one.",
  ],
  [
    "refund_unidentified",
    "The gift shows money paid back without saying which refund it was.",
  ],
  ["above_balance", "The amount is more than what is left of the gift."],
  ["above_gift", "The amount is more than was paid for the gift."],
  [
    "lines_changed",
    "The parts of the gift this refund was meant for no longer hold its amount.",
  ],
  [
    "request_unknown",
    "The refund names a request of Core that Core doesn't know.",
  ],
  ["other_currency", "The currency is another one than the gift's."],
  [
    "dispute_differs",
    "Core holds this dispute with another amount or on another gift.",
  ],
  ["already_recorded", "Core already holds what this message says."],
  ["refund_in_flight", "Core is still making a refund on this gift."],
  [
    "total_incomplete",
    "The refunds Core holds that were paid back by then don't add up to this total.",
  ],
  [
    "settled_otherwise",
    "A person settled a later message that already told how one of these refunds ended.",
  ],
  ["ready", "What stopped this message is gone."],
]);

const steps = new Map<string, string>([
  [
    "not_read",
    "Try it again. Once Giving can read the message, it records it itself.",
  ],
  ["ready", "Try it again. Giving then records it itself."],
  ["earlier_gift", NOT_YET],
  [
    "payment_not_recorded",
    "Giving takes this message up by itself once the payment is recorded.",
  ],
  ["above_balance", NOT_YET],
  ["above_gift", NOT_YET],
  ["lines_changed", NOT_YET],
  ["other_currency", NOT_YET],
  ["refund_in_flight", "Wait until that refund is done, then try again."],
  [
    "total_incomplete",
    "Compare the gift with Stripe. If a refund is missing, wait for Core to record it. If none is missing or you can't tell which refunds make up this total, ask support to review it.",
  ],
]);

const settleSteps: Record<
  Exclude<NonNullable<ParkedProviderMessage["settle"]>, "refunds_fit">,
  string
> = {
  already_recorded: "Settle it. Nothing changes on the gift.",
  superseded:
    "Core holds a later message about the same case. Settle this one. Nothing changes on the gift.",
  no_money_moved:
    "The message says that no money moved, and Core has nothing to undo. Settle it. Nothing changes on a gift, and an older message about the same case that arrives later doesn't change it either.",
  outside_core:
    "If the payment was taken outside Core, settle the message. If it is a gift, record the payment first. Should the payment be recorded later, Core takes the message up again.",
};

const told: Record<
  ParkedProviderMessage["what"],
  Partial<Record<NonNullable<ParkedProviderMessage["told"]>, string>>
> = {
  refund: {
    pending: "The refund is on its way.",
    succeeded: "The money was paid back.",
    failed: "The refund failed or was canceled.",
  },
  refund_total: {
    succeeded: "This is all that was paid back for the payment by then.",
  },
  dispute: {
    warning: "The bank asked about the payment. No money left.",
    open: "The dispute is open.",
    lost: "The dispute was lost.",
    won: "The dispute was won.",
    closed: "The bank closed its question. No money left.",
  },
};

const nouns: Record<ParkedProviderMessage["what"], string> = {
  refund: "Refund",
  refund_total: "Refunds in all",
  dispute: "Dispute",
};

const refundStates = new Map([
  ["confirmed", "paid back"],
  ["pending", "on its way"],
  ["failed", "failed or canceled"],
]);

const disputeStates = new Map([
  ["warning", "a question of the bank"],
  ["open", "open"],
  ["lost", "lost"],
  ["won", "won"],
  ["closed", "closed"],
]);

const elsewhere = (message: ParkedProviderMessage) =>
  message.core?.sameGift === false ? " On another gift." : "";

function held(message: ParkedProviderMessage): string {
  const { core } = message;

  if (!core) {
    return message.what === "refund_total"
      ? "None of the refunds Core recorded for this payment counts as paid back."
      : "Core holds nothing of it.";
  }

  const amount = parkedMoney(core.amount, core.currency);

  if (core.state === "unidentified") {
    return amount
      ? `The gift shows ${amount} paid back without the provider's reference.`
      : "The gift shows money paid back without the provider's reference.";
  }

  const sum = amount ? `: ${amount}` : "";

  if (core.state === "earlier") {
    return `The gift's earlier records show this refund${sum}.${elsewhere(message)}`;
  }

  if (core.state === "asked") {
    return `Core asked for this refund${sum}.${elsewhere(message)}`;
  }

  if (message.what === "refund_total" && core.state === "failed") {
    return `Core holds these refunds. One of them failed or was canceled after this message.${amount ? ` Still paid back today: ${amount}.` : ""}`;
  }

  if (message.what === "refund_total") {
    return amount
      ? `Core holds as paid back for this payment today: ${amount}.`
      : "Core holds refunds of this payment as paid back today.";
  }

  const [noun, states] =
    message.what === "dispute"
      ? (["dispute", disputeStates] as const)
      : (["refund", refundStates] as const);

  const state = states.get(core.state);

  return `Core holds this ${noun}${state ? ` as ${state}` : ""}${sum}.${elsewhere(message)}`;
}

type DayWords = (at: string) => string;

function namedRefunds(
  refunds: KnownRefundOfMessage[],
  currency: string | undefined,
  day: DayWords,
) {
  const named = refunds.map((one) => {
    const amount = parkedMoney(one.amount, currency);
    const state = refundStates.get(one.state) ?? "in a state Core can't name";

    return `${amount ? `of ${amount} ` : ""}${one.on ? `on ${day(one.on)} ` : ""}(${state})`;
  });

  const list = [named.slice(0, -1).join(", "), named.at(-1)]
    .filter(Boolean)
    .join(" and ");

  return `${named.length === 1 ? "refund" : "refunds"} ${list}`;
}

function fittingRefunds(message: ParkedProviderMessage, day: DayWords) {
  const { countedRefunds = [], otherRefunds = [], currency } = message;
  const fits = `This total fits the ${namedRefunds(countedRefunds, currency, day)}.`;

  const others =
    otherRefunds.length > 0
      ? ` Core also knows the ${namedRefunds(otherRefunds, currency, day)}, which this total doesn't count.`
      : "";

  return `${fits}${others} Check in Stripe that each refund on this payment matches exactly one shown here by amount and status. Compare the dates where shown. Settle only if both lists match in full. Nothing changes on the gift.`;
}

function causeOf(message: ParkedProviderMessage, day: DayWords) {
  const cause = causes.get(message.cause) ?? UNKNOWN_CAUSE;

  if (message.returnedBy && message.cause === "total_incomplete") {
    const { amount, failedAt } = message.returnedBy;
    const money = parkedMoney(amount, message.currency);

    return `A refund ${money ? `of ${money} ` : ""}failed or was canceled${failedAt ? ` on ${day(failedAt)}` : ""}. ${cause}`;
  }

  return cause;
}

function nextStep(message: ParkedProviderMessage, day: DayWords): string {
  if (message.settle === "refunds_fit") {
    return fittingRefunds(message, day);
  }

  if (message.settle) {
    return settleSteps[message.settle];
  }

  if (
    message.cause === "total_incomplete" &&
    message.countedRefunds &&
    message.countedRefunds.length > 0
  ) {
    const refunds = [
      ...message.countedRefunds,
      ...(message.otherRefunds ?? []),
    ];

    return `Core knows the ${namedRefunds(refunds, message.currency, day)}. You need the amounts and currency to check this total. Leave this message open and ask support to review it.`;
  }

  if (message.canIdentify) {
    return "If this is the refund the gift already shows, say so. Giving then records it.";
  }

  if (message.giftLowered) {
    return "The gift was corrected to less than was paid. Correct it to what was really paid first, then try again.";
  }

  if (message.cause === "no_gift" && message.requestOpen) {
    return "Core asked for a payment on this account and doesn't know yet how that ended. Wait until it is known; then this message can be settled if the payment wasn't taken through Core.";
  }

  if (message.cause === "no_gift") {
    return message.canRetry
      ? "Try it again. If the payment is a gift, record it first."
      : "Core knows this payment, so the message can't be settled. Record the payment first; Giving then takes this message up by itself.";
  }

  return steps.get(message.cause) ?? SUPPORT;
}

export function stoppedMessageWords(
  message: ParkedProviderMessage,
  day: DayWords,
) {
  const amount = parkedMoney(message.amount, message.currency);
  const paid = parkedMoney(message.giftAmount, message.giftCurrency);
  const noun = nouns[message.what];
  const joined = message.what === "refund_total" ? ": " : " of ";

  return {
    title: amount ? `${noun}${joined}${amount}` : noun,
    told: message.told ? (told[message.what][message.told] ?? null) : null,
    cause: causeOf(message, day),
    held: held(message),
    paid: paid ? `${paid} was paid for the gift.` : null,
    next: nextStep(message, day),
  };
}
