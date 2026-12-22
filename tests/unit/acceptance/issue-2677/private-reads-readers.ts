import { fixtureIds, GIFT_CENTS, GIVER } from "./private-reads-fixture";

import type { CallerName, FixtureId } from "./private-reads-fixture";

const STAFF = ["finance", "fundraiser", "care", "administrator"] as const;

const MONEY_STAFF = ["finance", "administrator"] as const;

const DONOR_AND_STAFF = [...STAFF, "donor"] as const;

const DONOR_WORKER_AND_STAFF = [...STAFF, "donor", "worker"] as const;

type Readers = readonly CallerName[];

const id = (key: FixtureId) => `'${fixtureIds[key]}'`;

const list = (key: FixtureId) => `array[${id(key)}]::uuid[]`;

const organization = id("organization");

export const PUBLIC_REFERENCE_TABLES = ["currency_metadata"];

export const TABLE_READERS = {
  assets: STAFF,
  campaigns: STAFF,
  contribution_adjustments: STAFF,
  contribution_approval_policies: STAFF,
  contribution_correction_requests: STAFF,
  contribution_corrections: STAFF,
  contribution_operation_audit_events: STAFF,
  donation_crm_links: STAFF,
  donations: DONOR_WORKER_AND_STAFF,
  donor_activities: DONOR_AND_STAFF,
  donor_avatar_uploads: STAFF,
  donor_pledges: DONOR_WORKER_AND_STAFF,
  donors: DONOR_AND_STAFF,
  email_send_logs: STAFF,
  eve_replay_artifacts: [],
  funds: STAFF,
  gift_disputes: MONEY_STAFF,
  gift_receipt_facts: STAFF,
  legal_entities: STAFF,
  media_assets: STAFF,
  media_uses: STAFF,
  ministry_media_uploads: STAFF,
  ministry_profile_revisions: [...STAFF, "worker"],
  payment_account_bindings: STAFF,
  payment_onboarding_intents: STAFF,
  payment_provider_accounts: STAFF,
  pdf_template_artifacts: STAFF,
  posted_gift_entries: STAFF,
  posted_gift_lines: STAFF,
  posted_gift_successors: MONEY_STAFF,
  posted_gifts: STAFF,
  staged_gift_allocations: STAFF,
  staged_gifts: STAFF,
} satisfies Record<string, Readers>;

export const TABLE_ROWS = {
  donors: `id = ${id("donorRecord")}`,
  media_assets: `id = ${id("image")}`,
  media_uses: `asset_id = ${id("avatar")}`,
} satisfies Partial<Record<keyof typeof TABLE_READERS, string>>;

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
    "crm_donor_posted_summaries",
    `${organization}, ${list("donorRecord")}`,
    STAFF,
  ),
  read("crm_donor_text_page", `${organization}, 'name', false, 50`, STAFF),
  read("crm_donors_list", organization, STAFF),
  read(
    "crm_relationships_page",
    `${organization}, null, null, 'name', false, 0, 50, now()`,
    DONOR_AND_STAFF,
  ),
  read("donor_annual_activity", "extract(year from current_date)::int", [
    "donor",
  ]),
  read("donor_own_avatar_state", "", ["donor"], new RegExp(fixtureIds.avatar)),
  read("donor_own_donations", "", ["donor"]),
  read("donor_own_gift_page", "", ["donor"]),
  read("donor_own_giving_years", "", ["donor"], NOT_ZERO),
  read("donor_own_lifetime", "", ["donor"], NOT_ZERO),
  read("donor_own_pledges", "", ["donor"]),
  read("donor_own_receipt_file_download", id("posted"), ["donor"]),
  read("donor_own_receipt_file_projections", list("posted"), ["donor"]),
  read("donor_own_receipt_file_states", list("posted"), ["donor"]),
  read("donor_own_refund_entry_count", list("corrected"), ["donor"], NOT_ZERO),
  read("missionary_own_donor_activities", list("donorRecord"), ["worker"]),
  read("missionary_own_follower_requests", "", ["worker"]),
  read("missionary_own_legacy_adjustments", list("legacyDonation"), ["worker"]),
  read("missionary_own_legacy_gifts", "", ["worker"]),
  read("missionary_own_partners", list("donorRecord"), ["worker"]),
  read("missionary_posted_effective_lines", "", ["worker"]),
  read("missionary_posted_lines_page", "", ["worker"]),
  read("posted_gift_anonymity_for_staff", list("posted"), STAFF),
  read("posted_gift_effective_lines_for_staff", "", STAFF),
  read("resolve_signed_in_media_access", id("image"), [], YES, "a staff image"),
  read(
    "resolve_signed_in_media_access",
    id("updateImage"),
    ["worker"],
    YES,
    "an unpublished update image",
  ),
  read(
    "resolve_signed_in_media_access",
    id("careImage"),
    ["care"],
    YES,
    "a care image",
  ),
  read(
    "resolve_signed_in_media_access",
    id("avatar"),
    ["donor"],
    YES,
    "a donor's photo",
  ),
  read(
    "resolve_signed_in_media_tenant",
    id("careImage"),
    ["care"],
    ANY_ROW,
    "a care image",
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
    id("updateImage"),
    [],
    ANY_ROW,
    "an unpublished update image",
  ),
  read(
    "resolve_staff_media_access",
    id("careImage"),
    [],
    ANY_ROW,
    "a care image",
  ),
  read(
    "resolve_staff_media_access",
    id("avatar"),
    [],
    ANY_ROW,
    "a donor's photo",
  ),
  read("search_crm_donors", `${organization}, 'Reveal'`, STAFF),
  read("staff_contributions_summary", "", STAFF),
  read("staff_donor_recipient_anonymity", list("donorRecord"), STAFF),
  read("staff_filtered_contributions", "", STAFF),
  read(
    "staff_giving_report",
    "'missionaries', current_date - 30, current_date + 1",
    STAFF,
  ),
  read(
    "staff_giving_report_members",
    `'missionaries', ${id("workerRecord")}, 'usd', current_date - 30, current_date + 1`,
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
  read("staff_staged_gift_holds", id("staged"), STAFF, /large_gift/),
  read(
    "web_studio_fund_subject",
    `${organization}, ${id("fund")}`,
    STAFF,
    new RegExp(fixtureIds.fund),
  ),
];

export const NO_MONEY_OR_MEDIA_ANSWER = {
  admin_comment_authors: "names of people who comment on updates",
  admin_workflow_run_summaries: "background work of the organization",
  admit_care_media_finalize: "whether an upload may finish, never the image",
  feed_post_authors: "public names of the authors of updates",
  missionary_own_tasks: "a worker's own to-do list",
  staff_post_authors: "public names of the authors of updates",
};
