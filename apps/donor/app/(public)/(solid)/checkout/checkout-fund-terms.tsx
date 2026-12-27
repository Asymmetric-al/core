import {
  isCheckoutJsonList,
  isCheckoutRecordValue,
  isCheckoutString,
} from "./checkout-words";
import type { CheckoutJsonValue } from "./checkout-words";

export type FundTerms = {
  fundId: string;
  name: string;
  text: string;
  digest: string;
};

export function fundTermsFrom(value: CheckoutJsonValue): FundTerms[] {
  if (!isCheckoutJsonList(value)) {
    return [];
  }

  return value.flatMap((item) => {
    if (!isCheckoutRecordValue(item)) {
      return [];
    }

    const { fundId, name, text, digest } = item;

    return isCheckoutString(fundId) &&
      isCheckoutString(name) &&
      isCheckoutString(text) &&
      isCheckoutString(digest)
      ? [{ fundId, name, text, digest }]
      : [];
  });
}

export const shownDigests = (terms: readonly FundTerms[]) =>
  terms.map(({ fundId, digest }) => ({ fundId, digest }));

export const sameTerms = (
  left: readonly FundTerms[],
  right: readonly FundTerms[],
) => JSON.stringify(shownDigests(left)) === JSON.stringify(shownDigests(right));

export function FundTermsList(props: { terms: readonly FundTerms[] }) {
  if (props.terms.length === 0) {
    return null;
  }

  return (
    <ul className="flex flex-col gap-3">
      {props.terms.map((terms) => (
        <li
          key={terms.fundId}
          className="text-sm whitespace-pre-line wrap-anywhere"
        >
          {terms.text}
        </li>
      ))}
    </ul>
  );
}
