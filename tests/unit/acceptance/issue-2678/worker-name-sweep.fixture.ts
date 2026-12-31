import { randomUUID } from "node:crypto";

export const LEVELS = [
  "standard",
  "sensitive",
  "restricted",
  "high_risk",
] as const;

export type Level = (typeof LEVELS)[number];

export const ORGS = ["A", "B"] as const;

export type Org = (typeof ORGS)[number];

export const STAFF_ROLES = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
  "admin",
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

export const MASKED: readonly Level[] = ["restricted", "high_risk"];

const LEVEL_WORD: Record<Level, string> = {
  standard: "Std",
  sensitive: "Sen",
  restricted: "Res",
  high_risk: "Hir",
};

export const SWEEP_YEAR = 2025;

export type WorkerNames = {
  legal: string;
  staff: string;
  alias: string | null;
  loginFirst: string;
  loginLast: string;
  loginDisplay: string;
  designation: string;
  fund: string;
  publicName: string;
  masked: boolean;
};

export function workerNames(org: Org, level: Level): WorkerNames {
  const w = `${LEVEL_WORD[level]}${org}`;
  const alias = level === "standard" ? null : `Alias${w}`;
  const staff = `Staffname${w}`;

  return {
    legal: `Legalgiven${w} Legalfamily${w}`,
    staff,
    alias,
    loginFirst: `Loginfirst${w}`,
    loginLast: `Loginlast${w}`,
    loginDisplay: `Logindisplay${w}`,
    designation: `Designation${w}`,
    fund: `Fundproject${w} ${staff}`,
    publicName: alias ?? staff,
    masked: MASKED.includes(level),
  };
}

export function organizationFundName(org: Org) {
  return `Fundgeneral${org}`;
}

export function words(...names: (string | null)[]) {
  return names.flatMap((name) => (name ? name.split(" ") : []));
}

export function maskedWords(n: WorkerNames) {
  return words(
    n.legal,
    n.staff,
    n.loginFirst,
    n.loginLast,
    n.loginDisplay,
    n.designation,
    n.fund,
  );
}

export function loginWords(n: WorkerNames) {
  return words(n.loginFirst, n.loginLast, n.loginDisplay);
}

export function everyWord(n: WorkerNames) {
  return words(
    n.legal,
    n.staff,
    n.alias,
    n.loginFirst,
    n.loginLast,
    n.loginDisplay,
    n.designation,
    n.fund,
  );
}

export type WorkerIds = {
  user: string;
  membership: string;
  party: string;
  worker: string;
  fund: string;
  post: string;
  legacyGift: string;
  fundGift: string;
  pledge: string;
  fundPledge: string;
  postedGift: string;
  postedLine: string;
  postedFundGift: string;
  postedFundLine: string;
  recurringLine: string;
  recurringFundLine: string;
};

export type OrgIds = {
  tenant: string;
  entity: string;
  intent: string;
  account: string;
  binding: string;
  donorUser: string;
  donorMembership: string;
  donorParty: string;
  donor: string;
  staff: Record<StaffRole, { user: string; membership: string }>;
  stagedDonation: string;
  group: string;
  cohort: string;
  leg: string;
  organizationFund: string;
  recurringOrganizationLine: string;
  supportAssignment: string;
  workers: Record<Level, WorkerIds>;
};

export type SweepIds = Record<Org, OrgIds>;

function workerIds(): WorkerIds {
  return {
    user: randomUUID(),
    membership: randomUUID(),
    party: randomUUID(),
    worker: randomUUID(),
    fund: randomUUID(),
    post: randomUUID(),
    legacyGift: randomUUID(),
    fundGift: randomUUID(),
    pledge: randomUUID(),
    fundPledge: randomUUID(),
    postedGift: randomUUID(),
    postedLine: randomUUID(),
    postedFundGift: randomUUID(),
    postedFundLine: randomUUID(),
    recurringLine: randomUUID(),
    recurringFundLine: randomUUID(),
  };
}

function staffIds() {
  return { user: randomUUID(), membership: randomUUID() };
}

function orgIds(): OrgIds {
  return {
    tenant: randomUUID(),
    entity: randomUUID(),
    intent: randomUUID(),
    account: `acct_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    binding: randomUUID(),
    donorUser: randomUUID(),
    donorMembership: randomUUID(),
    donorParty: randomUUID(),
    donor: randomUUID(),
    staff: {
      finance: staffIds(),
      mobilizer: staffIds(),
      development: staffIds(),
      hr: staffIds(),
      member_care: staffIds(),
      admin: staffIds(),
    },
    stagedDonation: randomUUID(),
    group: randomUUID(),
    cohort: randomUUID(),
    leg: randomUUID(),
    organizationFund: randomUUID(),
    recurringOrganizationLine: randomUUID(),
    supportAssignment: randomUUID(),
    workers: {
      standard: workerIds(),
      sensitive: workerIds(),
      restricted: workerIds(),
      high_risk: workerIds(),
    },
  };
}

export function sweepIds(): SweepIds {
  return { A: orgIds(), B: orgIds() };
}

const q = (value: string) => `'${value.replaceAll("'", "''")}'`;

function orgSql(org: Org, o: OrgIds) {
  const staffUsers = STAFF_ROLES.map((r) => o.staff[r].user);
  const workerUsers = LEVELS.map((l) => o.workers[l].user);
  const users = [o.donorUser, ...staffUsers, ...workerUsers];

  const day = (n: number) =>
    q(`${SWEEP_YEAR}-03-${String(n).padStart(2, "0")}`);

  const statements: string[] = [
    `insert into public.tenants (id, name, slug) values (${q(o.tenant)}, 'sweep ${org}', 'sweep-' || ${q(o.tenant)})`,
    `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values (${q(o.entity)}, ${q(o.tenant)}, 'Sweep ${org}', 'US', 'usd', 'Sweep ${org} Inc.')`,
    `insert into public.payment_onboarding_intents (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id, provider_account_id, confirmed_at, confirmed_by_event)
       values (${q(o.intent)}, ${q(o.tenant)}, ${q(o.entity)}, false, 1, 'confirmed', 'sweep fixture', gen_random_uuid(), gen_random_uuid(), ${q(o.account)}, now(), 'evt_sweep')`,
    `insert into public.payment_provider_accounts (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
       values (${q(o.tenant)}, ${q(o.entity)}, ${q(o.account)}, false, ${q(o.intent)}, now())`,
    `insert into public.payment_account_bindings (id, tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, onboarding_intent_id, activated_at)
       values (${q(o.binding)}, ${q(o.tenant)}, ${q(o.entity)}, 1, 'active', ${q(o.account)}, false, ${q(o.intent)}, now())`,
    `insert into auth.users (id, email, email_confirmed_at) select u, 'sweep-' || u || '@example.test', now() from unnest(array[${users.map(q).join(", ")}]::uuid[]) u`,
    `delete from authz.memberships where user_id = any(array[${users.map(q).join(", ")}]::uuid[])`,
    `update public.profiles set first_name = 'Giver', last_name = 'Sweep${org}', full_name = 'Giver Sweep${org}', display_name = 'Giver Sweep${org}' where id = ${q(o.donorUser)}`,
    `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) values
       (${q(o.donorMembership)}, ${q(o.donorUser)}, ${q(o.tenant)}, 'donor', null, true, false),
       ${STAFF_ROLES.map(
         (r) =>
           `(${q(o.staff[r].membership)}, ${q(o.staff[r].user)}, ${q(o.tenant)}, 'staff', '${r === "admin" ? "development" : r}', true, ${r === "admin"})`,
       ).join(",\n       ")},
       ${LEVELS.map(
         (l) =>
           `(${q(o.workers[l].membership)}, ${q(o.workers[l].user)}, ${q(o.tenant)}, 'missionary', null, true, false)`,
       ).join(",\n       ")}`,
    `insert into public.parties (id, tenant_id, display_name) values (${q(o.donorParty)}, ${q(o.tenant)}, 'Giver Sweep${org}')`,
    `insert into public.donors (id, tenant_id, party_id, name, email) values (${q(o.donor)}, ${q(o.tenant)}, ${q(o.donorParty)}, 'Giver Sweep${org}', 'sweep-donor-' || ${q(o.donor)} || '@example.test')`,
    `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values (${q(o.tenant)}, ${q(o.donorUser)}, ${q(o.donorParty)}, 'profile_backfill')`,
    `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, is_active) values (${q(o.organizationFund)}, ${q(o.tenant)}, ${q(o.entity)}, ${q(organizationFundName(org))}, 'organization', 'listed', true)`,
  ];

  LEVELS.forEach((level, i) => {
    const w = o.workers[level];
    const n = workerNames(org, level);

    statements.push(
      `update public.profiles set first_name = ${q(n.loginFirst)}, last_name = ${q(n.loginLast)}, full_name = ${q(`${n.loginFirst} ${n.loginLast}`)}, display_name = ${q(n.loginDisplay)} where id = ${q(w.user)}`,
      `insert into public.parties (id, tenant_id, display_name) values (${q(w.party)}, ${q(o.tenant)}, ${q(n.staff)})`,
      `insert into private.party_restricted (party_id, tenant_id, legal_name) values (${q(w.party)}, ${q(o.tenant)}, ${q(n.legal)})`,
      `update public.parties set security_level = '${level}', security_level_source = '${level === "restricted" ? "unreviewed_default" : "manual"}', public_alias = ${n.alias ? q(n.alias) : "null"} where id = ${q(w.party)}`,
      `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id, created_at) values (${q(w.worker)}, ${q(o.tenant)}, ${q(w.party)}, ${q(o.entity)}, now() - interval '${10 - i} minutes')`,
      `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values (${q(o.tenant)}, ${q(w.user)}, ${q(w.party)}, 'invitation')`,
      `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility, is_active) values (${q(w.fund)}, ${q(o.tenant)}, ${q(o.entity)}, ${q(n.fund)}, 'missionary', ${q(w.worker)}, 'listed', true)`,
      `insert into public.posts (id, tenant_id, ministry_assignment_id, author_user_id, content, visibility, status) values (${q(w.post)}, ${q(o.tenant)}, ${q(w.worker)}, ${q(w.user)}, 'Sweep update', 'public', 'published')`,
      `update public.posts set review_state = 'approved' where id = ${q(w.post)}`,
      `insert into public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, author_profile_id) values (${q(o.tenant)}, 'Sweep note', 'Sweep note', 'standard', ${q(o.donor)}, 'donor_profile', ${q(w.user)})`,
      `insert into public.donations (id, tenant_id, donor_id, missionary_id, amount, status, gift_date) values (${q(w.legacyGift)}, ${q(o.tenant)}, ${q(o.donor)}, ${q(w.worker)}, ${101 + i}, 'completed', ${day(2 + i)})`,
      `insert into public.donations (id, tenant_id, donor_id, fund_id, amount, status, gift_date) values (${q(w.fundGift)}, ${q(o.tenant)}, ${q(o.donor)}, ${q(w.fund)}, ${201 + i}, 'completed', ${day(10 + i)})`,
      `insert into public.donor_pledges (id, tenant_id, donor_id, missionary_id, amount) values (${q(w.pledge)}, ${q(o.tenant)}, ${q(o.donor)}, ${q(w.worker)}, ${11 + i})`,
      `insert into public.donor_pledges (id, tenant_id, donor_id, fund_id, amount) values (${q(w.fundPledge)}, ${q(o.tenant)}, ${q(o.donor)}, ${q(w.fund)}, ${21 + i})`,
      `insert into public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
         values (${q(w.postedGift)}, ${q(o.tenant)}, ${q(w.postedGift)}, 'manual', ${q(o.donor)}, ${q(o.entity)}, ${301 + i}, 'usd', ${day(20 + i)}, 'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human')`,
      `insert into public.posted_gift_lines (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, missionary_id, amount, is_fee_cover)
         values (${q(w.postedLine)}, ${q(o.tenant)}, ${q(w.postedGift)}, ${q(o.entity)}, 'usd', 1, ${q(w.worker)}, ${301 + i}, false)`,
      `insert into public.posted_gift_successors (tenant_id, posted_gift_id, revision, command_id, command_digest, action, posted_gift_line_id, designation, reason, actor_user_id, actor_assignment_id)
         values (${q(o.tenant)}, ${q(w.postedGift)}, 1, gen_random_uuid(), sha256(${q(w.postedGift)}::bytea), 'designation_correction', ${q(w.postedLine)}, ${q(n.designation)}, 'sweep fixture', ${q(o.staff.finance.user)}, ${q(o.staff.finance.membership)})`,
      `insert into public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
         values (${q(w.postedFundGift)}, ${q(o.tenant)}, ${q(w.postedFundGift)}, 'manual', ${q(o.donor)}, ${q(o.entity)}, ${401 + i}, 'usd', ${day(24 + i)}, 'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human')`,
      `insert into public.posted_gift_lines (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount, is_fee_cover)
         values (${q(w.postedFundLine)}, ${q(o.tenant)}, ${q(w.postedFundGift)}, ${q(o.entity)}, 'usd', 1, ${q(w.fund)}, ${401 + i}, false)`,
    );
  });

  return statements;
}

export function sweepFixtureSql(ids: SweepIds) {
  return ORGS.flatMap((org) => orgSql(org, ids[org])).join(";\n");
}

export function booksSql(o: OrgIds) {
  const finance = o.staff.finance;

  return [
    `insert into public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
     values (${q(o.tenant)}, ${q(o.entity)}, gen_random_uuid(), ${q(finance.user)}, ${q(finance.membership)})`,
    `insert into private.accounting_native_preparations (tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date, content, content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id)
     values (${q(o.tenant)}, ${q(o.entity)}, 1, 1, '${SWEEP_YEAR}-01-01', '{}', encode(sha256(convert_to('{}', 'UTF8')), 'hex'), now(), ${q(finance.user)}, ${q(finance.membership)}, gen_random_uuid())`,
  ];
}

export function supportSql(o: OrgIds) {
  const by = `gen_random_uuid(), now(), ${q(o.staff.finance.user)}, ${q(o.staff.finance.membership)}`;

  return [
    `insert into private.field_support_assignments (id, tenant_id, legal_entity_id, label, command_id, created_at, created_by, created_by_assignment_id)
       values (${q(o.supportAssignment)}, ${q(o.tenant)}, ${q(o.entity)}, 'Sweep support', ${by})`,
    ...LEVELS.map(
      (level) =>
        `insert into private.field_support_participants (tenant_id, legal_entity_id, support_assignment_id, party_id, starts_at, command_id, recorded_at, recorded_by, recorded_by_assignment_id)
           values (${q(o.tenant)}, ${q(o.entity)}, ${q(o.supportAssignment)}, ${q(o.workers[level].party)}, now(), ${by})`,
    ),
    ...LEVELS.map(
      (level) =>
        `insert into authz.assignment_support_grants (tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by)
           values (${q(o.tenant)}, ${q(o.workers[level].membership)}, ${q(o.entity)}, ${q(o.supportAssignment)}, now(), ${q(o.staff.finance.user)})`,
    ),
  ];
}

function workerAndFundTargets(o: OrgIds) {
  const workers = LEVELS.map((l) => o.workers[l]);

  return [
    ...workers.map((w) => ({ worker: q(w.worker), fund: "null" })),
    ...workers.map((w) => ({ worker: "null", fund: q(w.fund) })),
  ];
}

export function intakeSql(o: OrgIds) {
  const targets = workerAndFundTargets(o);

  return [
    `insert into public.donations (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode, amount, currency, is_anonymous)
       values (${q(o.stagedDonation)}, ${q(o.tenant)}, ${q(o.entity)}, ${q(o.binding)}, ${q(o.account)}, false, ${targets.length * 100}, 'usd', false)`,
    ...targets.map(
      ({ worker, fund }, i) =>
        `insert into public.donation_intake_lines (tenant_id, donation_id, legal_entity_id, line_number, missionary_id, fund_id, is_fee_cover, amount)
           values (${q(o.tenant)}, ${q(o.stagedDonation)}, ${q(o.entity)}, ${i + 1}, ${worker}, ${fund}, false, 100)`,
    ),
    `insert into public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency, legal_entity_id, status)
       values (${q(o.tenant)}, ${q(o.stagedDonation)}, ${q(o.donor)}, ${targets.length * 100}, 'usd', ${q(o.entity)}, 'received')`,
    ...targets.map(
      ({ worker, fund }, i) =>
        `insert into public.staged_gift_allocations (tenant_id, staged_gift_id, missionary_id, fund_id, amount, legal_entity_id, line_number, is_fee_cover)
           select ${q(o.tenant)}, g.id, ${worker}, ${fund}, 100, ${q(o.entity)}, ${i + 1}, false from public.staged_gifts g where g.donation_id = ${q(o.stagedDonation)}`,
    ),
    `update public.donations set status = 'processing' where id = ${q(o.stagedDonation)}`,
  ];
}

export function recurringSql(o: OrgIds) {
  const workers = LEVELS.map((l) => o.workers[l]);

  const lines = [
    ...workerAndFundTargets(o),
    { worker: "null", fund: q(o.organizationFund) },
  ];

  const lineIds = [
    ...workers.map((w) => w.recurringLine),
    ...workers.map((w) => w.recurringFundLine),
    o.recurringOrganizationLine,
  ].map(q);

  return [
    `insert into public.recurring_groups (tenant_id, id, party_id, donor_id, legal_entity_id, binding_id, provider_account_id, livemode, currency, cadence, cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest, needs_proof, commitment_status, commitment_revision)
       values (${q(o.tenant)}, ${q(o.group)}, ${q(o.donorParty)}, ${q(o.donor)}, ${q(o.entity)}, ${q(o.binding)}, ${q(o.account)}, false, 'usd', 'monthly', false, 'card', false, 'website', ${q(o.group)}, 'digest', false, 'active', 1)`,
    `insert into public.recurring_cohorts (tenant_id, id, group_id, binding_id, provider_account_id, livemode, customer_id, ctrl_state, cohort_rev)
       values (${q(o.tenant)}, ${q(o.cohort)}, ${q(o.group)}, ${q(o.binding)}, ${q(o.account)}, false, 'cus_Sweep', 'managed', 1)`,
    `insert into public.recurring_schedule_epochs (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
       values (${q(o.tenant)}, ${q(o.cohort)}, 1, 'monthly', 'UTC', date '${SWEEP_YEAR}-03-05', 5, date '${SWEEP_YEAR}-03-05')`,
    `insert into public.recurring_execution_legs (tenant_id, id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id, is_current)
       values (${q(o.tenant)}, ${q(o.leg)}, ${q(o.cohort)}, 1, 1, ${q(o.account)}, false, 'sub_Sweep', true)`,
    `insert into public.recurring_invoices (tenant_id, group_id, leg_id, provider_account_id, livemode, invoice_id, due_cents, paid_cents, currency, invoice_status, donation_id)
       values (${q(o.tenant)}, ${q(o.group)}, ${q(o.leg)}, ${q(o.account)}, false, ${q(`in_${o.group.replaceAll("-", "")}`)}, 500, 500, 'usd', 'paid', ${q(o.stagedDonation)})`,
    ...lines.flatMap(({ worker, fund }, i) => [
      `insert into public.recurring_lines (tenant_id, id, group_id, legal_entity_id, line_num, missionary_id, fund_id, is_fee_cover, status)
         values (${q(o.tenant)}, ${lineIds[i]}, ${q(o.group)}, ${q(o.entity)}, ${i + 1}, ${worker}, ${fund}, false, 'active')`,
      `insert into public.recurring_line_terms (tenant_id, group_id, line_id, term_rev, version_num, missionary_id, fund_id, is_fee_cover, amount_cents, effective_date, by_kind)
         values (${q(o.tenant)}, ${q(o.group)}, ${lineIds[i]}, 1, 1, ${worker}, ${fund}, false, ${500 + i}, date '${SWEEP_YEAR}-03-05', 'intake')`,
    ]),
  ];
}

export function commentSql(o: OrgIds) {
  const post = o.workers.standard.post;

  return LEVELS.map(
    (l) =>
      `insert into public.post_comments (post_id, user_id, content) values (${q(post)}, ${q(o.workers[l].user)}, 'Sweep comment')`,
  );
}

export function supportAgentSql(org: Org, o: OrgIds) {
  return LEVELS.map((level) => {
    const user = q(o.workers[level].user);
    const { loginDisplay } = workerNames(org, level);

    return `insert into public.support_agents (tenant_id, id, user_id, name, email, avatar_url) values (${q(o.tenant)}, 'agent-' || ${user}, ${user}, ${q(loginDisplay)}, ${q(`${loginDisplay}@example.test`)}, ${q(`https://example.test/${loginDisplay}.png`)})`;
  });
}

export const CORRECTIONS = [
  "designation_correction",
  "fund_correction",
] as const;

export type CorrectionAction = (typeof CORRECTIONS)[number];

export function correctionSql(
  o: OrgIds,
  level: Level,
  gift: string,
  line: string,
) {
  const w = o.workers[level];
  const day = q(`${SWEEP_YEAR}-03-28`);

  return [
    `insert into public.contribution_approval_policies (tenant_id, ownership_mode) values (${q(o.tenant)}, 'no_approval_required')`,
    `insert into public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount, currency, gift_date, receipt_eligibility, posted_by_mode)
       values (${q(gift)}, ${q(o.tenant)}, ${q(gift)}, 'manual', ${q(o.donor)}, ${q(o.entity)}, 400, 'usd', ${day}, 'eligible', 'human')`,
    `insert into public.posted_gift_lines (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, missionary_id, amount, is_fee_cover)
       values (${q(line)}, ${q(o.tenant)}, ${q(gift)}, ${q(o.entity)}, 'usd', 1, ${q(w.worker)}, 400, false)`,
    `insert into public.gift_receipt_facts (tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, fact_reason, donor_legal_name, issuer_legal_name, issuer_country_code, issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents, lines_snapshot)
       values (${q(o.tenant)}, ${q(gift)}, ${q(o.entity)}, ${q(o.donor)}, 1, 'initial', 'Giver Sweep', 'Sweep Inc.', 'US', 'sweep', 'usd', ${day}, 400, 400,
         jsonb_build_array(jsonb_build_object('line_number', 1, 'amount_cents', 400, 'missionary_id', ${q(w.worker)}::uuid, 'is_fee_cover', false, 'label', 'Sweep initial label')))`,
  ];
}
