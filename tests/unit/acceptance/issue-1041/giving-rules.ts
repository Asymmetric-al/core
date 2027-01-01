import type { Rule } from "./giving-declares-harness";

const NAMES = {
  posted_gifts: {
    columns: ["tenant_id", "legal_entity_id", "currency"],
    constraints: [
      "posted_gifts_legal_entity_currency_fk",
      "posted_gifts_donation_fk",
      "posted_gifts_binding_fk",
      "posted_gifts_amount_check",
      "posted_gifts_fee_cover_check",
      "posted_gifts_online_intake_check",
      "posted_gifts_source_occurrence_unique",
    ],
    indexes: [
      "posted_gifts_tenant_donation_unique",
      "posted_gifts_tenant_staged_gift_unique",
    ],
    triggers: [
      "posted_gifts_lines_balance",
      "posted_gifts_insert_guard",
      "posted_gifts_check_disputes",
      "posted_gifts_no_mutate",
      "posted_gifts_no_truncate",
    ],
  },
  posted_gift_lines: {
    columns: ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"],
    constraints: [
      "posted_gift_lines_gift_fk",
      "posted_gift_lines_fund_fk",
      "posted_gift_lines_missionary_fk",
      "posted_gift_lines_target_check",
      "posted_gift_lines_fee_cover_target_check",
      "posted_gift_lines_amount_check",
      "posted_gift_lines_gift_line_number_key",
    ],
    indexes: ["posted_gift_lines_one_fee_cover_idx"],
    triggers: [
      "posted_gift_lines_balance",
      "posted_gift_lines_no_mutate",
      "posted_gift_lines_no_truncate",
    ],
  },
  posted_gift_entries: {
    columns: ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"],
    constraints: [
      "posted_gift_entries_gift_fk",
      "posted_gift_entries_line_fk",
      "posted_gift_entries_kind_check",
      "posted_gift_entries_number_required",
      "posted_gift_entries_source_unique",
    ],
    indexes: ["posted_gift_entries_gift_number_key"],
    triggers: [
      "posted_gift_entries_number",
      "posted_gift_entries_no_mutate",
      "posted_gift_entries_no_truncate",
    ],
  },
  posted_gift_successors: {
    triggers: [
      "posted_gift_successors_no_mutate",
      "posted_gift_successors_no_truncate",
    ],
  },
  contribution_dating_facts: {
    columns: ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"],
    constraints: [
      "contribution_dating_facts_gift_fk",
      "contribution_dating_facts_supersedes_fk",
      "contribution_dating_facts_correction_check",
      "contribution_dating_facts_evidence_check",
      "contribution_dating_facts_revision_key",
      "contribution_dating_facts_successor_key",
    ],
    triggers: [
      "contribution_dating_facts_insert_guard",
      "contribution_dating_facts_no_mutate",
      "contribution_dating_facts_no_truncate",
    ],
  },
};

const KINDS = {
  columns: "column",
  constraints: "constraint",
  indexes: "index",
  triggers: "trigger",
} as const;

export const FUNCTIONS = [
  "block_disputed_posting",
  "contribution_dating_facts_insert_guard",
  "number_posted_gift_entry",
  "posted_gift_lines_balance_check",
  "posted_gifts_insert_guard",
  "refuse_posted_fact_mutation",
];

export const ENTRY_KINDS = [
  "correction_delta",
  "refund_reversal",
  "refund_reinstatement",
  "dispute_reversal",
  "dispute_reinstatement",
  "void",
  "write_off",
];

export const RULES: Rule[] = [
  ...Object.entries(NAMES).flatMap(([table, given]) =>
    Object.entries(given).flatMap(([group, names]) =>
      Object.entries(KINDS).flatMap(([name, kind]) =>
        name === group
          ? names.map((rule) => ({ table, name: rule, kind }))
          : [],
      ),
    ),
  ),
  ...FUNCTIONS.map((name): Rule => ({
    table: "private",
    name,
    kind: "function",
  })),
];

const ORGANIZATION =
  "the key to the gift, which the check asks for, names the organization too";

const IDENTIFIER =
  "a foreign key that the check asks for can't stand without the key it points to, and an identifier is random";

const WAITS =
  "accounting knows only the values it lists; a gift with any other value waits";

const NOT_READ = "accounting doesn't read it";

const BOOKKEEPING =
  "it keeps another table up to date after the gift is posted and refuses nothing";

const TERMS_WAIT =
  "without it the line's purpose or terms stay undecided, and the gift waits";

const CORRECTED =
  "accounting asks only whether a correction exists, and one command writes it";

export const LEFT_OUT = {
  posted_gifts: {
    posted_gifts_auto_policy_version_positive_check: NOT_READ,
    posted_gifts_auto_version_check: NOT_READ,
    posted_gifts_currency_check: WAITS,
    posted_gifts_eligibility_reason_check: NOT_READ,
    posted_gifts_entry_surface_check: NOT_READ,
    posted_gifts_posted_by_mode_check: NOT_READ,
    posted_gifts_posting_kind_check: WAITS,
    posted_gifts_receipt_eligibility_check: NOT_READ,
    posted_gifts_recorded_outside_asym_check:
      "only an online gift is released, and posted_gifts_online_intake_check refuses one recorded outside Asym",
    posted_gifts_source_occurrence_key_check:
      "an empty key would still be unique for the organization",
    posted_gifts_donor_same_tenant_fk: NOT_READ,
    posted_gifts_site_fk: NOT_READ,
    posted_gifts_source_code_fk: NOT_READ,
    posted_gifts_staged_gift_fk:
      "posted_gifts_insert_guard refuses a gift whose intake isn't there",
    posted_gifts_tenant_id_fkey:
      "posted_gifts_legal_entity_currency_fk names the organization too",
    posted_gifts_pkey: IDENTIFIER,
    posted_gifts_tenant_id_entity_currency_key: IDENTIFIER,
    posted_gifts_tenant_id_id_key: IDENTIFIER,
    import_person_touch_donor_id: BOOKKEEPING,
    posted_gifts_donor_giving: BOOKKEEPING,
    posted_gifts_field_account: BOOKKEEPING,
    posted_gifts_record_dating_fact:
      "without it a gift has no date basis, and waits",
  },
  posted_gift_lines: {
    posted_gift_lines_currency_check:
      "posted_gift_lines_gift_fk gives a line the currency of its gift",
    posted_gift_lines_line_number_check:
      "the number only orders the lines, and is unique for the gift",
    posted_gift_lines_purpose_snapshot_check: TERMS_WAIT,
    posted_gift_lines_tenant_id_fkey: ORGANIZATION,
    posted_gift_lines_pkey: IDENTIFIER,
    posted_gift_lines_entry_target_key: IDENTIFIER,
    posted_gift_lines_tenant_id_id_key: IDENTIFIER,
    import_person_touch_missionary_id: BOOKKEEPING,
    posted_gift_lines_donor_giving: BOOKKEEPING,
    posted_gift_lines_field_account: BOOKKEEPING,
    posted_gift_lines_name: TERMS_WAIT,
    posted_gift_lines_shown_terms: TERMS_WAIT,
    posted_gift_lines_signup_terms: TERMS_WAIT,
  },
  posted_gift_entries: {
    posted_gift_entries_amount_delta_check: "an entry of zero changes nothing",
    posted_gift_entries_currency_check:
      "posted_gift_entries_gift_fk gives an entry the currency of its gift",
    posted_gift_entries_line_required:
      "accounting adds up the entries of a gift, whatever line they name",
    posted_gift_entries_source_key_check:
      "an empty key would still be unique for the gift and kind",
    posted_gift_entries_void_write_off_negative:
      "accounting holds back a gift with a void or a write-off, whatever its amount",
    posted_gift_entries_tenant_id_fkey: ORGANIZATION,
    posted_gift_entries_pkey: IDENTIFIER,
    posted_gift_entries_change_days: BOOKKEEPING,
    posted_gift_entries_donor_giving: BOOKKEEPING,
    posted_gift_entries_field_account: BOOKKEEPING,
    return_refused_messages_correction:
      "without it a refused refund or dispute message waits for a person, and the entry stays as it is",
  },
  posted_gift_successors: {
    posted_gift_successors_action_check: CORRECTED,
    posted_gift_successors_check: CORRECTED,
    posted_gift_successors_check1: CORRECTED,
    posted_gift_successors_check2: CORRECTED,
    posted_gift_successors_check3: CORRECTED,
    posted_gift_successors_command_digest_check: CORRECTED,
    posted_gift_successors_purpose_snapshot_check: CORRECTED,
    posted_gift_successors_reason_check: CORRECTED,
    posted_gift_successors_revision_check: CORRECTED,
    posted_gift_successors_tenant_id_fkey: CORRECTED,
    posted_gift_successors_tenant_id_fund_id_fkey: CORRECTED,
    posted_gift_successors_tenant_id_posted_gift_id_fkey: CORRECTED,
    posted_gift_successors_tenant_id_posted_gift_id_previous_i_fkey: CORRECTED,
    posted_gift_successors_tenant_id_posted_gift_line_id_fkey: CORRECTED,
    posted_gift_successors_tenant_id_previous_fund_id_fkey: CORRECTED,
    posted_gift_successors_pkey: IDENTIFIER,
    posted_gift_successors_tenant_id_posted_gift_id_command_id_key: CORRECTED,
    posted_gift_successors_tenant_id_posted_gift_id_id_key: IDENTIFIER,
    posted_gift_successors_tenant_id_posted_gift_id_revision_key: CORRECTED,
    posted_gift_successors_donor_giving: BOOKKEEPING,
    posted_gift_successors_field_account: BOOKKEEPING,
    posted_gift_successors_purpose: TERMS_WAIT,
  },
  contribution_dating_facts: {
    contribution_dating_facts_correction_reason_check: NOT_READ,
    contribution_dating_facts_delivery_basis_check: WAITS,
    contribution_dating_facts_gift_method_check:
      "a method accounting must hold back is written by one function, and a new one needs a new contract version",
    contribution_dating_facts_idempotency_key_check: NOT_READ,
    contribution_dating_facts_method_basis_check: NOT_READ,
    contribution_dating_facts_policy_check: NOT_READ,
    contribution_dating_facts_revision_check:
      "the check itself finds a gap in the revisions",
    contribution_dating_facts_source_digest_check:
      "contribution_dating_facts_insert_guard writes the digest itself",
    contribution_dating_facts_tax_year_check: NOT_READ,
    contribution_dating_facts_tenant_id_fkey: ORGANIZATION,
    contribution_dating_facts_pkey: IDENTIFIER,
    contribution_dating_facts_gift_id_key: IDENTIFIER,
    contribution_dating_facts_idempotency_key:
      "contribution_dating_facts_revision_key allows one fact for each revision",
    contribution_dating_facts_tenant_id_id_key: IDENTIFIER,
  },
} satisfies Record<string, Record<string, string>>;
