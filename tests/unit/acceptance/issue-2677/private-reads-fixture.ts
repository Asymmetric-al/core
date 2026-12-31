import { randomUUID } from "node:crypto";

import type pg from "pg";

import { insertRow } from "../issue-2675/no-super-admin-fixture";

const ids = {
  organization: randomUUID(),
  otherOrganization: randomUUID(),
  finance: randomUUID(),
  fundraiser: randomUUID(),
  care: randomUUID(),
  careUploader: randomUUID(),
  administrator: randomUUID(),
  operator: randomUUID(),
  donor: randomUUID(),
  otherDonor: randomUUID(),
  worker: randomUUID(),
  otherWorker: randomUUID(),
  foreignStaff: randomUUID(),
  outsider: randomUUID(),
  financeRow: randomUUID(),
  fundraiserRow: randomUUID(),
  careRow: randomUUID(),
  careUploaderRow: randomUUID(),
  administratorRow: randomUUID(),
  operatorRow: randomUUID(),
  donorRow: randomUUID(),
  otherDonorRow: randomUUID(),
  workerRow: randomUUID(),
  otherWorkerRow: randomUUID(),
  foreignStaffRow: randomUUID(),
  donorRecord: randomUUID(),
  otherDonorRecord: randomUUID(),
  workerRecord: randomUUID(),
  otherWorkerRecord: randomUUID(),
  fund: randomUUID(),
  awaitingFund: randomUUID(),
  entity: randomUUID(),
  donation: randomUUID(),
  legacyDonation: randomUUID(),
  staged: randomUUID(),
  awaiting: randomUUID(),
  posted: randomUUID(),
  corrected: randomUUID(),
  correctedLine: randomUUID(),
  facts: randomUUID(),
  file: randomUUID(),
  activity: randomUUID(),
  pledge: randomUUID(),
  binding: randomUUID(),
  image: randomUUID(),
  unattachedUpload: randomUUID(),
  careImage: randomUUID(),
  careNoteImage: randomUUID(),
  avatar: randomUUID(),
  recurring: randomUUID(),
  recurringLine: randomUUID(),
  recurringCohort: randomUUID(),
  recurringLeg: randomUUID(),
  update: randomUUID(),
  replay: randomUUID(),
  bankAccount: randomUUID(),
  bankActivity: randomUUID(),
  message: randomUUID(),
  duplicatePair: randomUUID(),
};

export type FixtureId = keyof typeof ids;

export const fixtureIds: Record<string, string> & Record<FixtureId, string> =
  ids;

export const GIVER = "Reveal Giver";

export const GIFT_CENTS = 7_319_100;

const quoted = (key: FixtureId) => `'${ids[key]}'`;

const MEMBERSHIPS: [
  row: FixtureId,
  person: FixtureId,
  organization: FixtureId,
  role: "staff" | "donor" | "missionary",
  staffRole: string | null,
  administrator: boolean,
][] = [
  ["financeRow", "finance", "organization", "staff", "finance", false],
  [
    "fundraiserRow",
    "fundraiser",
    "organization",
    "staff",
    "development",
    false,
  ],
  ["careRow", "care", "organization", "staff", "member_care", false],
  [
    "careUploaderRow",
    "careUploader",
    "organization",
    "staff",
    "member_care",
    false,
  ],
  [
    "administratorRow",
    "administrator",
    "organization",
    "staff",
    "development",
    true,
  ],
  ["operatorRow", "operator", "organization", "staff", "development", true],
  ["donorRow", "donor", "organization", "donor", null, false],
  ["otherDonorRow", "otherDonor", "organization", "donor", null, false],
  ["workerRow", "worker", "organization", "missionary", null, false],
  ["otherWorkerRow", "otherWorker", "organization", "missionary", null, false],
  [
    "foreignStaffRow",
    "foreignStaff",
    "otherOrganization",
    "staff",
    "finance",
    true,
  ],
];

const headers = (organization: FixtureId, assignment: FixtureId) => ({
  "x-asym-tenant": ids[organization],
  "x-asym-assignment": ids[assignment],
});

export const callers = {
  finance: { sub: "finance", headers: headers("organization", "financeRow") },
  fundraiser: {
    sub: "fundraiser",
    headers: headers("organization", "fundraiserRow"),
  },
  care: { sub: "care", headers: headers("organization", "careRow") },
  administrator: {
    sub: "administrator",
    headers: headers("organization", "administratorRow"),
  },
  operatorWithSecondFactor: {
    sub: "operator",
    aal: "aal2",
    headers: headers("organization", "operatorRow"),
  },
  donor: { sub: "donor", headers: headers("organization", "donorRow") },
  otherDonor: {
    sub: "otherDonor",
    headers: headers("organization", "otherDonorRow"),
  },
  worker: { sub: "worker", headers: headers("organization", "workerRow") },
  otherWorker: {
    sub: "otherWorker",
    headers: headers("organization", "otherWorkerRow"),
  },
  donorNamingStaffAssignment: {
    sub: "otherDonor",
    headers: headers("organization", "financeRow"),
  },
  foreignStaff: {
    sub: "foreignStaff",
    headers: headers("otherOrganization", "foreignStaffRow"),
  },
  foreignStaffNamingThisOrganization: {
    sub: "foreignStaff",
    headers: headers("organization", "foreignStaffRow"),
  },
  outsider: {
    sub: "outsider",
    headers: { "x-asym-tenant": ids.organization },
  },
  visitor: { sub: null, headers: { "x-asym-tenant": ids.organization } },
};

export type CallerName = keyof typeof callers;

export const callerNames = Object.keys(callers).filter(
  (name): name is CallerName => name in callers,
);

const PEOPLE = [
  "finance",
  "fundraiser",
  "care",
  "careUploader",
  "administrator",
  "operator",
  "donor",
  "otherDonor",
  "worker",
  "otherWorker",
  "foreignStaff",
  "outsider",
] as const;

async function seedPeople(db: pg.Client) {
  const people = PEOPLE.map(quoted).join(", ");
  await db.query(
    `insert into public.tenants (id, name, slug, status) values
       (${quoted("organization")}, 'AL-3552 A', 'al3552-' || ${quoted("organization")}, 'active'),
       (${quoted("otherOrganization")}, 'AL-3552 B', 'al3552-' || ${quoted("otherOrganization")}, 'active')`,
  );
  await db.query(
    `insert into auth.users (id, email, email_confirmed_at)
     select person, person::text || '@example.test', now() from unnest(array[${people}]::uuid[]) person`,
  );
  await db.query(
    `delete from authz.memberships where user_id = any(array[${people}]::uuid[])`,
  );
  await db.query(
    `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ${MEMBERSHIPS.map(
      ([row, person, organization, role, staffRole, administrator]) =>
        `(${quoted(row)}, ${quoted(person)}, ${quoted(organization)}, '${role}', ${staffRole ? `'${staffRole}'` : "null"}, ${administrator}, true)`,
    ).join(", ")}`,
  );
  await db.query(
    `insert into authz.platform_operators (user_id, added_by, reason)
     values (${quoted("operator")}, 'al3552', 'Reads their own replay')`,
  );
}

async function seedParties(db: pg.Client) {
  const records = [
    ["donorRecord", "donor"],
    ["otherDonorRecord", "otherDonor"],
    ["workerRecord", "worker"],
    ["otherWorkerRecord", "otherWorker"],
  ] as const;

  for (const [record, person] of records) {
    await insertRow(db, "parties", {
      id: quoted(record),
      tenant_id: quoted("organization"),
      display_name: `'${record}'`,
    });
    await insertRow(db, "account_links", {
      tenant_id: quoted("organization"),
      user_id: quoted(person),
      party_id: quoted(record),
      linked_via: "'account_claim'",
    });
  }

  for (const worker of ["workerRecord", "otherWorkerRecord"] as const) {
    await insertRow(db, "missionaries", {
      id: quoted(worker),
      tenant_id: quoted("organization"),
      party_id: quoted(worker),
      funding_goal: `${GIFT_CENTS}`,
    });
  }

  await db.query(
    `with shown as (
       update public.profiles
          set avatar_url = 'https://files.example.test/worker-photo.png'
        where user_id = $1
        returning id)
     update public.missionaries set profile_id = (select id from shown) where id = $2`,
    [ids.worker, ids.workerRecord],
  );

  for (const [record, name, worker] of [
    ["donorRecord", GIVER, "workerRecord"],
    ["otherDonorRecord", "Another Giver", "otherWorkerRecord"],
  ] as const) {
    await insertRow(db, "donors", {
      id: quoted(record),
      tenant_id: quoted("organization"),
      party_id: quoted(record),
      name: `'${name}'`,
      email: `'${ids[record]}@example.test'`,
      ministry_assignment_id: quoted(worker),
      giving_preferences: `'{"defaultAnonymousToRecipient":false}'::jsonb`,
    });
  }

  await insertRow(db, "follows", {
    tenant_id: quoted("organization"),
    donor_id: quoted("donorRecord"),
    ministry_assignment_id: quoted("workerRecord"),
    status: "'removed'",
  });

  await insertRow(db, "donor_merge_candidates", {
    id: quoted("duplicatePair"),
    tenant_id: quoted("organization"),
    existing_donor_id: quoted("donorRecord"),
    incoming_donor_id: quoted("otherDonorRecord"),
    confidence: "'possible'",
    status: "'open'",
    signals: `'["people_search","same_phone"]'::jsonb`,
  });
}

async function seedGifts(db: pg.Client) {
  const tenant = { tenant_id: quoted("organization") };
  const money = { amount: `${GIFT_CENTS}`, currency: "'usd'" };

  await insertRow(db, "funds", {
    ...tenant,
    id: quoted("fund"),
    name: "'Reveal Fund'",
    fund_kind: "'other'",
    legal_entity_id: quoted("entity"),
  });
  await insertRow(db, "legal_entities", {
    ...tenant,
    id: quoted("entity"),
    country_code: "'US'",
    currency: "'usd'",
  });

  await db.query(
    `insert into private.tenant_bank_accounts
       (tenant_id, legal_entity_id, id, label, currency, created_at, created_by, created_by_assignment_id)
     values ($1, $2, $3, 'Checking', 'usd', now(), $4, $5)`,
    [
      ids.organization,
      ids.entity,
      ids.bankAccount,
      ids.finance,
      ids.financeRow,
    ],
  );

  await db.query(
    `insert into private.bank_evidence_observations
       (tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane, standing,
        booking_status, bank_date, direction, amount_minor, explanation, recorded_at, recorded_by,
        recorded_by_assignment_id)
     values ($1, $2, $3, 'usd', $4, 'staff_confirmed', 'observed', 'posted', '2026-01-15', 'money_in',
       ${GIFT_CENTS}, 'Seen on the bank''s own page', now(), $5, $6)`,
    [
      ids.organization,
      ids.entity,
      ids.bankAccount,
      ids.bankActivity,
      ids.finance,
      ids.financeRow,
    ],
  );
  await insertRow(db, "payment_account_bindings", {
    ...tenant,
    id: quoted("binding"),
    legal_entity_id: quoted("entity"),
    status: "'pending'",
    provider_account_ref: "'acct_al3552'",
  });
  await insertRow(db, "payment_provider_accounts", {
    ...tenant,
    provider_account_id: "'acct_al3552'",
    legal_entity_id: quoted("entity"),
    livemode: "false",
  });
  await db.query(
    `with account as (
       insert into private.settlement_accounts (tenant_id, legal_entity_id, provider_account_id, livemode)
       values ($1, $2, 'acct_al3552', false) returning tenant_id, id
     )
     insert into private.processor_payouts
       (tenant_id, settlement_account_id, payout_id, revision, amount, currency, status, automatic,
        method, type, source_type, reconciliation_status, provider_created_at, arrival_date,
        evidence_sha256, recorded_at)
     select tenant_id, id, 'po_al3552', 1, ${GIFT_CENTS}, 'usd', 'paid', true, 'standard',
            'bank_account', 'card', 'completed', now(), now(), repeat('0', 64), now()
       from account`,
    [ids.organization, ids.entity],
  );
  await insertRow(db, "payment_onboarding_intents", tenant);
  await insertRow(db, "donations", {
    ...tenant,
    ...money,
    id: quoted("legacyDonation"),
    donor_id: quoted("donorRecord"),
    missionary_id: quoted("workerRecord"),
    intake_format: "'legacy_header'",
    status: "'completed'",
    gift_date: "current_date",
  });
  await insertRow(db, "donations", {
    ...tenant,
    ...money,
    id: quoted("donation"),
    donor_id: quoted("donorRecord"),
    intake_format: "'line_based'",
    legal_entity_id: quoted("entity"),
    payment_account_binding_id: quoted("binding"),
    provider_account_ref: "'acct_al3552'",
    livemode: "false",
    is_anonymous: "false",
    entry_surface: "'donor_account'",
    payment_method: "'card'",
    status: "'completed'",
    gift_date: "current_date",
  });
  await insertRow(db, "donation_intake_lines", {
    ...tenant,
    donation_id: quoted("donation"),
    line_number: "1",
    amount: `${GIFT_CENTS}`,
    missionary_id: quoted("workerRecord"),
    legal_entity_id: quoted("entity"),
  });
  await insertRow(db, "staged_gifts", {
    ...tenant,
    ...money,
    id: quoted("staged"),
    donation_id: quoted("donation"),
    donor_id: quoted("donorRecord"),
    intake_format: "'line_based'",
    legal_entity_id: quoted("entity"),
    status: "'posted'",
  });
  await insertRow(db, "staged_gift_allocations", {
    ...tenant,
    staged_gift_id: quoted("staged"),
    amount: `${GIFT_CENTS}`,
    intake_format: "'line_based'",
    legal_entity_id: quoted("entity"),
    missionary_id: quoted("workerRecord"),
    is_fee_cover: "false",
    is_initial: "false",
    line_number: "1",
  });
  await insertRow(db, "funds", {
    ...tenant,
    id: quoted("awaitingFund"),
    name: "'Reveal Awaiting Fund'",
    fund_kind: "'organization'",
    legal_entity_id: quoted("entity"),
  });
  await insertRow(db, "staged_gifts", {
    ...tenant,
    ...money,
    id: quoted("awaiting"),
    donor_id: quoted("donorRecord"),
    intake_format: "'line_based'",
    legal_entity_id: quoted("entity"),
    status: "'needs_review'",
  });
  await insertRow(db, "staged_gift_allocations", {
    ...tenant,
    staged_gift_id: quoted("awaiting"),
    amount: `${GIFT_CENTS}`,
    intake_format: "'line_based'",
    legal_entity_id: quoted("entity"),
    fund_id: quoted("awaitingFund"),
    is_fee_cover: "false",
    is_initial: "false",
    line_number: "1",
  });
  await insertRow(db, "staged_gift_holds", {
    ...tenant,
    staged_gift_id: quoted("staged"),
    reason: "'large_gift'",
  });
  await insertRow(db, "posted_gifts", {
    ...tenant,
    ...money,
    id: quoted("posted"),
    donation_id: quoted("donation"),
    staged_gift_id: quoted("staged"),
    donor_id: quoted("donorRecord"),
    legal_entity_id: quoted("entity"),
    payment_account_binding_id: quoted("binding"),
    is_anonymous: "false",
    posting_kind: "'online_intake'",
    gift_date: "current_date",
    receipt_eligibility: "'eligible'",
    posted_by_mode: "'human'",
  });
  await insertRow(db, "posted_gift_lines", {
    ...tenant,
    ...money,
    posted_gift_id: quoted("posted"),
    legal_entity_id: quoted("entity"),
    line_number: "1",
    missionary_id: quoted("workerRecord"),
  });
}

async function seedCorrectedGift(db: pg.Client) {
  const gift = {
    tenant_id: quoted("organization"),
    legal_entity_id: quoted("entity"),
    currency: "'usd'",
  };

  await insertRow(db, "posted_gifts", {
    ...gift,
    id: quoted("corrected"),
    amount: `${GIFT_CENTS}`,
    donor_id: quoted("donorRecord"),
    is_anonymous: "false",
    posting_kind: "'manual'",
    gift_date: "current_date",
    receipt_eligibility: "'eligible'",
    posted_by_mode: "'human'",
  });
  await insertRow(db, "posted_gift_lines", {
    ...gift,
    id: quoted("correctedLine"),
    posted_gift_id: quoted("corrected"),
    amount: `${GIFT_CENTS}`,
    line_number: "1",
    missionary_id: quoted("workerRecord"),
  });
  await insertRow(db, "posted_gift_entries", {
    ...gift,
    posted_gift_id: quoted("corrected"),
    posted_gift_line_id: quoted("correctedLine"),
    entry_kind: "'refund_reversal'",
    amount_delta_cents: `-${GIFT_CENTS}`,
  });
  await insertRow(db, "posted_gift_successors", {
    tenant_id: quoted("organization"),
    posted_gift_id: quoted("corrected"),
    revision: "1",
    action: "'amount_correction'",
    command_digest: "sha256('al3552'::bytea)",
  });
}

async function seedReceipts(db: pg.Client) {
  const tenant = { tenant_id: quoted("organization") };
  await insertRow(db, "gift_receipt_facts", {
    ...tenant,
    id: quoted("facts"),
    posted_gift_id: quoted("posted"),
    legal_entity_id: quoted("entity"),
    donor_id: quoted("donorRecord"),
    donor_legal_name: `'${GIVER}'`,
    fact_reason: "'initial'",
    issuer_country_code: "'US'",
    currency: "'usd'",
    total_amount_cents: `${GIFT_CENTS}`,
    tax_deductible_amount_cents: `${GIFT_CENTS}`,
    lines_snapshot: `'${JSON.stringify([
      {
        line_number: 1,
        amount_cents: GIFT_CENTS,
        is_fee_cover: false,
        fund_id: null,
        missionary_id: ids.workerRecord,
        label: null,
      },
    ])}'::jsonb`,
  });
  await insertRow(db, "gift_receipt_files", {
    ...tenant,
    id: quoted("file"),
    facts_id: quoted("facts"),
    status: "'ready'",
    pending_reason: "null",
    sha256: "repeat('a', 64)",
    byte_size: "1200",
    rendered_at: "now()",
  });
  await db.query(
    `insert into storage.objects (bucket_id, name, metadata)
     select 'gift-files', storage_key, jsonb_build_object('size', byte_size)
       from public.gift_receipt_files where id = $1`,
    [ids.file],
  );
  await insertRow(db, "email_send_logs", {
    ...tenant,
    purpose: "'receipt'",
    source_kind: "'staged_gift'",
    source_id: quoted("staged"),
    staged_gift_id: quoted("staged"),
    recipient_kind: "'donor'",
    recipient_id: quoted("donorRecord"),
    consent: "'{}'::jsonb",
    request_digest: "repeat('a', 64)",
  });
  await insertRow(db, "communication_events", {
    ...tenant,
    id: quoted("message"),
    recipient_kind: "'party'",
    recipient_party_id: `(select party_id from public.donors where id = ${quoted("donorRecord")})`,
    direction: "'outbound'",
    channel: "'email'",
    kind: "'receipt'",
    status: "'delivered'",
    retention_class: "'official'",
    actor_kind: "'system'",
    idempotency_key: "'al561-reveal-receipt'",
  });
  await insertRow(db, "communication_event_relations", {
    ...tenant,
    event_id: quoted("message"),
    related_type: "'gift'",
    related_id: quoted("staged"),
  });
}

async function seedGiftHistory(db: pg.Client) {
  const about = {
    tenant_id: quoted("organization"),
    donation_id: quoted("legacyDonation"),
  };

  const surface = { source_surface: "'api'" };
  await insertRow(db, "contribution_adjustments", {
    ...about,
    ...surface,
    status: "'applied'",
    effective_values: `'{"amountCents":${GIFT_CENTS}}'::jsonb`,
  });
  await insertRow(db, "contribution_corrections", {
    ...about,
    ...surface,
    correction_type: "'metadata_update'",
    status: "'pending'",
  });
  await insertRow(db, "contribution_correction_requests", {
    ...about,
    ...surface,
    status: "'pending'",
  });
  await insertRow(db, "contribution_operation_audit_events", {
    ...about,
    ...surface,
  });
  await insertRow(db, "donation_crm_links", about);
  await insertRow(db, "gift_disputes", {
    ...about,
    provider_account_ref: "'acct_al3552'",
    dispute_id: "'dp_al3552'",
    amount_cents: `${GIFT_CENTS}`,
    gift_cents: `${GIFT_CENTS}`,
    currency: "'usd'",
    status: "'open'",
  });
  await insertRow(db, "donor_pledges", {
    tenant_id: quoted("organization"),
    id: quoted("pledge"),
    donor_id: quoted("donorRecord"),
    missionary_id: quoted("workerRecord"),
    amount: `${GIFT_CENTS}`,
  });
  await insertRow(db, "donor_activities", {
    tenant_id: quoted("organization"),
    id: quoted("activity"),
    donor_id: quoted("donorRecord"),
    amount: `${GIFT_CENTS}`,
  });
  await insertRow(db, "follower_requests", {
    tenant_id: quoted("organization"),
    donor_id: quoted("donorRecord"),
    ministry_assignment_id: quoted("workerRecord"),
  });
  await insertRow(db, "campaigns", {
    tenant_id: quoted("organization"),
    goal_amount: `${GIFT_CENTS}`,
  });
  await insertRow(db, "contribution_approval_policies", {
    tenant_id: quoted("organization"),
  });
}

async function seedRecurringGift(db: pg.Client) {
  const tenant = { tenant_id: quoted("organization") };
  const account = { provider_account_id: "'acct_al3552'", livemode: "false" };
  const group = { group_id: quoted("recurring") };
  const line = { line_id: quoted("recurringLine") };

  await insertRow(db, "recurring_groups", {
    ...tenant,
    ...account,
    id: quoted("recurring"),
    donor_id: quoted("donorRecord"),
    party_id: quoted("donorRecord"),
    legal_entity_id: quoted("entity"),
    binding_id: quoted("binding"),
    currency: "'usd'",
    cadence: "'monthly'",
    pm_class: "'card'",
    surface: "'website'",
    is_anonymous: "false",
    commitment_status: "'active'",
  });
  await insertRow(db, "recurring_lines", {
    ...tenant,
    ...group,
    id: quoted("recurringLine"),
    legal_entity_id: quoted("entity"),
    missionary_id: quoted("workerRecord"),
    status: "'active'",
  });
  await insertRow(db, "recurring_line_terms", {
    ...tenant,
    ...group,
    ...line,
    missionary_id: quoted("workerRecord"),
    amount_cents: `${GIFT_CENTS}`,
    by_kind: "'intake'",
  });
  await insertRow(db, "recurring_cohorts", {
    ...tenant,
    ...account,
    ...group,
    id: quoted("recurringCohort"),
    binding_id: quoted("binding"),
    ctrl_state: "'managed'",
  });
  await insertRow(db, "recurring_schedule_epochs", {
    ...tenant,
    cohort_id: quoted("recurringCohort"),
    cadence: "'monthly'",
    giving_tz: "'UTC'",
  });
  await insertRow(db, "recurring_execution_legs", {
    ...tenant,
    ...account,
    id: quoted("recurringLeg"),
    cohort_id: quoted("recurringCohort"),
    sub_id: "'sub_al3552'",
    is_current: "true",
  });
  await insertRow(db, "recurring_invoices", {
    ...tenant,
    ...account,
    ...group,
    leg_id: quoted("recurringLeg"),
    invoice_id: "'in_al3552'",
    paid_cents: `${GIFT_CENTS}`,
    currency: "'usd'",
    invoice_status: "'paid'",
    donation_id: quoted("donation"),
  });
}

async function seedMessages(db: pg.Client) {
  const tenant = { tenant_id: quoted("organization") };

  await insertRow(db, "audit_logs", {
    ...tenant,
    action: "'staged_gift_posted'",
    resource_id: quoted("staged"),
    details: `'{"amount":${GIFT_CENTS}}'::jsonb`,
  });
  await insertRow(db, "notification_queue", {
    ...tenant,
    donor_id: quoted("donorRecord"),
    payload: `'{"amount":${GIFT_CENTS}}'::jsonb`,
  });
  await insertRow(db, "support_message_attachments", {
    ...tenant,
    url: "'https://files.example.test/al3552.png'",
  });
  await insertRow(db, "posts", {
    ...tenant,
    id: quoted("update"),
    ministry_assignment_id: quoted("workerRecord"),
    author_user_id: quoted("worker"),
    review_state: "'submitted'",
    status: "'draft'",
    title: "'An update nobody has approved'",
    image_url: "'https://files.example.test/update.png'",
    media: `'[{"url":"https://files.example.test/update.png"}]'::jsonb`,
  });
  await db.query(
    "update public.profiles set avatar_url = 'https://files.example.test/me.png' where user_id = $1",
    [ids.donor],
  );
}

async function seedMedia(db: pg.Client) {
  const tenant = { tenant_id: quoted("organization") };

  for (const [asset, owner, purpose] of [
    ["image", "administrator", "null"],
    ["unattachedUpload", "worker", "null"],
    ["careImage", "careUploader", "'care-thread'"],
    ["careNoteImage", "careUploader", "'care-note'"],
    ["avatar", "donor", "null"],
  ] as const) {
    await insertRow(db, "media_assets", {
      ...tenant,
      id: quoted(asset),
      status: "'ready'",
      declared_mime_type: "'image/webp'",
      mime_type: "'image/webp'",
      content_hash: "repeat('b', 64)",
      master_key: `'${ids.organization}/${ids[asset]}/master.webp'`,
      byte_size: "8192",
      width: "512",
      height: "512",
      created_by: quoted(owner),
      care_purpose: purpose,
    });
  }

  await insertRow(db, "media_uses", {
    ...tenant,
    asset_id: quoted("avatar"),
    donor_avatar_donor_id: quoted("donorRecord"),
  });
  await insertRow(db, "media_uses", {
    ...tenant,
    asset_id: quoted("careImage"),
    care_activity_id: "gen_random_uuid()",
  });
  await insertRow(db, "media_uses", {
    ...tenant,
    asset_id: quoted("careNoteImage"),
    care_private_note_id: "gen_random_uuid()",
  });
  await insertRow(db, "donor_avatar_uploads", {
    ...tenant,
    asset_id: quoted("avatar"),
    donor_id: quoted("donorRecord"),
    user_id: quoted("donor"),
    is_current: "true",
    attached_at: "now()",
  });
  await insertRow(db, "ministry_media_uploads", {
    ...tenant,
    asset_id: quoted("unattachedUpload"),
    ministry_assignment_id: quoted("workerRecord"),
    created_by: quoted("worker"),
  });
  await insertRow(db, "ministry_profile_revisions", {
    ...tenant,
    ministry_assignment_id: quoted("workerRecord"),
    author_user_id: quoted("worker"),
    review_state: "'submitted'",
  });
  await insertRow(db, "assets", tenant);
  await insertRow(db, "pdf_template_artifacts", {
    ...tenant,
    kind: "'pdf'",
    storage_path: "'p'",
  });
  await insertRow(db, "eve_replay_artifacts", {
    ...tenant,
    id: quoted("replay"),
    owner_profile_id: `(select id from public.profiles where user_id = ${quoted("operator")})`,
    artifact_kind: "'replay'",
    storage_path: `'${ids.organization}/${ids.fund}/${ids.entity}.json'`,
  });
}

export async function seedPrivateRecords(db: pg.Client) {
  await seedPeople(db);
  await db.query("set local session_replication_role = replica");
  await seedParties(db);
  await seedGifts(db);
  await seedCorrectedGift(db);
  await seedReceipts(db);
  await seedGiftHistory(db);
  await seedRecurringGift(db);
  await seedMessages(db);
  await seedMedia(db);
  await db.query("set local session_replication_role = origin");
  await db.query(
    `insert into authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope)
     select m.tenant_id, m.id, 'all_legal_entities' from authz.memberships as m
      where m.tenant_id = $1 and m.role = 'staff'`,
    [ids.organization],
  );
  await db.query(
    "select private.rebuild_donor_giving($1, p_batch_size => 16)",
    [ids.organization],
  );
  await db.query(
    "select private.rebuild_giving_month($1, p_batch_size => 16)",
    [ids.organization],
  );
  await db.query("select private.record_crm_donor_giving($1)", [
    ids.organization,
  ]);
}
