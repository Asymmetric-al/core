import { z } from "zod";

import { formatMoney, isSupportedCurrency } from "../../money";

const paymentLimit = {
  currency: z.string(),
  paidCents: z.int().positive(),
  maximumCents: z.int().nonnegative(),
};

export const onlinePaymentSchema = z.union([
  z
    .object({
      ...paymentLimit,
      refundedCents: z.int().nonnegative(),
      lostCents: z.int().nonnegative(),
    })
    .refine(
      ({ paidCents, refundedCents, lostCents, maximumCents }) =>
        maximumCents === Math.max(0, paidCents - refundedCents - lostCents),
      { message: "The limit does not match the payment." },
    ),
  z
    .object({
      ...paymentLimit,
      refundedCents: z.null(),
      lostCents: z.null(),
    })
    .refine(({ paidCents, maximumCents }) => maximumCents <= paidCents, {
      message: "The limit is higher than the payment.",
    }),
]);

export function onlinePaymentText(
  payment: z.infer<typeof onlinePaymentSchema>,
) {
  const { currency, paidCents, refundedCents, lostCents, maximumCents } =
    payment;

  if (!isSupportedCurrency(currency)) {
    return null;
  }

  const money = (amount: number) => formatMoney(amount, currency, "en-US");
  const paid = `The donor paid ${money(paidCents)}`;

  const restricted = lostCents === null || refundedCents === null;

  if (restricted && maximumCents < paidCents) {
    const limit = money(maximumCents);
    const exhausted = "Its amount can't be corrected any more.";

    const notice =
      maximumCents === 0
        ? exhausted
        : `The amount can be corrected up to ${limit}.`;

    const refusal =
      maximumCents === 0
        ? exhausted
        : `The amount can't be higher than ${limit}.`;

    return {
      notice: `${paid} online. ${notice}`,
      refusal: `This gift was paid online. ${refusal}`,
    };
  }

  const refund =
    !restricted && refundedCents ? ` and got ${money(refundedCents)} back` : "";

  const loss =
    !restricted && lostCents
      ? `${refund ? "," : ""} and ${money(lostCents)} was lost in a dispute`
      : "";

  const limit = refund || loss ? money(maximumCents) : "that";

  const reason =
    maximumCents === 0
      ? "its amount can't be corrected any more."
      : `the amount can't be higher than ${limit}.`;

  return {
    notice: `${paid} online${refund}${loss}.`,
    refusal: `This gift was paid online. ${paid}${refund}${loss}, so ${reason}`,
  };
}
