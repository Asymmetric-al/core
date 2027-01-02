const TRANSACTIONAL_FILES = [
  "20270357366785_al1144_live_balance.sql",
  "20270357366786_al1144_support_source_scope.sql",
  "20270357366787_al1141_command_id_scope.sql",
  "20270357366788_al1142_same_time_same_request.sql",
  "20270357366789_al1153_support_publication.sql",
  "20270357366790_al1139_reader_proof.sql",
  "20270357366791_al1139_support_updates.sql",
  "20270357366792_al1161_publication_off.sql",
  "20270357366801_al2671_donor_account_move.sql",
  "20270357366802_al2671_validate_donor_moves.sql",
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
  "20270357366850_al1184_expense_claims.sql",
  "20270357366851_al1192_expense_decisions.sql",
  "20270357366852_al1185_expense_corrections.sql",
  "20270357366853_al1141_own_expense_command_scope.sql",
  "20270357366854_al1212_claim_payment.sql",
  "20270357366855_al1141_expense_staff_command_scope.sql",
  "20270357366856_al1141_people_receipts_in_the_command_log.sql",
  "20270357366857_al1195_expense_card_findings.sql",
  "20270357366858_al1806_mail_ends.sql",
  "20270357366890_al3702_payouts.sql",
  "20270357366891_al3702_payouts_month_end.sql",
  "20270357366892_al3702_payouts_by_balance.sql",
  "20270357366893_al3702_payout_own_costs.sql",
  "20270357366908_al3702_hard_close.sql",
  "20270357366909_al3702_year_end_close.sql",
  "20270357366921_al3702_instant_payouts.sql",
  "20270357366922_al3702_late_payouts.sql",
] as const;

export const UNCLAIMED_MAIL_INDEX =
  "20270357366859_al1806_unclaimed_mail_index.sql";

const SUPPORT_CYCLE_FILES = [
  "20270357366928_al1148_support_cycle_close.sql",
  "20270357366929_al1144_gifts_at_the_start.sql",
  "20270357366931_al1150_field_account_integrity.sql",
] as const;

const BOOKS_FILES = [
  "20270357366933_al3702_disputes_at_the_opening.sql",
  "20270357366934_al3702_bank_accounts_at_close.sql",
  "20270357366936_al3702_settle_payouts.sql",
  "20270357366937_al3702_money_at_the_processor.sql",
  "20270357366938_al3702_payout_own_costs.sql",
  "20270357366939_al3702_gift_terms_and_kinds.sql",
] as const;

const OPENING_FILES = [
  "20270357366973_al1217_field_records.sql",
  "20270357366974_al1218_opening_manifest.sql",
  "20270357366975_al1218_opening_withdrawal.sql",
  "20270357366976_al1218_opening_setup.sql",
  "20270357366977_al1218_opening_worker_funds.sql",
  "20270357366978_al1219_opening_shadow.sql",
  "20270357366979_al1217_opening_records.sql",
  "20270357366980_al1150_integrity_records.sql",
  "20270357366981_al1220_field_account_readiness.sql",
  "20270357366982_al1221_start_field_accounts.sql",
  "20270357366983_al1222_opening_corrections.sql",
  "20270357366984_al1212_person_once.sql",
] as const;

const ALL_FILES = [
  ...TRANSACTIONAL_FILES,
  ...SUPPORT_CYCLE_FILES,
  ...BOOKS_FILES,
  ...OPENING_FILES,
] as const;

export type FieldFile = (typeof ALL_FILES)[number];

export const filesFrom = (first: FieldFile): readonly string[] =>
  ALL_FILES.slice(ALL_FILES.indexOf(first));

export const PROTECTED_NAME_JOINERS = [
  "20270357366915_al2671_protected_name_joiners.sql",
  "20270357366916_al2671_legal_name_joiners.sql",
] as const;

export const DONOR_MOVE_DEPENDENTS = [
  ...TRANSACTIONAL_FILES.filter((file) =>
    file.includes("_al1806_support_address_"),
  ),
  ...filesFrom("20270357366850_al1184_expense_claims.sql"),
  ...PROTECTED_NAME_JOINERS,
];

export const undoing = (files: readonly string[]) =>
  files.toReversed().map((name) => `rollback_${name}`);

export const newestFirst = (...lists: readonly (readonly string[])[]) =>
  [...new Set(lists.flat())].toSorted().toReversed();

const VALIDATED_BY: ReadonlyMap<string, string> = new Map([
  [
    "20270357366929_al1144_gifts_at_the_start.sql",
    "20270357366930_al1144_validate_gift_work_reason.sql",
  ],
]);

export const redoing = (files: readonly string[]) =>
  files.flatMap((name) => {
    const validation = VALIDATED_BY.get(name);

    return validation ? [name, validation] : [name];
  });
