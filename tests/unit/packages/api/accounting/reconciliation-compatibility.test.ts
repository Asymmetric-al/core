import { describe, expect, it } from "vitest";

import {
  openingItemInputSchema,
  reconciliationSchema,
  reconciliationsAnswerSchema,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { reconciliationsRow } from "../../../../../packages/api/src/admin/accounting/reconciliation-rows";

const previous = {
  outcome: "found",
  legal_entity_id: "entity",
  today: "2026-04-03",
  opening_date: "2026-01-01",
  has_opening: true,
  may_work: true,
  two_people: false,
  two_people_over: null,
  ledger_accounts: [
    {
      account_id: "ledger",
      number: "1000",
      name: "Bank",
      is_retired: true,
      opening_book_balance: 100,
    },
  ],
  bank_accounts: [
    {
      bank_account_id: "bank",
      label: "Bank",
      last4: null,
      currency: "usd",
      link_revision: 1,
      account_id: "ledger",
      reconciliations: [
        {
          reconciliation_id: "rec",
          number: 1,
          end_date: "2026-03-31",
          closing_balance: 100,
          state: "working",
          evidence_changed: true,
          earlier_changed_to: null,
          changed_at: "2026-04-02",
          changed_by_name: null,
        },
      ],
    },
  ],
};

const item = {
  openItemId: null,
  date: "2025-12-25",
  reference: "Earlier deposit",
  amountCents: 100,
};

describe("bank statements from before the rules for closing a month", () => {
  it("reads the previous overview without assuming acceptance or account activity", () => {
    const found = reconciliationsRow.parse(previous);
    expect(found.ledgerAccounts[0]).not.toHaveProperty("hasLines");
    expect(found.bankAccounts[0]?.reconciliations[0]).not.toHaveProperty(
      "evidenceAccepted",
    );
    expect(
      reconciliationsAnswerSchema.parse({ state: "found", found }),
    ).toEqual({ state: "found", found });
  });

  it("leaves the missing side undecided and keeps the old command intact", () => {
    const lines = reconciliationSchema.shape.openingList.parse([
      { ...item, openItemId: "item" },
    ]);

    expect(lines[0]?.missingFrom).toBeNull();
    expect(openingItemInputSchema.parse(item)).toEqual(item);
    expect(
      openingItemInputSchema.safeParse({ ...item, extra: "bank" }).success,
    ).toBe(false);
  });

  it.each(["bank", "books", null])(
    "keeps the explicit side %s",
    (missingFrom) => {
      expect(openingItemInputSchema.parse({ ...item, missingFrom })).toEqual({
        ...item,
        missingFrom,
      });
    },
  );
});
