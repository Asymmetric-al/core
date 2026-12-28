import { z } from "zod";

export interface PayoutAddress {
  entity: string | null;
  payout: string | null;
}

const addressSchema = z.object({
  entity: z.guid().nullable().catch(null),
  payout: z.string().min(1).nullable().catch(null),
});

export const readAddress = (params: URLSearchParams): PayoutAddress =>
  addressSchema.parse({
    entity: params.get("entity"),
    payout: params.get("payout"),
  });

export function payoutsHref({
  entity = null,
  payout = null,
}: Partial<PayoutAddress>) {
  const query = new URLSearchParams();

  if (entity !== null) {
    query.set("entity", entity);
  }

  if (payout !== null) {
    query.set("payout", payout);
  }

  return query.size === 0
    ? "/accounting/settlements"
    : `/accounting/settlements?${query}`;
}
