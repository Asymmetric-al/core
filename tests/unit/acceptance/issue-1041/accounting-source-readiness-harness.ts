import { randomUUID } from "node:crypto";

import { Client } from "pg";

import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  attempt,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { oneEntityTenant } from "./accounting-doorway-harness";

export interface Scope {
  tenant: string;
  entity: string;
}

export const FAMILIES = {
  posted_contributions: {
    owner: "contributions",
    occurrences: ["posted_contribution"],
  },
  credit_adjustments: {
    owner: "donor_credit",
    occurrences: ["admitted_credit_adjustment"],
  },
  deposit_groups: {
    owner: "offline_giving",
    occurrences: ["frozen_deposit_group"],
  },
  expense_handoffs: {
    owner: "field_accounts",
    occurrences: [
      "cleared_organization_paid_expense",
      "approved_reimbursement_obligation",
      "evidence_qualified_reimbursement_payment",
      "phase21_d16.expense_advance_issuance@1",
      "phase21_d16.expense_advance_application_effect@1",
      "phase21_d16.cash_claimant_return@1",
      "phase21_d16.expense_advance_return@1",
      "phase21_d16.cause_linked_correction@1",
    ],
  },
} as const;

export type Family = keyof typeof FAMILIES;

export const FAMILY_NAMES = [
  "posted_contributions",
  "credit_adjustments",
  "deposit_groups",
  "expense_handoffs",
] as const satisfies readonly Family[];

const HOUR = 3_600_000;

export const hoursFromNow = (hours: number) =>
  new Date(Date.now() + hours * HOUR).toISOString();

export interface Declaration {
  expectedRevision?: number;
  enabled?: boolean;
  owner?: string;
  version?: number;
  attributed?: boolean;
  occurrences?: readonly string[];
  evidence?: string;
  provedAt?: string;
  validUntil?: string;
  reason?: string;
  by?: string;
}

const DECLARE =
  "SELECT private.record_accounting_source_readiness($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS r";

function declareArguments(
  { tenant, entity }: Scope,
  family: Family,
  given: Declaration,
) {
  return [
    tenant,
    entity,
    family,
    given.expectedRevision ?? 0,
    given.enabled ?? true,
    given.owner ?? FAMILIES[family].owner,
    given.version ?? 1,
    given.attributed ?? true,
    given.occurrences ?? FAMILIES[family].occurrences,
    given.evidence ?? "a".repeat(64),
    given.provedAt ?? hoursFromNow(-1),
    given.validUntil ?? hoursFromNow(1),
    given.reason ?? "contract_certified",
    given.by ?? "fixture.source_owner",
  ];
}

export async function tryDeclare(
  db: Client,
  scope: Scope,
  family: Family,
  given: Declaration = {},
  as: string | null = null,
) {
  await role(db, as);

  const answer = await attempt(
    db,
    DECLARE,
    declareArguments(scope, family, given),
  );

  await role(db, null);

  return answer;
}

export async function declare(
  db: Client,
  scope: Scope,
  family: Family,
  given: Declaration = {},
) {
  await role(db, null);

  return readCommand(
    (await db.query(DECLARE, declareArguments(scope, family, given))).rows[0],
  );
}

export interface Work {
  family: string | null;
  version?: number | null;
  occurrence?: string | null;
}

function occurrenceOf(family: string | null) {
  const known = FAMILY_NAMES.find((name) => name === family);

  return known ? FAMILIES[known].occurrences[0] : "posted_contribution";
}

export async function admissionOf(db: Client, scope: Scope, work: Work) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    scope.tenant,
  ]);
  await role(db, "tenant_guard");

  const { r } = readRow(
    (
      await db.query(
        "SELECT private.accounting_source_admission($1, $2, $3, $4, $5) AS r",
        [
          scope.tenant,
          scope.entity,
          work.family,
          work.version === undefined ? 1 : work.version,
          work.occurrence === undefined
            ? occurrenceOf(work.family)
            : work.occurrence,
        ],
      )
    ).rows[0],
  );

  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return readText(r);
}

export async function admissions(db: Client, scope: Scope) {
  const answers: Record<string, string> = {};

  for (const family of FAMILY_NAMES) {
    answers[family] = await admissionOf(db, scope, { family });
  }

  return answers;
}

export const allDarkBut = (given: Partial<Record<Family, string>> = {}) => ({
  posted_contributions: "not_recorded",
  credit_adjustments: "not_recorded",
  deposit_groups: "not_recorded",
  expense_handoffs: "not_recorded",
  ...given,
});

export async function trailOf(db: Client, { tenant, entity }: Scope) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT source_family, revision::int, environment, is_enabled, contract_version,
                evidence_sha256, change_reason, recorded_by
           FROM private.accounting_source_readiness_changes
          WHERE tenant_id = $1 AND legal_entity_id = $2
          ORDER BY source_family, revision`,
        [tenant, entity],
      )
    ).rows,
  );
}

export async function rowCounts(db: Client) {
  await role(db, null);

  const names = readRows(
    (
      await db.query(
        `SELECT format('%I.%I', schemaname, relname) AS name FROM pg_stat_user_tables
          WHERE schemaname IN ('public', 'private') ORDER BY 1`,
      )
    ).rows,
  ).map(({ name }) => readText(name));

  const { counts } = readRow(
    (
      await db.query(
        `SELECT jsonb_object_agg(name, n) AS counts FROM (${names
          .map((name) => `SELECT '${name}' AS name, count(*) AS n FROM ${name}`)
          .join(" UNION ALL ")}) AS c`,
      )
    ).rows[0],
  );

  return readRow(counts);
}

export async function seedTodaysRecords(db: Client, scope: Scope) {
  await role(db, null);
  const { tenant, entity } = scope;
  const party = randomUUID();
  const gift = randomUUID();
  await db.query(
    "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Fixture donor')",
    [party, tenant],
  );

  const donor = readRowId(
    (
      await db.query(
        "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Fixture donor') RETURNING id",
        [tenant, party],
      )
    ).rows[0],
  );

  await db.query(
    `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status)
     VALUES ($1, $2, 5000, 'usd', 'completed')`,
    [tenant, donor],
  );
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
     VALUES ($1, $2, $3, 'manual', $4, $5, 5000, 0, 'usd', '2026-03-15', 'eligible', 'human')`,
    [gift, tenant, `manual:${gift}`, donor, entity],
  );
  await db.query(
    `INSERT INTO public.gift_receipt_facts
       (tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, fact_reason,
        donor_legal_name, issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
        gift_date, total_amount_cents, tax_deductible_amount_cents, lines_snapshot)
     VALUES ($1, $2, $3, $4, 1, 'initial', 'Fixture donor', 'Quiet Org Inc.', 'US',
             '12-3456789', 'usd', '2026-03-15', 5000, 5000, '[{}]')`,
    [tenant, gift, entity, donor],
  );
  await db.query(
    `INSERT INTO public.giving_reconciliation_runs (tenant_id, run_type, status, finished_at)
     VALUES ($1, 'full', 'succeeded', now())`,
    [tenant],
  );
  await db.query(
    `INSERT INTO public.contribution_operation_batches (tenant_id, operation, status, total_count, finished_at)
     VALUES ($1, 'resend_receipts', 'complete', 1, now())`,
    [tenant],
  );

  const { n } = readRow(
    (
      await db.query(
        `SELECT ((SELECT count(*) FROM public.donations WHERE tenant_id = $1)
               + (SELECT count(*) FROM public.posted_gifts WHERE tenant_id = $1)
               + (SELECT count(*) FROM public.gift_receipt_facts WHERE tenant_id = $1)
               + (SELECT count(*) FROM public.giving_reconciliation_runs WHERE tenant_id = $1)
               + (SELECT count(*) FROM public.contribution_operation_batches WHERE tenant_id = $1))::int AS n`,
        [tenant],
      )
    ).rows[0],
  );

  return readInteger(n);
}

const TRAIL = "private.accounting_source_readiness_changes";

const TRIGGERS = [
  "accounting_source_readiness_no_mutate",
  "accounting_source_readiness_no_truncate",
];

export async function withCommittedReadyFamily(
  db: Client,
  family: Family,
  run: (sessions: {
    org: Awaited<ReturnType<typeof oneEntityTenant>>;
    s1: Client;
    s2: Client;
    pids: { s1: number; s2: number };
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);
  const org = await oneEntityTenant(db);
  await declare(db, org, family);

  try {
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({
      org,
      s1,
      s2,
      pids: { s1: await pidOf(s1), s2: await pidOf(s2) },
    });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
    await db.query("BEGIN");

    for (const trigger of TRIGGERS) {
      await db.query(`ALTER TABLE ${TRAIL} DISABLE TRIGGER ${trigger}`);
    }

    await db.query(`DELETE FROM ${TRAIL} WHERE tenant_id = $1`, [org.tenant]);

    for (const trigger of TRIGGERS) {
      await db.query(`ALTER TABLE ${TRAIL} ENABLE ALWAYS TRIGGER ${trigger}`);
    }

    await db.query("SET LOCAL session_replication_role = replica");

    for (const table of ["authz.memberships", "public.legal_entities"]) {
      await db.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [org.tenant]);
    }

    await db.query("DELETE FROM public.tenants WHERE id = $1", [org.tenant]);
    await db.query("DELETE FROM auth.users WHERE id = $1", [org.finance.user]);
    await db.query("COMMIT");
  }
}
