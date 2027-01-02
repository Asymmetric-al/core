import { fixtureIds, GIFT_CENTS, GIVER } from "./private-reads-fixture";

import type { CallerName, FixtureId } from "./private-reads-fixture";

const STAFF = [
  "finance",
  "fundraiser",
  "care",
  "administrator",
  "operatorWithSecondFactor",
] as const;

const MONEY_STAFF = [
  "finance",
  "administrator",
  "operatorWithSecondFactor",
] as const;

type Readers = readonly CallerName[];

const id = (key: FixtureId) => `'${fixtureIds[key]}'`;

const list = (key: FixtureId) => `array[${id(key)}]::uuid[]`;

const organization = id("organization");

export const FIELD_ACCOUNT_WORKER_FUNCTIONS = [
  "due_field_account_gifts(integer)",
  "settle_due_field_account_gift(uuid)",
  "due_field_account_integrity_checks(integer)",
  "check_field_account_integrity(uuid,text)",
  "repair_due_field_account_integrity_case(uuid,text,uuid)",
] as const;

export const PUBLIC_REFERENCE_TABLES = ["currency_metadata"];

export const TABLE_READERS = {
  assets: STAFF,
  audit_logs: STAFF,
  campaigns: STAFF,
  contribution_adjustments: STAFF,
  contribution_approval_policies: STAFF,
  contribution_correction_requests: STAFF,
  contribution_corrections: STAFF,
  contribution_operation_audit_events: STAFF,
  donation_crm_links: STAFF,
  donations: STAFF,
  donor_activities: STAFF,
  donor_avatar_uploads: STAFF,
  donor_pledges: STAFF,
  donors: STAFF,
  email_send_logs: STAFF,
  eve_replay_artifacts: ["operatorWithSecondFactor"],
  funds: STAFF,
  gift_disputes: MONEY_STAFF,
  gift_receipt_facts: STAFF,
  legal_entities: STAFF,
  media_assets: STAFF,
  media_uses: STAFF,
  ministry_media_uploads: STAFF,
  ministry_profile_revisions: [...STAFF, "worker"],
  missionaries: [...STAFF, "worker"],
  notification_queue: STAFF,
  payment_account_bindings: STAFF,
  payment_onboarding_intents: STAFF,
  payment_provider_accounts: STAFF,
  pdf_template_artifacts: STAFF,
  posted_gift_entries: STAFF,
  posted_gift_lines: STAFF,
  posted_gift_successors: MONEY_STAFF,
  posted_gifts: STAFF,
  posts: ["worker"],
  profiles: ["donor"],
  staged_gift_allocations: STAFF,
  staged_gifts: STAFF,
  support_message_attachments: STAFF,
} satisfies Record<string, Readers>;

export const TABLE_ROWS = {
  donors: `id = ${id("donorRecord")}`,
  media_assets: `id = ${id("image")}`,
  media_uses: `asset_id = ${id("avatar")}`,
  missionaries: `id = ${id("workerRecord")}`,
  posts: `id = ${id("update")}`,
  profiles: `user_id = ${id("donor")}`,
} satisfies Partial<Record<keyof typeof TABLE_READERS, string>>;

const ASSISTANT = "the assistant's own records, for its verified operator";

const DESIGN = "the design of a mail or a PDF, and the runs that print it";

const DESK = "how the support desk is set up, and its conversations";

const LAYOUT = "how a staff member arranged a list";

export const NOT_A_GIFT_OR_A_PRIVATE_IMAGE = {
  crm_command_logs: {
    holds: "which CRM command ran, without what it carried",
    columns: [],
  },
  crm_record_links: {
    holds: "which record of a retired CRM a record came from",
    columns: ["metadata"],
  },
  crm_table_named_views: { holds: LAYOUT, columns: ["settings"] },
  crm_table_tenant_defaults: { holds: LAYOUT, columns: ["settings"] },
  crm_table_user_preferences: { holds: LAYOUT, columns: ["settings"] },
  donor_merge_candidates: {
    holds: "two donor records that may be one person",
    columns: [],
  },
  email_inbound_messages: {
    holds: "how many files an incoming mail had, never a file",
    columns: [
      "attachment_count",
      "attachment_retrieval_attempts",
      "attachment_retrieval_status",
      "attachments_retrieved_at",
    ],
  },
  email_template_versions: {
    holds: DESIGN,
    columns: ["design_json", "editor_metadata"],
  },
  email_templates: {
    holds: DESIGN,
    columns: ["design_json", "editor_metadata"],
  },
  eve_audit_events: { holds: ASSISTANT, columns: ["debug_metadata"] },
  eve_engineering_findings: {
    holds: ASSISTANT,
    columns: ["downstream_outcome", "safe_evidence"],
  },
  eve_engineering_monitor_configs: {
    holds: ASSISTANT,
    columns: ["destination_policy", "severity_rules", "threshold"],
  },
  eve_launch_manifests: {
    holds: ASSISTANT,
    columns: ["document", "evaluation"],
  },
  eve_launch_records: { holds: ASSISTANT, columns: ["canary_results"] },
  eve_model_policies: { holds: ASSISTANT, columns: ["eval_summary", "policy"] },
  eve_notification_records: { holds: ASSISTANT, columns: ["safe_envelope"] },
  eve_retention_lifecycle_events: { holds: ASSISTANT, columns: ["detail"] },
  eve_run_summaries: { holds: ASSISTANT, columns: ["summary"] },
  eve_shared_context_claims: {
    holds: ASSISTANT,
    columns: ["evidence", "provenance", "value"],
  },
  eve_shared_context_resolutions: { holds: ASSISTANT, columns: ["evidence"] },
  locations: {
    holds: "the picture an organization shows for a place",
    columns: ["image_public_id"],
  },
  mission_control_attention_items: {
    holds: "which record a staff member should look at",
    columns: ["details"],
  },
  mission_control_automation_activity_logs: {
    holds: "what an automation rule did",
    columns: [
      "attempted_actions",
      "completed_actions",
      "failures",
      "matched_records",
      "notifications",
      "skipped_actions",
      "trigger",
    ],
  },
  mission_control_automation_rules: {
    holds: "what an automation rule should do",
    columns: [
      "actions",
      "activity_log_policy",
      "conditions",
      "failure_policy",
      "reviewer_policy",
      "trigger",
    ],
  },
  pdf_template_audit_events: { holds: DESIGN, columns: ["event"] },
  pdf_template_batch_jobs: { holds: DESIGN, columns: ["error", "input_data"] },
  pdf_template_batches: { holds: DESIGN, columns: ["request", "totals"] },
  pdf_template_renders: {
    holds: DESIGN,
    columns: ["diagnostics", "metadata", "request"],
  },
  pdf_template_versions: {
    holds: DESIGN,
    columns: ["native_template", "preflight_summary", "sample_data"],
  },
  pdf_templates: {
    holds: DESIGN,
    columns: ["design", "margins", "migration_report"],
  },
  site_releases: {
    holds: "what an organization has published, without its content",
    columns: [],
  },
  support_agents: {
    holds: "the photo a support colleague shows to people who write in",
    columns: ["avatar_url"],
  },
  support_audit_log: { holds: DESK, columns: ["metadata"] },
  support_automation_rules: { holds: DESK, columns: ["actions", "conditions"] },
  support_bulk_move_operations: { holds: DESK, columns: ["items"] },
  support_business_hours: {
    holds: DESK,
    columns: ["holidays", "weekly_schedule"],
  },
  support_conversations: { holds: DESK, columns: ["contact_ref"] },
  support_macros: { holds: DESK, columns: ["actions"] },
  support_messages: {
    holds: DESK,
    columns: ["author", "body", "email_headers"],
  },
  support_saved_views: { holds: DESK, columns: ["filter"] },
  tenant_email_settings: {
    holds: "where the mail provider reports to",
    columns: ["validation_snapshot", "webhook_url"],
  },
  workflow_notification_policies: {
    holds: "who hears about a workflow",
    columns: ["overrides"],
  },
} satisfies Record<string, { holds: string; columns: string[] }>;

export const CARE_IMAGE_ROWS = {
  media_assets: `id = ${id("careImage")}`,
  media_uses: `asset_id = ${id("careImage")}`,
};

const THE_GIFT = new RegExp(
  [
    fixtureIds.donorRecord,
    fixtureIds.donation,
    fixtureIds.legacyDonation,
    fixtureIds.posted,
    fixtureIds.facts,
    GIVER,
    String(GIFT_CENTS),
    String(GIFT_CENTS * 2),
  ].join("|"),
);

const WORKER_PHOTO = /worker-photo\.png/;

const YES = /true/;

const NOT_ZERO = /:\s*[1-9]/;

const ANY_ROW = /\{/;

export type FunctionRead = {
  routine: string;
  given: string;
  readers: Readers;
  reveals: RegExp;
  subject?: string;
};

const read = (
  routine: string,
  given: string,
  readers: Readers,
  reveals = THE_GIFT,
  subject?: string,
): FunctionRead => ({ routine, given, readers, reveals, subject });

export const FUNCTION_READS: FunctionRead[] = [
  read(
    "crm_derived_roles",
    `${organization}, ${id("donorRecord")}`,
    STAFF,
    /"provenance":"ledger"/,
  ),
  read(
    "crm_donor_giving_keys",
    `${organization}, 'total_given', true, 50`,
    STAFF,
  ),
  read(
    "crm_donor_posted_summaries",
    `${organization}, ${list("donorRecord")}`,
    STAFF,
  ),
  read("crm_donor_rows", organization, STAFF),
  read("crm_donor_text_page", `${organization}, 'name', false, 50`, STAFF),
  read(
    "crm_donors_by_giving",
    `${organization}, 'total_given', true, 50`,
    STAFF,
  ),
  read("crm_donors_list", organization, STAFF),
  read("crm_duplicate_pair", `${organization}, ${id("duplicatePair")}`, STAFF),
  read(
    "crm_duplicate_pair_visible",
    id("duplicatePair"),
    STAFF,
    YES,
    "visibility of an open pair",
  ),
  read(
    "crm_duplicate_pairs",
    organization,
    STAFF,
    new RegExp(fixtureIds.donorRecord),
    "donor id",
  ),
  read(
    "crm_party_rows",
    organization,
    STAFF,
    new RegExp(fixtureIds.donorRecord),
    "donor id",
  ),
  read(
    "crm_relationships_page",
    `${organization}, null, null, 'name', false, 0, 50, now()`,
    STAFF,
  ),
  read("donor_annual_activity", "extract(year from current_date)::int", [
    "donor",
  ]),
  read("donor_live_recurring_commitments", organization, ["donor"]),
  read("donor_own_avatar_state", "", ["donor"], new RegExp(fixtureIds.avatar)),
  read("donor_own_donations", "", ["donor"]),
  read("donor_own_gift_page", "", ["donor"]),
  read("donor_own_giving_years", "", ["donor"], NOT_ZERO),
  read("donor_own_lifetime", "", ["donor"], NOT_ZERO),
  read("donor_own_pledges", "", ["donor"]),
  read("donor_own_receipt_file_download", id("posted"), ["donor"]),
  read("donor_own_receipt_file_projections", list("posted"), ["donor"]),
  read("donor_own_receipt_file_states", list("posted"), ["donor"]),
  read("donor_own_record", "", ["donor"]),
  read("donor_own_refund_entry_count", list("corrected"), ["donor"], NOT_ZERO),
  read("donor_recurring_commitments", organization, ["donor"]),
  read(
    "gift_deductibility_inputs",
    `${organization}, ${id("donation")}`,
    MONEY_STAFF,
    new RegExp(String(GIFT_CENTS)),
  ),
  read(
    "list_payment_legal_entities",
    organization,
    ["administrator", "operatorWithSecondFactor"],
    new RegExp(fixtureIds.entity),
  ),
  read(
    "read_bank_evidence",
    `${organization}, ${id("entity")}, null, null, false, null, null, 50`,
    MONEY_STAFF,
    new RegExp(String(GIFT_CENTS)),
  ),
  read(
    "read_payouts",
    `${organization}, ${id("entity")}, null, null, 50`,
    MONEY_STAFF,
    new RegExp(String(GIFT_CENTS)),
  ),
  read(
    "read_payout",
    `${organization}, ${id("entity")}, 'po_al3552', null, 50`,
    MONEY_STAFF,
    new RegExp(String(GIFT_CENTS)),
  ),
  read("member_care_directory_rows", organization, ["care"], WORKER_PHOTO),
  read(
    "missionary_giving_summary",
    "now() - interval '25 months', current_date",
    ["worker"],
    NOT_ZERO,
  ),
  read("missionary_monthly_support", "", ["worker"], NOT_ZERO),
  read("missionary_named_partners", list("donorRecord"), ["worker"]),
  read("missionary_own_donor_activities", list("donorRecord"), ["worker"]),
  read("missionary_own_follower_requests", "", ["worker"]),
  read("missionary_own_legacy_adjustments", list("legacyDonation"), ["worker"]),
  read("missionary_own_legacy_gifts", "", ["worker"]),
  read("missionary_own_partners", list("donorRecord"), ["worker"]),
  read("missionary_own_pledge_rows", "", ["worker"]),
  read(
    "missionary_own_workspace_record",
    "",
    ["worker"],
    new RegExp(fixtureIds.workerRecord),
  ),
  read("missionary_partner_kinds", list("donorRecord"), ["worker"]),
  read("missionary_partner_gifts", id("donorRecord"), ["worker"]),
  read("missionary_partners_with_gifts", list("donorRecord"), ["worker"]),
  read("missionary_posted_effective_lines", "", ["worker"]),
  read("missionary_posted_gift_history", "", ["worker"]),
  read("missionary_posted_lines_page", "", ["worker"]),
  read("missionary_recent_gifts", "", ["worker"]),
  read("missionary_recurring_support", organization, ["worker"]),
  read("missionary_removed_update_readers", list("donorRecord"), ["worker"]),
  read("missionary_supporter_gifts", id("donorRecord"), ["worker"]),
  read("missionary_supporter_monthly", "", ["worker"], NOT_ZERO),
  read("missionary_supporter_names", list("donorRecord"), ["worker"]),
  read("missionary_supporter_recent_gifts", "", ["worker"]),
  read("missionary_supporter_recurring", organization, ["worker"]),
  read("missionary_supporter_requests", "", ["worker"]),
  read(
    "missionary_supporter_summary",
    "now() - interval '25 months', current_date",
    ["worker"],
    NOT_ZERO,
  ),
  read("missionary_supporters", "", ["worker"]),
  read("posted_gift_anonymity_for_staff", list("posted"), STAFF),
  read("posted_gift_effective_lines_for_staff", "", STAFF),
  read(
    "preview_posted_gift_change",
    `${id("posted")}, 0, 'amount_correction', '{"amountCents":100}'::jsonb, null`,
    STAFF,
  ),
  read(
    "preview_posted_gift_split",
    `${id("posted")}, 0, 'amount_correction', 100`,
    STAFF,
  ),
  read("read_contribution_change_approvals", `${id("posted")}, false`, STAFF),
  read("resolve_signed_in_media_access", id("image"), [], YES, "a staff image"),
  read(
    "resolve_signed_in_media_access",
    id("unattachedUpload"),
    ["worker"],
    YES,
    "a worker's unattached upload",
  ),
  read(
    "resolve_signed_in_media_access",
    id("careImage"),
    ["care"],
    YES,
    "an image a colleague put in a care thread",
  ),
  read(
    "resolve_signed_in_media_access",
    id("avatar"),
    ["donor"],
    YES,
    "a donor's photo",
  ),
  read(
    "resolve_signed_in_media_access",
    id("careNoteImage"),
    [],
    YES,
    "an image in a colleague's private care note",
  ),
  read(
    "resolve_signed_in_media_tenant",
    id("careNoteImage"),
    [],
    ANY_ROW,
    "an image in a colleague's private care note",
  ),
  read(
    "resolve_signed_in_media_tenant",
    id("careImage"),
    ["care"],
    ANY_ROW,
    "an image a colleague put in a care thread",
  ),
  read(
    "resolve_staff_media_access",
    id("image"),
    STAFF,
    ANY_ROW,
    "a staff image",
  ),
  read(
    "resolve_staff_media_access",
    id("unattachedUpload"),
    [],
    ANY_ROW,
    "a worker's unattached upload",
  ),
  read(
    "resolve_staff_media_access",
    id("careImage"),
    [],
    ANY_ROW,
    "an image a colleague put in a care thread",
  ),
  read(
    "resolve_staff_media_access",
    id("avatar"),
    [],
    ANY_ROW,
    "a donor's photo",
  ),
  read("run_local_giving_reconciliation", "", STAFF, /"intakes":\s*[1-9]/),
  read("search_crm_donors", `${organization}, 'Reveal'`, STAFF),
  read(
    "search_crm_records",
    `${organization}, 'donorRecord', 20`,
    STAFF,
    new RegExp(fixtureIds.donorRecord),
    "donor id",
  ),
  read("search_donor_ids", `${organization}, 'Reveal', 10`, STAFF, ANY_ROW),
  read("staff_contribution_agreement", id("pledge"), STAFF),
  read("staff_contribution_list", "", STAFF),
  read("staff_contributions_summary", "", STAFF),
  read("staff_crm_person_record", id("donorRecord"), STAFF),
  read("staff_donor_intake_gifts", `${id("donorRecord")}, null, 10`, STAFF),
  read(
    "staff_donor_intake_gifts",
    `null, ${list("donation")}`,
    STAFF,
    THE_GIFT,
    "by gift id",
  ),
  read("staff_donor_legacy_gifts", id("donorRecord"), STAFF),
  read("staff_donor_recipient_anonymity", list("donorRecord"), STAFF),
  read("staff_donor_activities", id("donorRecord"), STAFF),
  read("staff_filtered_contributions", "", STAFF),
  read(
    "staff_gift_command_history",
    `${id("donation")}, array['staged_gift_posted']`,
    STAFF,
    /staged_gift_posted/,
  ),
  read("staff_gift_list", "", STAFF),
  read("staff_gift_receipt_attempt", id("staged"), MONEY_STAFF),
  read("staff_gift_commitment", id("donation"), STAFF),
  read("staff_giving_months", "", STAFF, NOT_ZERO),
  read("staff_organization_funds_awaiting_review", "", STAFF),
  read("staff_monthly_gifts", "", STAFF),
  read("staff_person_communications", id("donorRecord"), STAFF, /receipt/),
  read("staff_pledge_givers", "", STAFF),
  read(
    "staff_giving_report_snapshot",
    "'missionaries', current_date - 30, current_date + 1",
    STAFF,
  ),
  read(
    "staff_posted_contribution_rows",
    `${organization}, ${list("donation")}`,
    STAFF,
  ),
  read("staff_posted_lines_page", "", STAFF),
  read("staff_receipt_delivery_states", list("donation"), STAFF),
  read(
    "staff_receipt_delivery_states",
    `${list("donation")}, true`,
    STAFF,
    THE_GIFT,
    "with its attempts",
  ),
  read("staff_receipt_file_projection", id("donation"), MONEY_STAFF),
  read("staff_recurring_commitments", organization, STAFF),
  read("staff_staged_gift_holds", id("staged"), STAFF, /large_gift/),
  read("staff_update_readers", id("workerRecord"), STAFF),
  read(
    "staff_worker_legacy_gifts",
    `${id("workerRecord")}, now() - interval '1 day'`,
    STAFF,
  ),
  read(
    "web_studio_fund_subject",
    `${organization}, ${id("fund")}`,
    STAFF,
    new RegExp(fixtureIds.fund),
  ),
];

export const NO_MONEY_OR_MEDIA_ANSWER = {
  cms_media_uploads:
    "the uploader’s own recovery details and status, never the image, object address or digest",
  admin_comment_authors: "names of people who comment on updates",
  admit_care_media_finalize: "whether an upload may finish, never the image",
  caller_has_donor_history: "whether the caller's own login is a donor's",
  caller_has_donor_history_at:
    "whether the caller's own login was a donor's at one organization",
  crm_notes_page:
    "CRM notes with the name of the person a note is linked to, never a gift, an amount or an image",
  current_assignment_legal_entities:
    "the legal entities the caller's own assignment may act in",
  current_user_suspended_donor_assignments: "the caller's own memberships",
  donor_own_feed_context: "the caller's own donor record id",
  donor_own_news_opt_out: "whether the caller opted out of news",
  feed_post_authors: "public names of the authors of updates",
  fund_names_to_review:
    "the names, codes and visibility of the caller's funds that show a worker's withheld name, never an amount or a gift",
  missionary_own_tasks: "a worker's own to-do list",
  missionary_task_counts: "how many of a worker's own tasks are open or late",
  missionary_task_page: "one page of a worker's own to-do list",
  missionary_task_receipt:
    "what a worker's own saved to-do change did, and that to-do",
  organization_fund_fixed_codes:
    "the ids of the caller's funds whose code can no longer change",
  organization_website_host: "the organization's public web address",
  platform_eve_retention_list_expired_artifacts: ASSISTANT,
  post_comment_authors: "names of people who comment on an update",
  post_comments_for_reader: "comments on an update the caller may read",
  preview_recurring_pause:
    "the gift dates a pause of the caller's own monthly gift would cover, without an amount or a name",
  read_accounting_book_changes:
    "which books a legal entity has used or scheduled, who planned each change and why, and counts and sums of gifts, refunds, fees and payouts per set of books, never a donor or credential",
  read_accounting_book_check:
    "whether the books need a check after a restore and the entry IDs, dates, amounts and codes each check found, never donor or worker names",
  read_accounting_books:
    "who keeps a legal entity's books, what was attested to start them and whether Core already holds a gift for it, never which",
  read_opening_package:
    "the balances a legal entity brings into its books in Asym and what they still lack, with how many gifts of each Fund came before them and how much, never whose",
  read_accounting_chart:
    "a legal entity's chart of accounts, what its board set aside and the names of Giving's Funds, never a balance or a gift",
  check_bank_statement:
    "how the rows of a bank statement the caller gives compare with what is here, never a gift or whom it is for",
  read_bank_evidence_changes:
    "which bank rows a finished reconciliation lost or gained, with their dates, amounts and IDs, and who accepted the changes and why, never a gift or the bank’s description",
  read_bank_reconciliations:
    "which bank accounts a legal entity has, their accounts in its books, and the days and closing balances of their reconciliations, never a gift",
  read_bank_reconciliation:
    "the balances of one reconciliation, each fund's share of them, the bank rows and book lines that may belong together, and who finished it; a book line can carry the reason and reference of an entry that comes from a gift, never a donor's name, and a bank row says what the bank wrote",
  read_bank_reconciliation_list:
    "the bank rows, book lines or matches of one reconciliation, with their dates, amounts and references, what the bank wrote on a row, and the entry of a line, which can come from a gift, never a donor's name from Giving",
  read_finished_bank_reconciliation:
    "what one reconciliation held when it was finished: its balances, each fund's share, its matches and what the bank didn't have yet, never a donor's name from Giving",
  read_accounting_connection:
    "which outside company keeps a legal entity's books and who connected it, never a credential",
  read_accounting_donor_terms:
    "the words donors were shown for each Fund that is not a worker's, how those gifts are booked, and how many gifts and how much money wait, never which gifts",
  read_accounting_placed_gifts:
    "the gifts whose split staff placed, by Fund: the date and amounts of each, what the donor gave with the words shown, and who changed it when and why, never a donor or a worker, and neither names, words nor reasons for a gift toward a worker",
  read_accounting_doorway:
    "a legal entity's name and whether its accounting setup has begun",
  preview_accounting_entry:
    "an entry a person wrote for a legal entity's books, with its totals for each fund and why it would be refused, never a gift; it stores nothing",
  read_accounting_entries:
    "the dates, amounts and reasons of the entries in a legal entity's books, what each expense was for and in which region, who posted each, and the contribution ID and release of each that comes from a gift, never a donor's name",
  preview_fund_transfer:
    "a proposed transfer between two funds, its totals and reasons for refusal, without storing it or naming a gift",
  preview_restriction_release:
    "a release from a donor restriction that a person wrote, with its totals and why it would be refused, never a gift; it stores nothing",
  read_accounting_restrictions:
    "what each donor restriction in a legal entity's books holds, how it ends, which releases are due and why somebody left one alone, never a donor, a gift or the donor's words",
  read_restriction_evidence:
    "the expenses and assets in a legal entity's books that a release may name, and what is left of each, never a donor or a gift",
  read_accounting_entry:
    "one entry of a legal entity's books, its accounts, funds and amounts, what each expense was for and in which region, who posted it, and the contribution ID and release when it comes from a gift, never a donor's name",
  read_accounting_fund_mapping:
    "which fund a legal entity's books use for each missionary, and how many gifts and how much money wait for one, never which gifts",
  read_accounting_close:
    "what a legal entity still needs to close a month, including amounts, dates, IDs, counts and attestations, never a donor’s or a worker’s name",
  read_accounting_periods:
    "the months of a legal entity's books, which are closed, the shared costs each has still to divide by fund, account and region, and who closed or reopened each and why, never another balance or a gift",
  read_payout_destinations:
    "where the payment processor's payouts to a legal entity went, the newest one's amount and day, and the bank account a person said each is, never a gift or a donor",
  read_processor_money:
    "what a legal entity's books hold at the payment processor and on its way to the bank, by fund, beside the processor's own totals, and how many movements make the difference, never a donor's or a missionary's name",
  read_accounting_policy:
    "the rules a legal entity confirmed for its gifts and who confirmed them",
  read_accounting_cost_review:
    "the payment processor's costs that can go into a legal entity's books and why the others can't, by date, amount and the processor's IDs, never a donor's name",
  read_accounting_payout_review:
    "the payment processor's payouts that can go into a legal entity's books and why the others can't, by date, amount and the processor's IDs, what each fund has in them, and the label and last digits of the bank account, never a donor's or a missionary's name",
  preview_settled_payout:
    "whose money a person says a payout of the payment processor is, with what its entry would hold and why it would be refused, never a gift; it stores nothing",
  read_accounting_refund_review:
    "the refunds, failed refunds and steps of disputes that can go into a legal entity's books and why the others can't, by date, amount and contribution ID, and which funds have a donor restriction left short, never a donor's or a worker's name",
  read_accounting_release:
    "one release to a legal entity's books: its gifts, its refunds and disputes, the payment processor's costs or its payouts, by date, amount and ID, the accounts and funds, the entry of each, who released it and why, never a donor's name",
  read_accounting_release_review:
    "the gifts of one month that can go into a legal entity's books and why the others can't, by date, amount and contribution ID, never a donor's name",
  read_accounting_releases:
    "the releases to a legal entity's books, with totals, who released each and why, never a gift",
  read_accounting_report:
    "the balances and activity of a legal entity's books by account, fund and month range, and what its board set aside, never a donor, a worker or a gift",
  read_accounting_report_gaps:
    "counts of what a legal entity's books still wait for, never which gifts",
  read_accounting_report_lines:
    "the entry lines behind one figure of a legal entity's books, with dates, accounts, funds and amounts, never a reason, a donor or a gift",
  read_cms_picture_uses:
    "an editor’s website and picture IDs, source, safety answers, end date and permission status, without private image bytes or storage details",
  read_contribution_approval_policy:
    "who approves refunds and corrections, and above which amount",
  read_data_import_first_rows:
    "the first rows of an uploaded spreadsheet for a preparer choosing its columns",
  read_data_import_header:
    "what the check of an import's file found below one row that may name its columns, for the person who prepares the import, never a gift or an image",
  read_expense_program:
    "the current and planned expense settings of a legal entity, its currency, its time zone and who can review expenses, never a gift or an amount",
  read_field_account_close:
    "one closed support cycle of a legal entity: the locked figures and the balance now of each Field Account, by its name on the support assignment, and who closed it, a protected worker by public name only, never a gift or a donor",
  read_field_account_cycles:
    "the open and closed support cycles of a legal entity: totals, counts, what holds a close with at most five contribution IDs for each reason, and who closed, a protected worker by public name only, never a donor or the amount of a gift",
  read_field_account_integrity:
    "what the checks of a legal entity's Field Accounts found: the kind of problem, days, counts, the contribution ID of a gift and at most five accounts by their name on the support assignment, never a donor or an amount",
  read_field_accounts_doorway:
    "a legal entity’s name and whether Finance has rehearsed a start, its currency and first day only for those who can start",
  read_field_record_list:
    "which records of one kind a legal entity has and how long each is kept: ids, dates, a currency and the names of support assignments, never a gift or an amount, and for a protected or unreviewed worker no name",
  read_field_account_readiness:
    "the first day, number of accounts and readers, outstanding checks and reference to a review, for Finance alone, with no names, amounts or gift identifiers",
  read_field_account_start:
    "the caller’s own practice receipt with identifiers, currency, first day and recording time",
  read_field_account_opening_corrections:
    "for Finance with access to the legal entity, up to ten late gifts per page after a practice start, by ID and day, with reasons for holds or proposed changes by account label, kind, amount and day, never donors or payment details",
  read_field_account_opening_shadow:
    "how a prepared opening compares with a legal entity's gifts since its first day: support assignments and organization funds with their totals, and up to twenty gifts that can't be placed, by id and amount, never a donor",
  review_field_account_opening:
    "what a legal entity's Field Accounts would open with, and which earlier gifts count for no account, by reason and fund with how many and how much, never which gifts or whose",
  read_field_support_sources:
    "which missionaries and funds count for a legal entity's support assignments, a protected worker by public name only, never a gift or an amount",
  site_pages_withdrawn_for_safety:
    "the published pages a worker restriction took down, by document",
  staff_home_counts: "how many donors, workers and funds the caller may read",
  staff_post_authors: "public names of the authors of updates",
  tenant_member_directory:
    "member names, email addresses and roles for the organization's staff",
  web_studio_menu_placements:
    "which menus show visitors a link to the selected page",
  web_studio_menu_placements_v2:
    "live menu links without page IDs, including labels the reader drops when a closed fund leaves an empty address",
  web_studio_menu_preview:
    "a website’s name, its live address and the links visitors would get from the menu an editor handed over",
  web_studio_organization_giving_fund:
    "whether visitors can give to the organization itself",
  web_studio_page_links:
    "the live destinations for old addresses an editor supplied and whether a live page still has the same parent",
  web_studio_publish_hosts: "the organization's public web addresses",
  web_studio_release_fund_unavailable:
    "whether a page is about a fund that is closed or hidden",
  web_studio_release_standing:
    "whether visitors get a published page and can give on it",
};

export const PUBLIC_ANSWERS = {
  admit_public_media: "admits an image a published page shows",
  admit_public_request: "finds the published site behind a web address",
  admit_public_request_v2: "finds the published site behind a web address",
  checkout_giving_config: "the public settings of a giving form",
  list_public_organization_funds: "funds an organization offers to the public",
  read_public_old_address: "the live page that a former address leads to",
  read_public_page_trail: "live ancestor links of a published page",
  read_public_project_frame: "a published project page",
  read_public_site: "a published site's name and menu",
  read_public_worker_frame: "a published worker page",
  resolve_donor_account_name: "the organization behind a donor account address",
  resolve_home_host: "the home address of a web address",
  resolve_verified_host: "the organization behind a web address",
};

const RECURRING = "changes a recurring gift";

const FUND = "changes a fund";

const UPLOAD = "starts, finishes or removes an upload";

const REPLAY = "writes or clears an assistant replay";

export const CHANGES_SOMETHING = {
  abandon_cms_media_upload: UPLOAD,
  abandon_eve_replay_artifact: REPLAY,
  abandon_native_books: "ends a preparation of a legal entity's books in Asym",
  admit_donor_avatar_finalize: UPLOAD,
  admit_own_media_finalize: UPLOAD,
  activate_accounting_fund_mapping:
    "chooses which fund a legal entity's books use for each missionary",
  adopt_recurring_invoice_case: RECURRING,
  add_bank_account:
    "names a bank account of a legal entity, by at most its last four digits",
  allow_agent_connection:
    "lets a program read as the caller's own agent for one legal entity",
  apply_posted_gift_item: "corrects a gift",
  apply_reviewed_gift_item: "corrects a gift",
  approve_and_post_staged_gift: "posts a gift",
  approve_native_books: "starts a legal entity's books in Asym",
  attach_recurring_setup: RECURRING,
  authorize_receipt_resend: "allows a receipt to be sent again",
  begin_accounting_connection:
    "starts a sign-in at the software that keeps a legal entity's books",
  begin_payment_account_onboarding: "opens a payment account",
  cancel_recurring: RECURRING,
  cancel_recurring_staff: RECURRING,
  change_accounting_account:
    "adds, changes or retires an account of a legal entity's books in Asym",
  hard_close_accounting_period:
    "closes a month of a legal entity’s books for good and records what the person saw and confirmed",
  change_accounting_period:
    "soft closes or reopens a month of a legal entity's books in Asym",
  change_recurring_amount: RECURRING,
  check_accounting_books:
    "checks part of a legal entity's books after a restore",
  close_field_account_cycle:
    "closes a support cycle and locks what its statements say, and changes no balance",
  repair_field_account_integrity_case:
    "adds what is missing of a posted gift to its Field Account, once",
  close_organization_fund: FUND,
  close_returned_staged_gift: "closes a returned gift",
  complete_eve_replay_artifact: REPLAY,
  confirm_accounting_book_check:
    "records the outcome of a check after a restore",
  confirm_accounting_connection:
    "makes an outside company the books of a legal entity",
  confirm_accounting_policy:
    "confirms how a legal entity's gifts are recorded in its books",
  contain_media_asset: "blocks an image",
  correct_field_account_opening:
    "applies the correction Finance reviewed for one late gift in an authorized legal entity’s practice opening and returns the command ID, version and recording time",
  correct_posted_gift: "corrects a gift",
  create_accounting_release:
    "fixes which posted gifts, which refunds and steps of disputes, or which costs or payouts of the payment processor, of one month go into a legal entity's books and how, and posts one entry for each",
  create_crm_table_named_view: "saves a personal CRM layout",
  create_field_support_assignment:
    "creates a support assignment and its field account",
  create_giving_source_code: "adds a source code",
  create_ministry_update: "saves a new update",
  create_organization_fund: FUND,
  create_worker: "adds a worker",
  decide_accounting_donor_terms:
    "decides how gifts under one set of donor terms are recorded in a legal entity's books",
  decide_accounting_placed_gifts:
    "decides how gifts whose split staff placed are recorded in a legal entity's books",
  decide_contribution_change_request: "decides a requested correction",
  decide_reviewed_gift_change: "decides a requested correction",
  decide_follower_request: "decides who may follow a worker",
  delete_crm_table_named_view: "removes a personal CRM layout",
  delete_media_asset: UPLOAD,
  invite_worker: "invites a worker",
  issue_import_upload: UPLOAD,
  start_data_import_upload: UPLOAD,
  record_data_import_upload_part: UPLOAD,
  finish_data_import_upload: UPLOAD,
  cancel_data_import_upload: UPLOAD,
  confirm_data_import_file_encoding:
    "keeps a person's answer that the letters of an import's file are right",
  request_data_import_file_read: "asks for an import's file to be read again",
  pause_recurring_gift: RECURRING,
  pin_organization_fund: FUND,
  platform_eve_retention_claim_artifact: REPLAY,
  platform_eve_retention_finalize_artifact: REPLAY,
  platform_eve_retention_release_artifact: REPLAY,
  post_accounting_entry:
    "posts an entry to a legal entity's books in Asym, once",
  post_fund_transfer:
    "posts a transfer between two funds to a legal entity's books once",
  post_restriction_release:
    "posts a release from a donor restriction to a legal entity's books, once",
  prepare_eve_replay_artifact: REPLAY,
  review_restriction_evidence:
    "writes down why money is not released from a donor restriction",
  prepare_native_books:
    "keeps what a person attested to start a legal entity's books in Asym",
  confirm_bank_evidence: "writes down a payment a staff member saw at the bank",
  keep_opening_file:
    "keeps a file that shows a balance a legal entity's books in Asym open with",
  import_bank_statement: "adds the rows of a bank statement",
  link_payout_destination:
    "says which bank account the payment processor's payouts to one destination go to",
  settle_payout:
    "books a payout of the payment processor with each fund's share that a person says, or takes such an entry back, once",
  link_bank_ledger:
    "says which account of a legal entity's books a bank account is",
  accept_bank_evidence_change:
    "accepts a change to the bank evidence of a closed month and records the reason",
  save_bank_reconciliation:
    "keeps the days and balances of a bank statement a person reconciles",
  change_bank_matches:
    "matches bank rows with lines of a legal entity's books, or takes matches apart",
  settle_bank_reconciliation: "finishes or reopens a bank reconciliation",
  withdraw_bank_evidence:
    "takes back a payment a staff member confirmed by hand",
  withdraw_bank_statement: "takes back an imported bank statement",
  prepare_recurring_pm_setup: RECURRING,
  prepare_reimbursement_package:
    "makes the payment file for reimbursements that are owed",
  record_board_designation:
    "writes down what a board set aside or released in a legal entity's books",
  record_cms_picture_use:
    "records an editor’s answers or a publisher’s confirmation or withdrawal and returns the resulting website permission, without image data",
  record_domain_attachment: "records that a web address is connected",
  record_missionary_partner_activity: "writes down a talk with a partner",
  record_expense_card_payment:
    "records what the organization's card paid of a submitted expense, never a gift or an image",
  record_reimbursement_payment:
    "writes down that a reimbursement was paid outside Asym",
  redeem_recurring_proof: RECURRING,
  relink_staged_gift_donor: "names another donor for a waiting gift",
  request_contribution_change: "asks for a correction",
  request_reviewed_gift_change: "asks for a correction",
  request_gift_refund: "asks for a refund",
  request_receipt_resend: "asks for a receipt to be sent again",
  request_receipt_resends: "asks for receipts to be sent again",
  request_recurring_proof: RECURRING,
  request_site_publish: "publishes a site",
  resolve_gift_hold: "settles a hold on a gift",
  resume_recurring_gift: RECURRING,
  review_staged_gift_allocations: "changes where a waiting gift goes",
  save_crm_tenant_table_default:
    "changes the organization's default gift history layout",
  save_crm_user_table_preference: "chooses the caller's CRM layout",
  save_expense_program:
    "sets when a legal entity accepts expenses and who reviews them",
  continue_field_account_opening_shadow:
    "works through the next part of a comparison of a prepared opening with the gifts, and keeps its result",
  place_field_records_hold:
    "places a hold on the records of a legal entity, and removes none",
  record_field_record_results:
    "writes down until when each record of a kind is kept, and removes none",
  release_field_records_hold: "releases a hold on records, and removes none",
  save_field_account_opening:
    "prepares the opening of a legal entity's Field Accounts, or withdraws it",
  save_field_records_period:
    "chooses one of the periods that a reviewed records schedule offers",
  start_field_account_opening_shadow:
    "begins to compare a prepared opening with a legal entity's gifts",
  save_field_account_publication:
    "sets which recorded support a legal entity shares with missionaries",
  save_field_support_updates:
    "chooses which updates about a support assignment a person with access gets, and sends none",
  save_ministry_update: "saves an update",
  set_assignment_legal_entity:
    "sets which legal entities a staff member may act in",
  set_field_support_source:
    "sets which support assignment a missionary or a fund counts for",
  set_contribution_approval_policy: "sets who approves corrections",
  set_deductibility_default:
    "sets what donors receive when a fund says nothing",
  set_donor_avatar: UPLOAD,
  set_fund_deductibility: FUND,
  set_gift_line_deductibility: "says what the donor received for a gift",
  set_large_gift_threshold: "sets what counts as a large gift",
  set_legal_entity_tax_id: "sets a legal entity's tax number",
  set_legal_entity_tax_time_zone:
    "sets the time zone of a legal entity's tax year",
  set_missionary_gift_statement:
    "sets what donors read before a gift toward a missionary",
  set_organization_fund_code: FUND,
  set_organization_fund_shortcuts: FUND,
  set_organization_fund_visibility: FUND,
  set_partner_update_access:
    "ends or restores a partner's reading of a missionary's partners-only updates",
  set_recurring_pm: RECURRING,
  skip_recurring_gift: RECURRING,
  staff_set_update_reader:
    "ends or restores a person's reading of a missionary's partners-only updates",
  start_accounting_setup: "begins a legal entity's accounting setup",
  prepare_field_account_readiness:
    "seals the review of an opening and returns its identity for Finance",
  start_field_accounts:
    "starts the reviewed zero opening once in a disposable database",
  start_care_media_upload: UPLOAD,
  start_cms_media_upload: UPLOAD,
  start_donor_avatar_upload: UPLOAD,
  start_media_upload: UPLOAD,
  start_own_media_upload: UPLOAD,
  submit_ministry_update: "hands in an update",
  submit_profile_revision: "hands in a profile",
  support_send_reply: "answers a support conversation",
  update_crm_table_named_view: "changes a personal CRM layout",
  update_donor_portal_profile: "changes the caller's own profile",
  update_giving_source_code: "changes a source code",
  update_missionary_partner: "changes a worker's partner",
  update_organization_fund: FUND,
  update_own_profile: "changes the caller's own profile",
};
