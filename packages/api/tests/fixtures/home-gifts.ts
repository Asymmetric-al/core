import { z } from "zod";

const postedLineSchema = z.object({
  posted_gift_id: z.string(),
  donor_id: z.string().nullish(),
  is_anonymous: z.boolean().nullish(),
  effective_amount_cents: z.number(),
  currency: z.string(),
  gift_date: z.string(),
  is_recurring: z.boolean().nullish(),
});

const partnerSchema = z.looseObject({
  id: z.string(),
  named_to_worker: z.boolean().nullish(),
  donor_is_restricted_party: z.boolean().nullish(),
});

export function recentGiftRows(lines: readonly unknown[]) {
  const gifts = new Map<
    string,
    {
      posted_gift_id: string;
      donor_id: string | null;
      gift_date: string;
      currency: string;
      amount_cents: number;
      is_recurring: boolean;
    }
  >();

  for (const line of z.array(postedLineSchema).parse(lines)) {
    const gift = gifts.get(line.posted_gift_id) ?? {
      posted_gift_id: line.posted_gift_id,
      donor_id: line.donor_id ?? null,
      gift_date: line.gift_date,
      currency: line.currency,
      amount_cents: 0,
      is_recurring: line.is_recurring === true,
    };

    gift.amount_cents += Math.max(0, line.effective_amount_cents);

    if (line.is_anonymous !== false) {
      gift.donor_id = null;
    }

    gifts.set(line.posted_gift_id, gift);
  }

  return [...gifts.values()].filter((gift) => gift.amount_cents > 0);
}

export function namedPartnerRows(
  donors: readonly unknown[],
  ids: readonly string[],
) {
  return z
    .array(partnerSchema)
    .parse(donors)
    .filter(
      (donor) =>
        ids.includes(donor.id) &&
        donor.named_to_worker === true &&
        donor.donor_is_restricted_party === false,
    );
}
