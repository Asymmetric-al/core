import { expenseClaimSavedSchema } from "@asym/api/field-accounts/expenses/claim-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { OWN_EXPENSES_ROUTE } from "@/components/own-expenses-data";

import type { ExpenseClaimSaved } from "@asym/api/field-accounts/expenses/claim-answer";

export type ExpenseContent = {
  supportAssignmentId: string;
  incurredOn: string;
  merchant: string;
  businessPurpose: string;
  currency: string;
  amountMinor: number;
  paidByClaimant: true;
};

export type ExpenseChange =
  | (ExpenseContent & {
      action: "save";
      claimId: null;
      expectedVersion: 0;
      commandId: string;
    })
  | (ExpenseContent & {
      action: "save";
      claimId: string;
      expectedVersion: number;
    })
  | { action: "send" | "put_away"; claimId: string; expectedVersion: number };

export class ExpenseChangeError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "ExpenseChangeError";
    this.code = code;
  }
}

const refusalSchema = z.object({
  code: z.string().catch("refused"),
  error: z.string().trim().min(1),
});

const UNCONFIRMED: Record<ExpenseChange["action"], string> = {
  save: "We couldn’t confirm that this was saved. Check your connection and try again: it won’t be saved twice.",
  send: "We couldn’t confirm that this was sent. Check your connection and try again: it won’t be sent twice.",
  put_away:
    "We couldn’t confirm that this was put away. Check your connection and try again.",
};

const commandIds = new Map<string, string>();

const commandIdOf = (change: ExpenseChange, intent: string) =>
  "commandId" in change
    ? change.commandId
    : (commandIds.get(intent) ?? crypto.randomUUID());

export async function changeExpense(
  change: ExpenseChange,
): Promise<ExpenseClaimSaved> {
  const intent = JSON.stringify(change);
  const commandId = commandIdOf(change, intent);
  commandIds.set(intent, commandId);

  const unconfirmed = () =>
    new ExpenseChangeError(UNCONFIRMED[change.action], "unconfirmed");

  let response: Response;

  try {
    response = await ownApiFetch(OWN_EXPENSES_ROUTE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...change, commandId }),
    });
  } catch {
    throw unconfirmed();
  }

  const answer: unknown = await response.json().catch(() => null);

  if (response.status >= 500 || response.status === 408) {
    throw unconfirmed();
  }

  if (!response.ok) {
    commandIds.delete(intent);
    const refusal = refusalSchema.safeParse(answer);

    throw refusal.success
      ? new ExpenseChangeError(refusal.data.error, refusal.data.code)
      : new ExpenseChangeError("Nothing was saved. Try again.", "refused");
  }

  const saved = expenseClaimSavedSchema.safeParse(answer);

  if (!saved.success) {
    throw unconfirmed();
  }

  commandIds.delete(intent);

  return saved.data;
}
