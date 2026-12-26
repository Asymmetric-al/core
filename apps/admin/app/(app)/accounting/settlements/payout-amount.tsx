import { amountInWords } from "./payout-words";

export function PayoutAmount({
  minor,
  currency,
}: {
  minor: number;
  currency: string;
}) {
  const shown = amountInWords(minor, currency);

  return minor < 0 ? (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">minus {amountInWords(-minor, currency)}</span>
    </>
  ) : (
    shown
  );
}
