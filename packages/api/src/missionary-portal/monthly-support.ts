import { z } from "zod";

import { knownCurrency } from "./currency";
import { ApiHttpError } from "../shared/api-http-error";
import { toApiHttpError } from "../shared/http-errors";

import type { RequestSessionClient } from "../shared/request-session-client";

const FAILURE = "Unable to load monthly support";

const amounts = z.array(z.object({ currency: z.string(), cents: z.number() }));

const besideSchema = z.object({
  giver_count: z.int().nonnegative(),
  monthly: amounts.nullable(),
});

const monthlySupportSchema = z.object({
  current: z.object({ giver_count: z.int().nonnegative(), monthly: amounts }),
  paused: besideSchema,
  uncollected: besideSchema,
  named_donor_ids: z.array(z.string()),
});

export type MonthlySupport = z.infer<typeof monthlySupportSchema>;

export async function readMonthlySupport(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  donorIds?: string[],
): Promise<MonthlySupport> {
  const { data, error } = await sessionClient.rpc(
    "missionary_supporter_monthly",
    donorIds ? { p_donor_ids: donorIds } : {},
  );

  if (error) {
    throw toApiHttpError(error, FAILURE);
  }

  const support = monthlySupportSchema.safeParse(data);

  if (!support.success) {
    throw new ApiHttpError(500, FAILURE);
  }

  return support.data;
}

export function committedAmount({ current }: MonthlySupport) {
  const [only, another] = current.monthly;
  const currency = knownCurrency(only?.currency);

  return only && !another && currency && Number.isSafeInteger(only.cents)
    ? { recurringMonthlyCents: only.cents, recurringCurrency: currency }
    : { recurringMonthlyCents: null, recurringCurrency: null };
}

export function supportBeside({
  giver_count,
  monthly,
}: z.infer<typeof besideSchema>) {
  return { partnerCount: giver_count, monthly };
}
