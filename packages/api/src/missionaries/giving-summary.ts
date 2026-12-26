import { z } from "zod";

import {
  commonMoneyCurrency,
  knownCurrency,
} from "../missionary-portal/currency";
import { ApiHttpError } from "../shared/api-http-error";

const givingSummarySchema = z.strictObject({
  days: z.array(
    z.strictObject({
      gift_date: z.iso.date(),
      kind: z.string().nullable(),
      currency: z.string().nullable(),
      cents: z.number(),
    }),
  ),
  year: z.strictObject({
    gift_count: z.int().nonnegative(),
    median_cents: z.number().nullable(),
    partners_before: z.int().nonnegative(),
    partners_again: z.int().nonnegative(),
  }),
});

export function summaryMonthParam(request: { url: string }): string | null {
  const month = new URL(request.url).searchParams.get("month");

  return month !== null && /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month)
    ? `${month}-01`
    : null;
}

export function givingSummaryAnswer(data: z.input<typeof z.json>) {
  const summary = givingSummarySchema.safeParse(data);

  if (!summary.success) {
    throw new ApiHttpError(500, "Internal server error");
  }

  const { days, year } = summary.data;

  const donations = days.map((day) => ({
    id: `${day.gift_date} ${day.kind} ${day.currency}`,
    amount: day.cents,
    currency: knownCurrency(day.currency),
    donation_type: day.kind,
    created_at: `${day.gift_date}T00:00:00.000Z`,
    gift_date: day.gift_date,
    status: "completed",
  }));

  return {
    donations,
    currency: commonMoneyCurrency(donations),
    lastYear: {
      giftCount: year.gift_count,
      medianGiftCents: year.median_cents,
      priorPartners: year.partners_before,
      retainedPartners: year.partners_again,
    },
  };
}
