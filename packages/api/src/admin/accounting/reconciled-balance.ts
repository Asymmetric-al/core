import { z } from "zod";

import { balanceIsReconciled } from "./entries-answer";

export const BALANCE_IS_RECONCILED = "balance_is_reconciled";

const refusalSchema = z.object({
  code: z.literal("23R01"),
  details: z.string(),
});

const accountSchema = z.object({
  bank_account: z.string(),
  end_date: z.iso.date(),
});

function accountOf(details: string) {
  try {
    return accountSchema.safeParse(JSON.parse(details)).data ?? null;
  } catch {
    return null;
  }
}

export function reconciledWords(cause: unknown) {
  const refusal = refusalSchema.safeParse(cause);
  const account = refusal.success ? accountOf(refusal.data.details) : null;

  return (
    account &&
    balanceIsReconciled({
      bankAccount: account.bank_account,
      endDate: account.end_date,
    })
  );
}
