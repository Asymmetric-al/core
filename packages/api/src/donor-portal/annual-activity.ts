import { z } from "zod";

import { isSupportedCurrency } from "../money";
import { ApiHttpError } from "../shared/http-errors";

import type { RequestSessionClient } from "../shared/request-session-client";

const gift = z.object({
  id: z.string().min(1),
  date: z.iso.date(),
  designation: z.string(),
  currency: z.string().refine(isSupportedCurrency),
  gross: z.number().int().nonnegative(),
  refunded: z.number().int().nonnegative(),
  source: z.enum(["legacy", "posted", "import", "previous_system"]),
  purposes: z
    .array(
      z.object({ name: z.string(), gross: z.number().int().nonnegative() }),
    )
    .optional(),
  fee_cover: z.number().int().nonnegative().optional(),
});

const pages = z.array(
  z.object({
    page_number: z.number().int().positive(),
    gift_count: z.number().int().nonnegative(),
    donor_name: z.string(),
    donor_email: z.string().nullable(),
    gifts: z.array(gift),
  }),
);

const PAGE_SIZE = 500;

export function incompleteActivity() {
  return new ApiHttpError(
    503,
    "The complete year is unavailable. Please try the download again.",
  );
}

export async function loadAnnualActivity(
  client: RequestSessionClient,
  year: number,
) {
  const { data, error, count } = await client
    .rpc("donor_annual_activity", { p_year: year }, { count: "exact" })
    .order("page_number");

  if (error || count === null || count === undefined) {
    throw incompleteActivity();
  }

  const result = pages.safeParse(data);

  if (!result.success || result.data.length !== count) {
    throw incompleteActivity();
  }

  const first = result.data[0];

  if (!first) {
    throw new ApiHttpError(404, "Giving activity not found.");
  }

  if (count !== Math.max(1, Math.ceil(first.gift_count / PAGE_SIZE))) {
    throw incompleteActivity();
  }

  const gifts: z.infer<typeof gift>[] = [];
  const ids = new Set<string>();

  for (const [index, page] of result.data.entries()) {
    if (
      page.page_number !== index + 1 ||
      page.gift_count !== first.gift_count ||
      page.donor_name !== first.donor_name ||
      page.donor_email !== first.donor_email ||
      page.gifts.length !== Math.min(PAGE_SIZE, first.gift_count - gifts.length)
    ) {
      throw incompleteActivity();
    }

    for (const item of page.gifts) {
      if (ids.has(item.id) || !item.date.startsWith(`${year}-`)) {
        throw incompleteActivity();
      }

      ids.add(item.id);
      gifts.push(item);
    }
  }

  return { name: first.donor_name, email: first.donor_email, gifts };
}
