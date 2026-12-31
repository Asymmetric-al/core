import {
  isCheckoutJsonList,
  isCheckoutNumber,
  isCheckoutRecordValue,
  isCheckoutString,
} from "./checkout-words";
import type { CheckoutJsonValue } from "./checkout-words";

export type KeptTerms =
  | { fundId: string; digest: string }
  | { missionary: true; digest: string; lines: readonly number[] };

export type FundTerms = KeptTerms & { text: string };

const isPosition = (value: CheckoutJsonValue): value is number =>
  isCheckoutNumber(value) && Number.isInteger(value) && value > 0;

export function keptTermsFrom(value: CheckoutJsonValue): KeptTerms[] {
  if (!isCheckoutJsonList(value)) {
    return [];
  }

  return value.flatMap((item): KeptTerms[] => {
    if (!isCheckoutRecordValue(item) || !isCheckoutString(item.digest)) {
      return [];
    }

    const { fundId, missionary, digest, lines } = item;

    if (missionary === true) {
      return isCheckoutJsonList(lines) &&
        lines.length > 0 &&
        lines.every(isPosition)
        ? [{ missionary, digest, lines }]
        : [];
    }

    return isCheckoutString(fundId) ? [{ fundId, digest }] : [];
  });
}

export function fundTermsFrom(value: CheckoutJsonValue): FundTerms[] {
  if (!isCheckoutJsonList(value)) {
    return [];
  }

  return value.flatMap((item) => {
    const text = isCheckoutRecordValue(item) ? item.text : null;

    return isCheckoutString(text)
      ? keptTermsFrom([item]).map((kept) => ({ ...kept, text }))
      : [];
  });
}

export const withoutWords = (terms: readonly FundTerms[]): KeptTerms[] =>
  terms.map(({ text: _text, ...kept }) => kept);

export type ShownTerms = {
  fundTerms?: { fundId: string; digest: string }[];
  missionaryTerms?: { digest: string; lines: readonly number[] };
};

export function shownTerms(terms: readonly KeptTerms[]): ShownTerms {
  const shown: ShownTerms = {};

  for (const item of terms) {
    if ("missionary" in item) {
      shown.missionaryTerms = { digest: item.digest, lines: item.lines };
    } else {
      shown.fundTerms = [
        ...(shown.fundTerms ?? []),
        { fundId: item.fundId, digest: item.digest },
      ];
    }
  }

  return shown;
}

export const sameTerms = (
  left: readonly KeptTerms[],
  right: readonly KeptTerms[],
) => JSON.stringify(shownTerms(left)) === JSON.stringify(shownTerms(right));

export function FundTermsList(props: { terms: readonly FundTerms[] }) {
  if (props.terms.length === 0) {
    return null;
  }

  return (
    <ul className="flex flex-col gap-3">
      {props.terms.map((terms) => (
        <li
          key={"fundId" in terms ? terms.fundId : "missionary"}
          className="text-sm whitespace-pre-line wrap-anywhere"
        >
          {terms.text}
        </li>
      ))}
    </ul>
  );
}
