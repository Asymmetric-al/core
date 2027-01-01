import { z } from "zod";

export const PARTNER_GIFT_LIMIT = 250;

export const PartnerGift = z.object({
  gift_id: z.guid(),
  gift_date: z.iso.date(),
  currency: z.string().nullable(),
  amount_cents: z.int().positive(),
  is_recurring: z.boolean(),
});

export type PartnerGiftRow = z.infer<typeof PartnerGift>;

export { partnerListPageAt, partnersPageAt } from "./partner-page";

export type {
  PartnerActivity,
  PartnerAddress,
  PartnerListPage,
  PartnerRecurringGift,
  PartnerRow,
} from "./partner-page";
