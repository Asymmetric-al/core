import {
  BANK_AMOUNT_LIMIT,
  BANK_LABEL_LIMIT,
  BANK_REFUSED,
} from "@asym/api/admin/accounting/bank-answer";
import type {
  BankAccount,
  BankObservation,
  BankStatement,
} from "@asym/api/admin/accounting/bank-answer";
import {
  CURRENCY_METADATA,
  minorUnitExponent,
  parseMoneyToMinorUnits,
} from "@asym/api/money";

import type { BankChange, BankChanged } from "./bank-api";
import type { ChangeTitles } from "./use-change";

export const CHANGE_TITLES: Record<BankChange["kind"], ChangeTitles> = {
  account: {
    refused: "The account wasn’t added",
    lost: "The account isn’t confirmed",
    saved: "The account was added",
  },
  confirm: {
    refused: "It wasn’t saved",
    lost: "Your save isn’t confirmed",
    saved: "Confirmation saved",
  },
  withdraw_confirmation: {
    refused: "It wasn’t withdrawn",
    lost: "Withdrawal isn’t confirmed",
    saved: "Confirmation withdrawn",
  },
  withdraw_statement: {
    refused: "It wasn’t withdrawn",
    lost: "Withdrawal isn’t confirmed",
    saved: "Statement withdrawn",
  },
  import: {
    refused: "It wasn’t imported",
    lost: "The import isn’t confirmed",
    saved: "Statement imported",
  },
};

export const FILES_NOT_SCANNED =
  "Files are type checked, not scanned for viruses.";

export const counted = (count: number, one = "row", many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const rowsInWords = (
  ranges: readonly (readonly [number, number])[],
  total = 0,
  most = 10,
) => {
  const named = ranges.reduce(
    (sum, [first, last]) => sum + last - first + 1,
    0,
  );

  const shown = ranges
    .slice(0, most)
    .map(([first, last]) => (first === last ? `${first}` : `${first}–${last}`));

  const single = ranges.length === 1 && ranges[0]?.[0] === ranges[0]?.[1];

  return `${single ? "Row" : "Rows"} ${shown.join(", ")}${
    ranges.length > most || total > named ? " and more" : ""
  }`;
};

export function changedWords(changed: BankChanged, filesCanBeAdded: boolean) {
  switch (changed.kind) {
    case "account": {
      return {
        title: "The account was added",
        details: [
          filesCanBeAdded
            ? "You can import a statement for it now."
            : "You can confirm by hand what it shows.",
        ],
      };
    }

    case "confirm": {
      return {
        title: "Confirmation saved",
        details: changed.savedBefore
          ? [
              "An earlier try had saved it, so nothing was added now. If the bank moved the money twice, confirm it once more.",
            ]
          : [],
      };
    }

    case "withdraw_confirmation": {
      return { title: "Confirmation withdrawn", details: [] };
    }

    case "withdraw_statement": {
      return {
        title: "Statement withdrawn",
        details: [
          `${counted(changed.withdrawnCount)} withdrawn.`,
          ...(changed.restoredCount > 0
            ? [
                `${counted(changed.restoredCount)} from earlier statements shown again.`,
              ]
            : []),
        ],
      };
    }

    case "already_imported": {
      return {
        title: "Already imported",
        details: ["This file is in your list of statements, once."],
      };
    }

    case "imported": {
      const { newCount, changedCount, alreadyCount, leftOutCount } = changed;

      return {
        title: "Statement imported",
        details: [
          `${counted(newCount, "new row")}.`,
          ...(changedCount > 0
            ? [`${counted(changedCount, "changed row")}.`]
            : []),
          ...(alreadyCount > 0
            ? [`${counted(alreadyCount)} counted as already imported.`]
            : []),
          ...(leftOutCount > 0
            ? [`${counted(leftOutCount)} left out: the amount is zero.`]
            : []),
        ],
      };
    }

    default: {
      return changed satisfies never;
    }
  }
}

export const SOURCES: Record<BankObservation["sourceLane"], string> = {
  statement_import: "From a statement",
  staff_confirmed: "Confirmed by hand",
};

export const STANDINGS: Record<
  Exclude<BankObservation["standing"], "current">,
  string
> = {
  withdrawn: "Withdrawn",
  replaced: "Replaced",
};

export const STATEMENT_STANDINGS: Record<
  Exclude<BankStatement["standing"], "live">,
  string
> = { withdrawn: "Withdrawn", replaced: "Replaced" };

export const DIRECTIONS = {
  money_in: "Money in",
  money_out: "Money out",
} as const;

const isDecimal = (text: string): text is Intl.StringNumericLiteral =>
  /^\d+(?:\.\d+)?$/u.test(text);

export function bankAmount(minor: number | string, currency: string) {
  const exponent = minorUnitExponent(currency);
  const digits = String(minor).padStart(exponent + 1, "0");
  const whole = digits.slice(0, digits.length - exponent);

  const decimal =
    exponent === 0 ? whole : `${whole}.${digits.slice(-exponent)}`;

  return isDecimal(decimal)
    ? new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        minimumFractionDigits: exponent,
        maximumFractionDigits: exponent,
      }).format(decimal)
    : decimal;
}

const PLAIN = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u;

export function minorOf(text: string, currency: string) {
  const given = text.trim();

  if (!PLAIN.test(given)) {
    return null;
  }

  try {
    const minor = parseMoneyToMinorUnits(given.replaceAll(",", ""), currency);

    return minor > 0 && minor <= BANK_AMOUNT_LIMIT ? minor : null;
  } catch {
    return null;
  }
}

const ONE_COMMA = /^(\d{1,3}),(\d{3})$/u;

export function amountProblem(text: string, currency: string | undefined) {
  if (currency === undefined) {
    return text.trim() === "" ? BANK_REFUSED.amount_invalid : undefined;
  }

  const [, before, after] = ONE_COMMA.exec(text.trim()) ?? [];

  if (before && after && minorUnitExponent(currency) === after.length) {
    return `Enter ${before}.${after} or ${Number(before + after)}. A comma can mean either one.`;
  }

  return minorOf(text, currency) === null
    ? BANK_REFUSED.amount_invalid
    : undefined;
}

export const accountName = ({ label, last4 }: BankAccount) =>
  last4 === null ? label : `${label} (ends in ${last4})`;

const names = new Intl.DisplayNames("en-US", { type: "currency" });

export const currencyChoices = Object.keys(CURRENCY_METADATA).map((code) => ({
  value: code.toLowerCase(),
  label: `${code} · ${names.of(code) ?? code}`,
}));

const lettersIn = (text: string) => (text.match(/./gsu) ?? []).length;

const digitsIn = (text: string) =>
  (text.normalize("NFKC").match(/\p{Nd}/gu) ?? []).length;

export function labelProblem(label: string) {
  const name = label.trim();

  if (name === "" || lettersIn(name) > BANK_LABEL_LIMIT) {
    return BANK_REFUSED.account_label_invalid;
  }

  return digitsIn(name) > 4 ? BANK_REFUSED.account_label_has_number : undefined;
}

export const last4Problem = (last4: string) =>
  last4.trim() === "" || /^\d{4}$/u.test(last4.trim())
    ? undefined
    : BANK_REFUSED.account_last4_invalid;

export function bankDayProblem(day: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) {
    return BANK_REFUSED.bank_date_invalid;
  }

  return day > today ? BANK_REFUSED.bank_date_in_the_future : undefined;
}
