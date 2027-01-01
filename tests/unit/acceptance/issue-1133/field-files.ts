const FILES = [
  "20270357366785_al1144_live_balance.sql",
  "20270357366786_al1144_support_source_scope.sql",
  "20270357366787_al1141_command_id_scope.sql",
  "20270357366788_al1142_same_time_same_request.sql",
  "20270357366789_al1153_support_publication.sql",
  "20270357366790_al1139_reader_proof.sql",
  "20270357366791_al1139_support_updates.sql",
  "20270357366792_al1161_publication_off.sql",
  "20270357366807_al3702_late_refund_excess.sql",
  "20270357366825_al1806_reply_mailboxes.sql",
  "20270357366827_al1806_reply_route_checks.sql",
  "20270357366828_al1806_support_address_setup.sql",
  "20270357366829_al1806_support_address_registration.sql",
  "20270357366830_al1806_support_address_custody.sql",
  "20270357366831_al1806_support_address_activation.sql",
  "20270357366840_al3702_restore_check.sql",
  "20270357366841_al3702_fund_transfers.sql",
  "20270357366842_al1051_change_of_books.sql",
  "20270357366843_al3702_processor_fees.sql",
  "20270357366844_al3702_disputes.sql",
  "20270357366860_al3702_payouts.sql",
  "20270357366861_al3702_payouts_month_end.sql",
  "20270357366862_al3702_payouts_by_balance.sql",
  "20270357366863_al3702_payout_own_costs.sql",
  "20270357366864_al3702_hard_close.sql",
  "20270357366865_al3702_year_end_close.sql",
] as const;

export type FieldFile = (typeof FILES)[number];

export const filesFrom = (first: FieldFile): readonly string[] =>
  FILES.slice(FILES.indexOf(first));

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);

export const newestFirst = (...lists: readonly (readonly string[])[]) =>
  [...new Set(lists.flat())].toSorted().toReversed();
