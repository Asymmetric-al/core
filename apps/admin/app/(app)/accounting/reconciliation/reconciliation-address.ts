import { z } from "zod";

export const VIEWS = ["match", "matches", "finish"] as const;

export type View = (typeof VIEWS)[number];

export interface ReconciliationAddress {
  reconciliation: string | null;
  view: View | null;
}

const addressSchema = z.object({
  reconciliation: z.guid().nullable().catch(null),
  view: z.enum(VIEWS).nullable().catch(null),
});

export const readAddress = (params: URLSearchParams): ReconciliationAddress =>
  addressSchema.parse({
    reconciliation: params.get("reconciliation"),
    view: params.get("view"),
  });

export function reconciliationHref({
  reconciliation = null,
  view = null,
}: Partial<ReconciliationAddress> = {}) {
  if (reconciliation === null) {
    return "/accounting/reconciliation";
  }

  const query = new URLSearchParams({ reconciliation });

  if (view !== null) {
    query.set("view", view);
  }

  return `/accounting/reconciliation?${query}`;
}
