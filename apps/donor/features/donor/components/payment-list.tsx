import { CARD_PROCESSING_FEE_NAME } from "@asym/api/donate/fee-policy";

type Gift = { id: string; label: string; cents: number };

function PaymentLine({
  label,
  amount,
  total = false,
}: {
  label: string;
  amount: string;
  total?: boolean;
}) {
  return (
    <li
      className={
        total
          ? "flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm font-semibold"
          : "flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm"
      }
    >
      <span className="flex-1 basis-32 wrap-anywhere">{label}</span>
      <span className="ms-auto tabular-nums">{amount}</span>
    </li>
  );
}

export function PaymentList({
  gifts,
  feeCents,
  totalCents,
  monthly,
  money,
}: {
  gifts: Gift[];
  feeCents: number;
  totalCents: number;
  monthly: boolean;
  money: (cents: number) => string;
}) {
  return (
    <ul aria-label="Your payment" className="flex flex-col divide-y">
      {gifts.map(({ id, label, cents }) => (
        <PaymentLine key={id} label={label} amount={money(cents)} />
      ))}
      {feeCents > 0 ? (
        <PaymentLine
          label={CARD_PROCESSING_FEE_NAME}
          amount={money(feeCents)}
        />
      ) : null}
      <PaymentLine
        total
        label={monthly ? "Total each month" : "Total"}
        amount={money(totalCents)}
      />
    </ul>
  );
}
