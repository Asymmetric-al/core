import { z } from "zod";

export const BALANCE_IS_RECONCILED = "balance_is_reconciled";

const refusalSchema = z.object({
  code: z.literal("23R01"),
  details: z.string(),
});

const accountSchema = z.object({
  bank_account: z.string(),
  end_date: z.iso.date(),
});

const DAY = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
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

  if (account === null) {
    return null;
  }

  const day = DAY.format(new Date(`${account.end_date}T00:00:00Z`));

  return `“${account.bank_account}” is reconciled to ${day}, so nothing dated on or before that day can change its balance. Reopen that reconciliation first, or use a later date.`;
}
