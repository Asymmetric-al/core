import type {
  Payout,
  PayoutComposition,
  PayoutDetail,
  PayoutReading,
  TransactionClass,
  UnattributedReason,
} from "@asym/api/admin/accounting/payouts-answer";
import { fromStripeMinorUnits, isSupportedCurrency } from "@asym/api/money";
import type { Badge } from "@asym/ui/components/shadcn/badge";
import type { ComponentProps } from "react";

import { bankAmount } from "../bank-words";

const bankUnitsPer100 = (currency: string) =>
  isSupportedCurrency(currency)
    ? fromStripeMinorUnits(100, currency, "charge")
    : 100;

export const comparesWithBank = (currency: string) =>
  bankUnitsPer100(currency) === 100;

export function amountInWords(minor: number, currency: string) {
  const units = (minor * bankUnitsPer100(currency)) / 100;

  if (!isSupportedCurrency(currency) || !Number.isInteger(units)) {
    return `${minor.toLocaleString("en-US")} ${currency.toUpperCase()} in the payment processor’s smallest unit`;
  }

  return `${units < 0 ? "-" : ""}${bankAmount(Math.abs(units), currency)}`;
}

export const counted = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

interface StateWords {
  label: string;
  variant: ComponentProps<typeof Badge>["variant"];
  says: string;
}

export const STATES: Record<Payout["state"], StateWords> = {
  exact: {
    label: "Adds up",
    variant: "success",
    says: "Asym read every transaction the payment processor lists for this payout. Together they are the payout’s amount, to the cent.",
  },
  unknown_kind: {
    label: "Unknown kind",
    variant: "warning",
    says: "It adds up, but it holds a kind of transaction Asym doesn’t know yet. Your team can’t settle this. Contact support so Asym can add it.",
  },
  differs: {
    label: "Doesn’t match",
    variant: "destructive-subtle",
    says: "Asym can’t verify all the details of this payout. It checks again automatically. If the problem continues, contact support. Nobody can change the list by hand.",
  },
  waiting: {
    label: "Waiting for details",
    variant: "outline",
    says: "The payment processor hasn’t finished its list for this payout. Asym reads it when it’s ready.",
  },
  not_read: {
    label: "Not read yet",
    variant: "outline",
    says: "Asym hasn’t read what this payout is made of, or something in it changed since. Asym reads it again by itself.",
  },
  not_attributable: {
    label: "No list",
    variant: "outline",
    says: "The payment processor doesn’t say which transactions are in this payout. It does that only for standard payouts it sends by itself. Asym doesn’t guess.",
  },
  gone: {
    label: "Not known anymore",
    variant: "warning",
    says: "The payment processor no longer knows this payout. What Asym read before is kept. Contact support if your bank received it.",
  },
};

export function problemsInWords({
  problems,
  amountMinor,
  differenceMinor,
  currency,
}: Payout) {
  const listed = amountInWords(amountMinor - (differenceMinor ?? 0), currency);

  const words: Record<Payout["problems"][number], string> = {
    sum_differs: `The listed transactions add up to ${listed}, not to the payout’s ${amountInWords(amountMinor, currency)}.`,
    debit_missing:
      "Asym hasn’t independently confirmed how this payout affected your balance with the payment processor.",
    debit_differs:
      "The payment processor’s balance transaction doesn’t match this payout.",
    currency: "It lists transactions in another currency.",
    balance_type: "It lists transactions from more than one kind of balance.",
    in_another_payout:
      "Another payout lists one of these transactions too. Asym can’t tell which payout it belongs to.",
  };

  return problems.map((problem) => words[problem]);
}

const STATUSES = new Map([
  [
    "paid",
    {
      label: "Paid",
      sends: "The payment processor says it was paid.",
      takes: "The payment processor says it took this amount from your bank.",
    },
  ],
  [
    "in_transit",
    {
      label: "On its way",
      sends: "The payment processor says it’s on its way to your bank.",
      takes:
        "The payment processor says it’s taking this amount from your bank.",
    },
  ],
  [
    "pending",
    {
      label: "Not sent yet",
      sends: "The payment processor hasn’t sent it yet.",
      takes:
        "The payment processor hasn’t asked your bank for this amount yet.",
    },
  ],
  [
    "failed",
    {
      label: "Failed",
      sends:
        "The payment processor says it failed. The money went back to your balance there.",
      takes:
        "The payment processor says it failed. Your bank didn’t pay this amount.",
    },
  ],
  [
    "canceled",
    {
      label: "Canceled",
      sends: "The payment processor says it was canceled.",
      takes: "The payment processor says it was canceled.",
    },
  ],
]);

const takesFromBank = ({ amountMinor }: Payout) => amountMinor < 0;

export function dueInWords(payout: Payout) {
  if (payout.amountMinor === 0) {
    return "payout date";
  }

  return takesFromBank(payout) ? "due from your bank" : "due at your bank";
}

const processorStatus = ({ status }: Payout) => status.replaceAll("_", " ");

export function statusLabel(payout: Payout) {
  if (payout.amountMinor === 0) {
    return `Marked “${processorStatus(payout)}”`;
  }

  return STATUSES.get(payout.status)?.label ?? processorStatus(payout);
}

function statusInWords(payout: Payout) {
  if (payout.state === "gone") {
    return `What Asym read last: ${statusLabel(payout).toLowerCase()}.`;
  }

  if (payout.amountMinor === 0) {
    return `The payment processor marked this payout “${processorStatus(payout)}”.`;
  }

  const words = STATUSES.get(payout.status);

  return words
    ? words[takesFromBank(payout) ? "takes" : "sends"]
    : `The payment processor calls it “${processorStatus(payout)}”.`;
}

export function transferInWords(payout: Payout) {
  const { failureCode, isReversal, wasReversed } = payout;
  const zero = payout.amountMinor === 0;

  const reversal = zero
    ? "It’s marked as a reversal of an earlier payout."
    : "It takes back an earlier payout.";

  const reversed = zero
    ? "It was later marked as reversed."
    : "It was taken back later.";

  return [
    statusInWords(payout),
    failureCode ? `Its reason: ${failureCode.replaceAll("_", " ")}.` : null,
    isReversal ? reversal : null,
    wasReversed ? reversed : null,
    zero ? "No money moved." : null,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

const neverArrives = ({ status }: Payout) =>
  status === "failed" || status === "canceled";

export function bankLabel(payout: Payout) {
  const { bankDifferenceMinor: difference, currency } = payout;

  if (payout.amountMinor === 0) {
    return "No money moved";
  }

  if (neverArrives(payout)) {
    return "Nothing to find at the bank";
  }

  if (!comparesWithBank(currency)) {
    return "Not compared with your bank rows";
  }

  if (difference === null) {
    return "No bank row to compare near its day";
  }

  return difference === 0
    ? "A bank row has the same amount"
    : `Closest bank row is ${amountInWords(Math.abs(difference), currency)} off`;
}

export function feeCheckInWords({
  balanceWindow,
  costEvidence,
  payout,
}: PayoutDetail) {
  if (balanceWindow) {
    return "The balance alone can’t show which fees belong to this payout.";
  }

  if (!costEvidence) {
    return "Not checked against the processor’s balance yet.";
  }

  const { totalMinor, costCount, missing, differs, unclassified } =
    costEvidence;

  if (totalMinor === null) {
    const reasons = [
      missing ? `${missing} missing` : null,
      differs ? `${differs} ${differs === 1 ? "differs" : "differ"}` : null,
      unclassified ? `${unclassified} unclassified` : null,
    ]
      .filter(Boolean)
      .join(", ");

    return `Compare the listed transactions and the transfer with the processor’s balance (${reasons}).`;
  }

  const checked = "Checked against the processor’s balance.";

  if (costCount === 0) {
    return `No fees or taxes. ${checked}`;
  }

  if (totalMinor === 0) {
    return `Fees and credits cancel out. ${checked}`;
  }

  const amount = amountInWords(Math.abs(totalMinor), payout.currency);
  const kind = totalMinor < 0 ? "net credit" : "in net fees and taxes";

  return `${amount} ${kind}, already included in the payout. ${checked}`;
}

export function bankInWords({
  payout,
  bankLines,
  bankAccountCount,
}: PayoutDetail) {
  if (payout.amountMinor === 0) {
    return "No money moved, so there’s no bank transfer to compare.";
  }

  if (neverArrives(payout)) {
    return "This payout didn’t go through, so there’s no bank row to look for.";
  }

  if (!comparesWithBank(payout.currency)) {
    return `Asym can’t compare ${payout.currency.toUpperCase()} payouts with your bank rows yet.`;
  }

  if (bankAccountCount === 0) {
    return `No bank account in ${payout.currency.toUpperCase()} is set up in Accounting yet. Add one there, then its bank activity.`;
  }

  const same = bankLines.filter(({ differenceMinor }) => differenceMinor === 0);

  if (same.length > 1) {
    return "More than one bank row near its day has the same amount. Check which one is this payout.";
  }

  if (same.length === 1) {
    return "One bank row near its day has the same amount. Check that it’s this payout: the amount alone doesn’t prove it.";
  }

  return bankLines.length === 0
    ? `For posted ${takesFromBank(payout) ? "withdrawals" : "deposits"} in ${payout.currency.toUpperCase()}, there’s no bank row near its day yet. Check whether the bank activity for those days is in Accounting.`
    : "No bank row near its day has the same amount.";
}

export function differenceInWords(difference: number, payout: Payout) {
  if (difference === 0) {
    return "Same amount";
  }

  return `${amountInWords(Math.abs(difference), payout.currency)} ${
    difference > 0 === takesFromBank(payout) ? "less" : "more"
  } than the payout`;
}

export const REASONS: Record<
  UnattributedReason,
  { title: string; says: string }
> = {
  not_in_giving: {
    title: "No gift found",
    says: "Taken outside Asym, not recorded here, or recorded in an older way this page doesn’t read.",
  },
  gift_not_posted: {
    title: "Gift not posted yet",
    says: "Your team posts it in Contributions.",
  },
  identity_differs: {
    title: "Payment details disagree",
    says: "Compare the payment references on the payout and the balance transaction. Asym can’t match this transaction to a gift.",
  },
  not_booked: {
    title: "Not on the gift",
    says: "The gift has no entry for this refund or dispute.",
  },
  dispute_won: {
    title: "Dispute you won",
    says: "The gift stays as it was, so this counts for no fund.",
  },
  dispute_open: {
    title: "Open dispute",
    says: "It counts for no fund until the dispute is decided.",
  },
  payment_failed: {
    title: "Linked to a failed payment",
    says: "A payment failed. If the processor doesn’t say which one, Asym leaves all possible matches out of fund totals.",
  },
  repeated: {
    title: "Listed more than once",
    says: "The payment processor lists this payment, refund or dispute more than once. Asym can’t tell which one belongs to the gift.",
  },
  amount_differs: {
    title: "Amount isn’t the gift’s",
    says: "The gift says another amount. Check it in Contributions.",
  },
  other_currency: {
    title: "Gift in another currency",
    says: "The gift was posted in another currency.",
  },
};

const CLASSES: Record<NonNullable<TransactionClass>, string> = {
  charge: "Payment",
  charge_failure: "Failed payment",
  refund: "Refund",
  refund_failure: "Refund that failed",
  dispute: "Dispute",
  dispute_reversal: "Dispute won back",
  provider_fee: "Fee",
  tax: "Tax on fees",
  reserve: "Money held back or let go",
  minimum_balance: "Minimum balance held or let go",
  advance: "Advance",
  conversion: "Currency exchange",
  payout: "Another payout",
  payout_reversal: "Payout that failed or was canceled",
  topup: "Money added from your bank",
  topup_reversal: "Added money taken back",
};

const UNKNOWN_CLASS = "A kind Asym doesn’t know";

export const classInWords = (name: TransactionClass) =>
  name === null ? UNKNOWN_CLASS : CLASSES[name];

export const NOT_A_FUND = "Gifts for missionaries";

const countOf = (parts: readonly { count: number }[]) =>
  parts.reduce((sum, { count }) => sum + count, 0);

export function giftsInWords({
  funds,
  unattributed,
  other,
  otherCurrencyCount,
}: PayoutComposition) {
  const without = countOf(unattributed);

  const unplaced =
    otherCurrencyCount + countOf(other.filter((part) => part.class === null));

  if (without > 0 || unplaced > 0) {
    return [
      without > 0
        ? `${counted(without, "payment, refund or dispute", "payments, refunds or disputes")} ${
            without === 1 ? "is" : "are"
          } counted for no fund. ${
            without === 1 ? "The reason is" : "The reasons are"
          } below.`
        : null,
      unplaced > 0
        ? `Asym can’t place ${counted(unplaced, without > 0 ? "other transaction" : "transaction")}: ${
            unplaced === 1
              ? "its kind isn’t known, or it’s"
              : "their kind isn’t known, or they’re"
          } in another currency.`
        : null,
    ]
      .filter((part) => part !== null)
      .join(" ");
  }

  return funds.length > 0
    ? "Every payment, refund and dispute is tied to a posted gift in Asym."
    : "It holds no payment, refund or dispute.";
}

const FIXED_BY_YOU =
  "An administrator can check it in Settings, under Payment accounts.";

const FIXED_BY_ASYM = "Asym tries again by itself.";

export const FAILURES: Record<NonNullable<PayoutReading["failure"]>, string> = {
  access_lost: `Asym lost access to your payment account. ${FIXED_BY_YOU}`,
  access_refused: `The payment processor refuses to show Asym your payouts. ${FIXED_BY_YOU}`,
  key_refused:
    "The payment processor refuses Asym’s own access. Contact support.",
  arithmetic: `The payment processor’s answer didn’t add up. ${FIXED_BY_ASYM}`,
  malformed: `The payment processor’s answer couldn’t be read. ${FIXED_BY_ASYM}`,
  no_answer: `The payment processor didn’t answer. ${FIXED_BY_ASYM}`,
  page_refused: `Asym couldn’t keep the last answer. ${FIXED_BY_ASYM}`,
  rate_limited: `The payment processor asked Asym to wait. ${FIXED_BY_ASYM}`,
  read_failed: `The last reading stopped. ${FIXED_BY_ASYM}`,
};
