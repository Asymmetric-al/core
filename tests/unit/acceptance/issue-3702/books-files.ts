export const RECONCILIATION_MIGRATION =
  "20270357366803_al3702_bank_reconciliation.sql";

export const CLEARER_DOORWAY_MIGRATION =
  "20270357366920_al3702_clearer_doorway.sql";

const FILES = [
  "20270357366772_al3702_dispute_above_balance.sql",
  RECONCILIATION_MIGRATION,
  "20270357366804_al1091_refunds.sql",
  "20270357366805_al3702_restrictions.sql",
  "20270357366806_al3702_opening_ends_by_date.sql",
  "20270357366807_al3702_late_refund_excess.sql",
  "20270357366840_al3702_restore_check.sql",
  "20270357366841_al3702_fund_transfers.sql",
  "20270357366842_al1051_change_of_books.sql",
  "20270357366843_al3702_processor_fees.sql",
  "20270357366844_al3702_disputes.sql",
  "20270357366890_al3702_payouts.sql",
  "20270357366891_al3702_payouts_month_end.sql",
  "20270357366892_al3702_payouts_by_balance.sql",
  "20270357366893_al3702_payout_own_costs.sql",
  "20270357366908_al3702_hard_close.sql",
  "20270357366909_al3702_year_end_close.sql",
  CLEARER_DOORWAY_MIGRATION,
  "20270357366921_al3702_instant_payouts.sql",
  "20270357366922_al3702_late_payouts.sql",
  "20270358100000_al3702_disputes_at_the_opening.sql",
  "20270358100100_al3702_bank_accounts_at_close.sql",
  "20270358100300_al3702_settle_payouts.sql",
  "20270358100400_al3702_money_at_the_processor.sql",
  "20270358100500_al3702_payout_own_costs.sql",
  "20270358100600_al3702_gift_terms_and_kinds.sql",
  "20270358100800_al3702_auditor_export.sql",
  "20270358100900_al3702_imported_journals.sql",
  "20270358101000_al3702_fee_fund.sql",
  "20270358101100_al3702_named_entries.sql",
  "20270358101200_al3702_fund_loans.sql",
  "20270358101300_al3702_loan_authorization.sql",
  "20270358101400_al3702_field_activity_lookup.sql",
  "20270358101500_al3702_settle_processor_money.sql",
] as const;

export type BooksFile = (typeof FILES)[number];

export const filesFrom = (first: BooksFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);
