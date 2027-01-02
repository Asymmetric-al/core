import { createHash, randomInt, randomUUID } from "node:crypto";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  giftIntake,
  giftOf,
  pay,
  person,
  refusal,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Row, Side } from "../issue-2681/wp8a-rest1-harness";
import { insertPostedGift } from "./harness";

import type pg from "pg";

type Column = {
  table: string;
  column: string;
  type: string;
  label: string | null;
  checks: string[] | null;
  parent: string | null;
  parent_column: string | null;
  required: boolean;
};

type Person = { user: string; assignment: string };

export type Organization = {
  side: Side;
  marker: string;
  cents: number;
  year: number;
  staff: Person;
  operator: Person;
  finance: Person;
  donor: Person;
  missionary: Person;
  rows: Map<string, Row>;
  unfilled: string[];
};

const importPlan = JSON.stringify({ schemaVersion: 2, rowCount: 1 });

const WITH_THE_ACTIVE_LAUNCH = "Zephyrine";
const CHECK_IN_DAYS = 90;

const CYCLE_IS_PROVED = [
  ["private.field_account_closes", "field_account_closes_proved"],
  ["private.field_account_close_lines", "field_account_close_lines_sealed"],
  ["private.field_account_close_items", "field_account_close_items_sealed"],
  [
    "private.field_account_assessment_determinations",
    "field_account_assessment_determinations_sealed",
  ],
] as const;

const CLAIM_AMOUNTS_AGREE = [
  "expense_claim_versions_items",
  "expense_claim_items_add_up",
  "reimbursement_packages_match",
  "reimbursement_package_items_match",
  "reimbursement_execution_claims_match",
  "external_payment_occurrences_match",
  "reimbursement_payment_coverage_match",
]
  .map((check) => `private.${check}`)
  .join(", ");

const hexDigest = () => `${randomUUID()}${randomUUID()}`.replaceAll("-", "");

const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000);

const runEvidence = {
  retention_class: "run_evidence",
  environment: "preview",
};

const guideText = ({ marker }: Organization) => ({
  title: `${marker} guide`,
  introduction: `${marker} welcome`,
  suggestions: [{ heading: "Begin", advice: "Introduce yourself" }],
});

const resourceText = ({ marker }: Organization) => ({
  title: `${marker} resource`,
  description: `${marker} when to use it`,
  link: "https://help.example.org/letters",
  category: "Fundraising",
  language: "English",
  format: "Web page",
  size: "",
  audience: ["missionaries"],
});

const sortsFirst = () => `00000000${randomUUID().slice(8)}`;

const homeHost = ({ marker }: Organization) =>
  `giving-${marker.toLowerCase()}.example.org`;

const fromNowFor = (minutes: number) => {
  const from = minutesFromNow(0);

  return { from, until: new Date(from.getTime() + minutes * 60_000) };
};

const dayFromNow = () => {
  const { from, until } = fromNowFor(24 * 60);

  return { started_at: from, expires_at: until };
};

const adjustedGift = (rows: Map<string, Row>) => ({
  posted_gift_id: rows.get("adjusted gift")?.id,
  posted_gift_line_id: rows.get("adjusted gift line")?.id,
});

const everyDomainProof = () =>
  Object.fromEntries(
    [
      "control_proved_at",
      "attached_at",
      "routing_proved_at",
      "https_proved_at",
      "sign_in_ready_at",
      "activation_proved_at",
    ].map((step) => [step, minutesFromNow(0)]),
  );

async function readTenantTables(db: pg.Client) {
  const { rows } = await db.query<Column>(
    `SELECT n.nspname || '.' || c.relname AS table,
            a.attname::text AS column,
            pg_catalog.format_type(a.atttypid, NULL) AS type,
            (SELECT e.enumlabel::text FROM pg_catalog.pg_enum AS e
              WHERE e.enumtypid = a.atttypid ORDER BY e.enumsortorder LIMIT 1) AS label,
            (SELECT pg_catalog.array_agg(pg_catalog.pg_get_constraintdef(k.oid) ORDER BY k.conname)
               FROM pg_catalog.pg_constraint AS k
              WHERE k.conrelid = c.oid AND k.contype = 'c' AND a.attnum = ANY (k.conkey)) AS checks,
            fk.parent, fk.parent_column,
            a.attnotnull AND d.oid IS NULL AND a.attidentity = '' AND a.attgenerated = '' AS required
       FROM pg_catalog.pg_class AS c
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_attribute AS a
         ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       LEFT JOIN pg_catalog.pg_attrdef AS d ON d.adrelid = c.oid AND d.adnum = a.attnum
       LEFT JOIN LATERAL (
         SELECT pn.nspname || '.' || p.relname AS parent, pa.attname::text AS parent_column
           FROM pg_catalog.pg_constraint AS k
           JOIN pg_catalog.pg_class AS p ON p.oid = k.confrelid
           JOIN pg_catalog.pg_namespace AS pn ON pn.oid = p.relnamespace
           JOIN pg_catalog.pg_attribute AS pa
             ON pa.attrelid = p.oid
            AND pa.attnum = k.confkey[pg_catalog.array_position(k.conkey, a.attnum)]
          WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey)
            AND a.attname <> 'tenant_id'
          ORDER BY pg_catalog.cardinality(k.conkey) DESC, k.conname
          LIMIT 1
       ) AS fk ON true
      WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND EXISTS (SELECT FROM pg_catalog.pg_attribute AS t
                     WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped)
      ORDER BY 1, a.attnum`,
  );

  const tables = new Map<string, Column[]>();

  for (const row of rows) {
    tables.set(row.table, [...(tables.get(row.table) ?? []), row]);
  }

  return tables;
}

export type TenantTables = Awaited<ReturnType<typeof readTenantTables>>;

function textAllowedBy(column: Column) {
  for (const check of column.checks ?? []) {
    const [, option] =
      new RegExp(
        `\\(\\(?${column.column}\\)?(?:::text)? = (?:ANY \\(\\(?ARRAY\\[)?'([^']+)'`,
      ).exec(check) ?? [];

    const [, prefix] = /'\^([a-z]+_)\[A-Za-z0-9\]\+\$'/.exec(check) ?? [];

    if (option !== undefined) {
      return option;
    }

    if (prefix !== undefined) {
      return `${prefix}${randomUUID().replaceAll("-", "")}`;
    }

    if (check.includes("{64}")) {
      return hexDigest();
    }
  }

  return null;
}

function placeholder(column: Column, organization: Organization) {
  const { rows, marker } = organization;

  const inherited =
    rows.get(column.parent ?? "")?.[column.parent_column ?? ""] ?? null;

  if (inherited !== null) {
    return inherited;
  }

  if (column.label !== null) {
    return column.label;
  }

  if (column.type.endsWith("[]")) {
    return "{}";
  }

  if (column.type === "uuid" || column.column === "id") {
    return randomUUID();
  }

  if (column.column.endsWith("_tz")) {
    return "UTC";
  }

  if (column.type === "text" || column.type.startsWith("character")) {
    const named = column.column.includes("email")
      ? `${marker.toLowerCase()}@example.test`
      : `${marker} ${column.column}`;

    return (
      textAllowedBy(column) ?? (column.column === "currency" ? "usd" : named)
    );
  }

  if (column.type.startsWith("timestamp") || column.type === "date") {
    return minutesFromNow(/expires|deadline|until/.test(column.column) ? 5 : 0);
  }

  if (column.type.startsWith("json")) {
    return "{}";
  }

  if (column.type === "bytea") {
    return Buffer.from(hexDigest(), "hex");
  }

  return column.type === "boolean" ? false : 1;
}

async function uploadFile(
  db: pg.Client,
  { rows, side }: Organization,
  name: string,
) {
  const file = readText(rows.get(name)?.id);

  await db.query(
    "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, 'private-files', $2)",
    [randomUUID(), `${side.tenant}/${file}`],
  );
  await db.query(
    `UPDATE private.stored_files
        SET status = 'checked', sha256 = $2,
            object_generation = private.stored_object_generation(tenant_id, id)
      WHERE id = $1`,
    [file, "a".repeat(64)],
  );
}

async function readImportFile(
  db: pg.Client,
  { rows, staff: reader }: Organization,
) {
  const file = readText(rows.get("read import file")?.id);

  await db.query(
    `UPDATE public.imports_migration_uploads
        SET state = 'waiting', file_name = NULL, file_sha256 = $2, generation = '1',
            finished_at = now(), read_revision = 1, read_for = $3, read_actor_id = $3,
            read_assignment_id = $4, retention_class = 'import_file'
      WHERE id = $1`,
    [file, hexDigest(), reader.user, reader.assignment],
  );
  await db.query(
    `UPDATE public.imports_migration_uploads
        SET state = 'clean', separator = ',', text_encoding = 'utf-8', row_count = 1,
            column_ends = '[1]', header_reads = '[{"row": 1, "columns": []}]'
      WHERE id = $1`,
    [file],
  );
  await db.query(
    `UPDATE public.imports_migration_imports
        SET status = 'checking_file', revision = 2, file_id = $2, file_name = 'people.csv',
            file_type = 'csv', file_bytes = 0
      WHERE id = $1`,
    [rows.get("import with a read file")?.id, file],
  );
}

async function insertRow(
  db: pg.Client,
  tables: TenantTables,
  organization: Organization,
  table: string,
  values: Row = {},
  name = table,
) {
  const columns = tables.get(table) ?? [];

  const row: Row = {
    ...Object.fromEntries(
      columns
        .filter((column) => column.required && !(column.column in values))
        .map((column) => [column.column, placeholder(column, organization)]),
    ),
    ...values,
    tenant_id: organization.side.tenant,
  };

  const names = Object.keys(row);

  const inserted = await attempt(
    db,
    `INSERT INTO ${table} AS inserted (${names.map((column) => `"${column}"`).join(", ")})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(", ")})
     RETURNING to_jsonb(inserted) AS row`,
    Object.values(row).map((value) =>
      isRecord(value) && !Buffer.isBuffer(value)
        ? JSON.stringify(value)
        : value,
    ),
  );

  if (inserted.ok) {
    organization.rows.set(name, readRow(readRow(inserted.rows[0]).row));
  }

  return inserted;
}

const image = ({ marker }: Organization): Row => ({
  status: "ready",
  mime_type: "image/png",
  content_hash: hexDigest(),
  master_key: `${marker.toLowerCase()}/${hexDigest()}`,
  byte_size: 1024,
  width: 10,
  height: 10,
});

const openingAtZero = (rows: Organization["rows"]): Row => {
  const { id, legal_entity_id, currency } =
    rows.get("private.field_accounts") ?? {};

  const content = JSON.stringify({
    positions: [{ fieldAccountId: id, positionMinor: "0" }],
  });

  return {
    legal_entity_id,
    currency,
    version: 1,
    state: "prepared",
    basis: "no_prior_position",
    through_date: "2025-12-31",
    time_zone: "America/New_York",
    boundary_at: "2026-01-01T05:00:00Z",
    content,
    manifest_sha256: createHash("sha256").update(content).digest("hex"),
  };
};

const packageOf = (rows: Organization["rows"], owed: Row | undefined): Row => {
  const content =
    owed &&
    `{"schema_version":1,"legal_entity_id":"${readText(owed.legal_entity_id)}","currency":"${readText(owed.currency)}","items":[{"obligation_id":"${readText(owed.id)}","payee_id":"${readText(rows.get("private.expense_claims")?.claimant_party_id)}","amount_minor":${Number(owed.amount_minor)}}]}`;

  return {
    legal_entity_id: owed?.legal_entity_id,
    currency: owed?.currency,
    content,
    content_sha256:
      content && createHash("sha256").update(content).digest("hex"),
  };
};

const importStaging = (rows: Organization["rows"]) => ({
  environment: "preview",
  import_id: rows.get("public.imports_migration_imports")?.id,
  retention_class: "run_staging",
});

const ministryHold = () => ({
  ...runEvidence,
  scope: "ministry",
  import_id: null,
  reason_code: "audit",
  review_on: "2100-01-01",
  placed_as: "member",
});

const missingGiftFound = ({ rows }: Organization): Row => ({
  case_id: rows.get("private.field_account_integrity_cases")?.id,
  codes: ["gift_missing"],
  fence: "1:1:",
});

const sentFile = (
  { rows, staff: starter }: Organization,
  name: string,
): Row => ({
  ...importStaging(rows),
  import_id: rows.get(name)?.id,
  origin_import_id: rows.get(name)?.id,
  import_revision: 1,
  started_by: starter.user,
  state: "receiving",
  file_name: "people.csv",
  file_type: "csv",
  file_bytes: 0,
  received_bytes: 0,
  profile_id: "staff-import",
  profile_version: "2",
  retention_class: "unfinished_upload",
});

const accountOf = (rows: Organization["rows"]): Row => {
  const { id, legal_entity_id, currency } =
    rows.get("private.tenant_bank_accounts") ?? {};

  return { bank_account_id: id, legal_entity_id, currency };
};

const EXPLICIT = new Map<string, (organization: Organization) => Row>(
  Object.entries({
    "authz.assignment_legal_entity_grants": ({ staff: holder }) => ({
      assignment_id: holder.assignment,
      scope: "all_legal_entities",
    }),
    "authz.agent_authorization_requests": ({ staff: maker, marker }) => ({
      assignment_id: maker.assignment,
      issued_for_host: `agents-${marker.toLowerCase()}.example.org`,
      code_challenge: "A".repeat(43),
      redirect_uri: "https://client.example/callback",
      client_id: "https://client.example/metadata",
    }),
    "authz.agent_connections": ({ rows, staff: maker, marker }) => ({
      allowed_by_assignment_id: maker.assignment,
      capabilities: ["accounting.view"],
      client_id: `https://client-${marker.toLowerCase()}.example/metadata`,
      credential_epoch: rows.get("authz.service_accounts")?.credential_epoch,
      expires_at: "2100-01-01",
      issued_for_host: `agents-${marker.toLowerCase()}.example.org`,
    }),
    "authz.agent_tokens": () => ({ refresh_expires_at: "2100-01-01" }),
    "authz.service_account_capability_grants": () => ({
      capability: "accounting.view",
    }),
    "authz.service_accounts": ({ staff: maker }) => ({
      owner_membership_id: maker.assignment,
    }),
    "private.agent_request_counts": () => ({ bucket: "live" }),
    "private.accounting_account_commands": ({ rows, marker }) => ({
      command_id: rows.get("private.accounting_accounts")?.account_id,
      account_id: rows.get("private.accounting_accounts")?.account_id,
      action: "add",
      expected_revision: 0,
      account_role: "bank",
      number: "1000",
      name: "Bank account",
      reason: `${marker} added this account`,
      revision: 1,
    }),
    "private.accounting_accounts": () => ({
      account_role: "bank",
      number: "1000",
      name: "Bank account",
      revision: 1,
    }),
    "private.check_in_draft_operations": ({ missionary }) => ({
      user_id: missionary.user,
      expires_at: minutesFromNow(CHECK_IN_DAYS * 24 * 60),
    }),
    "private.check_in_drafts": ({ missionary }) => ({
      user_id: missionary.user,
      operation_id: randomUUID(),
      operation_days: CHECK_IN_DAYS,
      kept_until: minutesFromNow(CHECK_IN_DAYS * 24 * 60),
    }),
    "private.expense_program_versions": ({ rows, finance }) => ({
      version: 1,
      state: "on",
      starts_on: "2026-01-01",
      time_zone: "UTC",
      currency: rows.get("private.field_account_default_currencies")?.currency,
      currency_version: rows.get("private.field_account_default_currencies")
        ?.version,
      rules: JSON.stringify({
        rules_version: 1,
        required: [
          "business_purpose",
          "merchant",
          "incurred_on",
          "amount",
          "currency",
          "paid_by_claimant",
        ],
      }),
      reviewer_assignment_id: finance.assignment,
      recorded_by_assignment_id: finance.assignment,
    }),
    "private.expense_claim_versions": ({ cents }) => ({
      incurred_on: "2026-01-10",
      amount_minor: cents,
    }),
    "private.expense_draft_closures": ({ rows }) => ({
      claim_id: rows.get("put away expense")?.id,
    }),
    "private.expense_claim_items": ({ cents }) => ({
      amount_minor: cents,
    }),
    "private.approved_expense_snapshots": ({ rows, cents }) => ({
      currency: rows.get("private.expense_claim_versions")?.currency,
      amount_minor: cents,
    }),
    "private.reimbursement_packages": ({ rows }) =>
      packageOf(rows, rows.get("private.reimbursement_obligations")),
    "private.external_payment_occurrences": ({ rows, cents, marker }) => {
      const id = randomUUID();

      return {
        id,
        legal_entity_id: rows.get("private.reimbursement_obligations")
          ?.legal_entity_id,
        kind: "payment",
        payment_id: id,
        amount_minor: cents,
        happened_on: "2026-02-15",
        reference: `${marker} check`,
      };
    },
    "private.reimbursement_payment_coverage": ({ cents }) => ({
      covered_minor: cents,
      overpaid_minor: 0,
    }),
    "private.field_support_sources": ({ rows }) => ({
      target_kind: "fund",
      fund_id: rows.get("closed fund")?.id,
      missionary_id: null,
      version: 1,
      support_assignment_id: rows.get("private.field_support_assignments")?.id,
      effective_from: "-infinity",
      command_line: 1,
    }),
    "private.accounting_board_designations": ({ marker, cents }) => ({
      revision: 1,
      name: `${marker} reserve`,
      amount_cents: cents,
      decided_by: `${marker} board`,
      decided_on: "2026-01-15",
      reason: `${marker} set this aside`,
    }),
    "private.bank_evidence_observations": ({ marker, cents }) => ({
      source_lane: "staff_confirmed",
      standing: "observed",
      booking_status: "posted",
      bank_date: "2026-01-15",
      direction: "money_in",
      amount_minor: cents,
      explanation: `${marker} read this in the bank's own page`,
    }),
    "private.bank_statement_withdrawals": ({ marker }) => ({
      reason: `${marker} imported this by mistake`,
      withdrawn_count: 0,
      restored_count: 0,
    }),
    "private.bank_statements": ({ rows }) => ({
      legal_entity_id: rows.get("private.tenant_bank_accounts")
        ?.legal_entity_id,
      bank_account_id: rows.get("private.tenant_bank_accounts")?.id,
      currency: rows.get("private.tenant_bank_accounts")?.currency,
      reading: {},
      first_date: "2026-01-01",
      last_date: "2026-01-31",
      row_count: 1,
      new_count: 1,
      changed_count: 0,
      repeated_count: 0,
      accepts_changes: false,
    }),
    "private.bank_ledger_links": ({ rows }) => ({
      ...accountOf(rows),
      revision: 1,
      native_preparation: 1,
      account_id: rows.get("private.accounting_accounts")?.account_id,
      reason: "The bank's name is on the account.",
    }),
    "private.payout_destination_links": ({ rows, marker }) => ({
      legal_entity_id: rows.get("private.settlement_accounts")?.legal_entity_id,
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      destination_id: `ba_${marker}`,
      revision: 1,
      bank_account_id: rows.get("private.tenant_bank_accounts")?.id,
      reason: "The bank's name is on the account.",
    }),
    "private.bank_reconciliations": ({ rows, cents, year }) => ({
      ...accountOf(rows),
      native_preparation: 1,
      account_id: rows.get("private.accounting_accounts")?.account_id,
      number: 1,
      end_date: `${year}-01-31`,
      closing_balance: cents,
      opening_balance: null,
      state: "working",
      revision: 1,
      request_sha256: hexDigest(),
    }),
    "private.bank_reconciliation_open_items": ({ marker, cents, year }) => ({
      item_date: `${year}-01-10`,
      reference: `${marker} check 104`,
      amount: cents,
    }),
    "private.bank_reconciliation_members": ({ rows }) => ({
      place: 1,
      observation_id: null,
      entry_id: null,
      ordinal: null,
      open_item_id: rows.get("private.bank_reconciliation_open_items")?.id,
    }),
    "private.bank_evidence_exceptions": ({ rows, marker }) => ({
      sequence: 1,
      revision: 1,
      changes: JSON.stringify([
        {
          change: "gone",
          observation_id: rows.get("private.bank_evidence_observations")
            ?.observation_id,
        },
      ]),
      reason: `${marker} accepted the change`,
    }),
    "private.bank_reconciliation_events": ({ marker, cents }) => {
      const content = JSON.stringify({
        note: `${marker} finished work`,
        closing_balance: cents,
        funds: [],
        opening_list: [],
        open_list: [],
        matches: [],
      });

      return {
        sequence: 1,
        outcome: "finished",
        revision: 1,
        reason: "Checked against the paper statement.",
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.cms_media_site_uses": () => ({
      action: "save",
      continuous_from_revision: 0,
      source: "own",
      safety: "no",
      locale: "en",
      revision: 1,
    }),
    "private.cms_media_intakes": ({ staff: uploader, rows, marker }) => {
      const { started_at, expires_at } = dayFromNow();

      return {
        actor_id: uploader.user,
        assignment_id: uploader.assignment,
        asset_id: rows.get("website upload")?.id,
        expected_source_sha256: hexDigest(),
        details: { alt: marker, credit: null, folder: null },
        started_at,
        resume_until: expires_at,
      };
    },
    "private.crm_duplicate_filings": ({ rows }) => {
      const importId = rows.get("public.imports_migration_imports")?.id;

      return {
        identity: `import/${String(importId)}/row/2/duplicate`,
        import_id: importId,
        candidate_id: rows.get("public.donor_merge_candidates")?.id,
        duplicate_kind: "possible_duplicate",
        other_party_id: rows.get("public.parties")?.id,
      };
    },
    "private.donor_logins": ({ marker, donor }) => ({
      mailbox: `${marker.toLowerCase()}@example.test`,
      login_address: `${randomUUID().replaceAll("-", "")}@donor-login.invalid`,
      user_id: donor.user,
    }),
    "private.tenant_bank_accounts": () => ({
      label: "Main checking",
      last4: "4417",
    }),
    "private.accounting_entries": ({
      side,
      marker,
      cents,
      year,
      staff: actor,
    }) => {
      const seal = randomUUID();

      const content = JSON.stringify({
        format: "native_entry.v5",
        content_seal: seal,
        lines: [`${marker} entry line`],
      });

      const digest = createHash("sha256").update(content).digest("hex");

      return {
        legal_entity_id: side.entity,
        origin: "by_hand",
        entry_kind: "ordinary",
        entry_date: `${year}-02-01`,
        amount: cents,
        reason: `${marker} paid the rent`,
        policy_sha256: digest,
        request_sha256: digest,
        content,
        content_seal: seal,
        content_sha256: digest,
        posted_at: "now",
        posted_by: actor.user,
        posted_by_assignment_id: actor.assignment,
      };
    },
    "private.accounting_entry_lines": ({ cents }) => ({
      ordinal: 1,
      account_role: "bank",
      debit_amount: cents,
      donor_restriction: "not_applicable",
    }),
    "private.accounting_release_reviews": ({ rows, marker }) => ({
      sequence: 1,
      finding: "not_released",
      fund_id: rows.get("public.funds")?.id,
      restriction_key: "no_words_saved",
      evidence_entry_id: rows.get("private.accounting_entries")?.id,
      evidence_ordinal: 1,
      reason: `${marker} keeps this for the new roof`,
    }),
    "private.accounting_period_changes": ({ marker, year }) => ({
      sequence: 1,
      period_start: `${year}-01-01`,
      from_state: "open",
      to_state: "soft_closed",
      reason: `${marker} checked the month`,
    }),
    "private.accounting_book_check_parts": () => {
      const entry = randomUUID();

      return {
        check_sequence: 1,
        first_entry_id: entry,
        last_entry_id: entry,
        entry_count: 1,
        findings: "[]",
      };
    },
    "private.accounting_closes": ({ marker, year }) => {
      const content = JSON.stringify({ note: `${marker} closed the month` });
      const digest = createHash("sha256").update(content).digest("hex");

      return {
        sequence: 1,
        period_start: `${year}-01-01`,
        entry_count: 1,
        entries_sha256: hexDigest(),
        chain_sha256: hexDigest(),
        content,
        content_sha256: digest,
      };
    },
    "private.accounting_connection_attempts": () => ({
      provider: "quickbooks_online",
      environment: "production",
      scopes: ["com.intuit.quickbooks.accounting"],
      setup_revision: 1,
      state_sha256: hexDigest(),
      status: "started",
      expires_at: minutesFromNow(10),
    }),
    "private.accounting_connection_candidates": ({ marker }) => ({
      external_id: randomUUID(),
      external_name: `${marker} organization`,
      provider_connection_id: randomUUID(),
    }),
    "private.accounting_destination_connections": ({ marker }) => ({
      provider: "quickbooks_online",
      environment: "production",
      external_id: String(randomInt(1, 10 ** 14)),
      external_name: `${marker} company`,
    }),
    "private.accounting_grant_credentials": ({ marker }) => ({
      generation: 1,
      sealed_credentials: `${marker} sealed`,
      key_id: "sweep",
    }),
    "private.accounting_provider_grants": () => ({
      provider: "quickbooks_online",
      environment: "production",
      scopes: ["com.intuit.quickbooks.accounting"],
    }),
    "private.accounting_coverage_units": () => ({
      disposition: "included",
      covered_by_ordinal: 1,
    }),
    "private.accounting_destinations": () => ({
      kind: "core_ledger",
      native_preparation: 1,
      native_outcome: "approved",
    }),
    "private.accounting_effect_lines": ({ cents }) => ({
      account_role: "processor_clearing",
      debit_amount: cents,
    }),
    "private.accounting_terms_decisions": ({ marker }) => ({
      terms_key: "no_words_saved",
      version: 1,
      replaces_version: 0,
      donor_restriction: "without_donor_restrictions",
      support_condition: "unconditional",
      held_as: "own",
      reason: `${marker} decided these terms`,
    }),
    "private.field_records_impacts": ({ marker }) => {
      const content = JSON.stringify({
        schema: "field_records_impact/1",
        note: `${marker} reviewed`,
      });

      return {
        purpose: "support_participant",
        change: "results_recorded",
        reviewed_sha256: hexDigest(),
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.field_records_choices": () => ({
      schedule: "support_participant.US",
      keep_length: 7,
    }),
    "private.field_records_results": ({ rows }) => ({
      purpose: "support_participant",
      record_key: rows.get("private.field_support_participants")?.id,
      schedule: "support_participant.US",
    }),
    "private.field_account_opening_manifests": ({ rows }) =>
      openingAtZero(rows),
    "private.field_account_opening_manifest_positions": () => ({
      position_minor: 0,
    }),
    "private.field_account_opening_shadow_lines": ({ rows }) => ({
      field_account_id: rows.get("private.field_accounts")?.id,
    }),
    "private.field_account_opening_shadow_results": ({ marker }) => {
      const content = JSON.stringify({
        outcome: "matches",
        contentSeal: marker,
      });

      return {
        outcome: "matches",
        content,
        result_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.field_account_gift_work": ({ rows }) => ({
      posted_gift_id: rows.get("public.posted_gifts")?.id,
      reason: "needs_opening",
      last_error_code: null,
      attempts: 0,
    }),
    "private.field_account_ingestion": () => ({ captured_after: 0 }),
    "private.field_account_integrity_cases": ({ rows }) => ({
      cause: "gift_not_counted",
      posted_gift_id: rows.get("public.posted_gifts")?.id,
      legal_entity_id: rows.get("public.posted_gifts")?.legal_entity_id,
    }),
    "private.field_account_integrity_events": missingGiftFound,
    "private.field_account_closes": ({ side, marker, cents }) => {
      const review = {
        number: 1,
        starts_on: "2026-01-01",
        ends_on: "2026-02-01",
        note: `${marker} reviewed`,
        legal_entity_id: side.entity,
      };

      const content = JSON.stringify({
        schema: "support_cycle_integrity_manifest@1",
        review,
        later_items: 0,
        checks: { names: ["boundary"] },
      });

      return {
        legal_entity_id: review.legal_entity_id,
        cycle_start: review.starts_on,
        cycle_end: review.ends_on,
        previous_cursor: 0,
        captured_cursor: 1,
        account_opening: 0,
        account_increase: cents,
        account_decrease: 0,
        account_closing: cents,
        control_opening: 0,
        control_increase: 0,
        control_decrease: -cents,
        control_closing: -cents,
        opening_sha256: hexDigest(),
        reviewed_sha256: hexDigest(),
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.field_account_close_lines": ({ cents }) => ({
      opening_minor: 0,
      increase_minor: cents,
      decrease_minor: 0,
      closing_minor: cents,
      item_count: 1,
      late_count: 0,
      late_minor: 0,
    }),
    "private.field_account_close_items": () => ({ settlement: "no_source" }),
    "private.field_account_assessment_determinations": () => ({
      period_start: "2026-01-01",
      period_end: "2026-02-01",
      covers_from: "2026-01-01",
      assessed_minor: 0,
    }),
    "private.field_account_coverage": ({ rows }) => ({
      source_kind: "line",
      source_id: rows.get("public.posted_gift_lines")?.id,
    }),
    "private.missionary_gift_statements": ({ marker }) => ({
      version: 1,
      statement: `${marker} tells givers this`,
    }),
    "private.field_account_readiness_manifests": ({ rows, side, finance }) => {
      const opening = rows.get("private.field_account_opening_manifests");
      const result = rows.get("private.field_account_opening_shadow_results");
      const command = randomUUID();

      const content = JSON.stringify({
        contract: "field_account_readiness@1",
        version: 1,
        commandId: command,
        evidence: {
          tenantId: side.tenant,
          legalEntityId: opening?.legal_entity_id,
          currency: opening?.currency,
          actorId: finance.user,
          assignmentId: finance.assignment,
          proofClass: "synthetic",
          manifestId: opening?.id,
          manifestSha256: opening?.manifest_sha256,
          shadowId: result?.shadow_id,
          resultSha256: result?.result_sha256,
        },
      });

      return {
        version: 1,
        command_id: command,
        content,
        proof_class: "synthetic",
        recorded_by: finance.user,
        recorded_by_assignment_id: finance.assignment,
        manifest_id: opening?.id,
        manifest_sha256: opening?.manifest_sha256,
        shadow_id: result?.shadow_id,
        result_sha256: result?.result_sha256,
        readiness_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.field_account_starts": ({ rows, finance }) => {
      const review = rows.get("private.field_account_readiness_manifests");

      return {
        captured_cursor: 0,
        command_id: randomUUID(),
        recorded_by: finance.user,
        recorded_by_assignment_id: finance.assignment,
        manifest_id: review?.manifest_id,
        readiness_id: review?.id,
        currency: review?.currency,
      };
    },
    "private.field_account_opening_successors": ({ rows, side, finance }) => {
      const opening = rows.get("private.field_account_opening_manifests");

      const correction = {
        contract: "opening_position_correction@1",
        manifestId: opening?.id,
        version: 1,
        previousSha256: opening?.manifest_sha256,
        giftId: rows.get("public.posted_gifts")?.id,
        reviewedSha256: hexDigest(),
      };

      const content = JSON.stringify(correction);

      return {
        legal_entity_id: side.entity,
        currency: opening?.currency,
        manifest_id: correction.manifestId,
        version: correction.version,
        previous_sha256: correction.previousSha256,
        successor_sha256: createHash("sha256").update(content).digest("hex"),
        content,
        posted_gift_id: correction.giftId,
        recorded_by: finance.user,
        recorded_by_assignment_id: finance.assignment,
        command_id: randomUUID(),
        reviewed_sha256: correction.reviewedSha256,
      };
    },
    "private.accounting_native_decisions": ({ marker }) => ({
      outcome: "approved",
      tax_time_zone: "America/New_York",
      reason: `${marker} starts these books`,
    }),
    "private.accounting_native_preparations": ({ marker, year }) => {
      const content = JSON.stringify({
        path: "from_nothing",
        note: `${marker} opening`,
      });

      return {
        fiscal_year_first_month: 1,
        opening_date: `${year}-01-01`,
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.accounting_policy_versions": ({ marker }) => {
      const content = JSON.stringify({ choices: {}, note: `${marker} rules` });

      return {
        source_family: "posted_contributions",
        replaces_version: 0,
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.accounting_posting_intents": ({ rows, marker, cents }) => {
      const content = JSON.stringify({ lines: [`${marker} effect line`] });
      const digest = createHash("sha256").update(content).digest("hex");

      return {
        amount: cents,
        posted_gift_id: rows.get("public.posted_gifts")?.id,
        intent_content: content,
        intent_sha256: digest,
        effect_content: content,
        effect_sha256: digest,
        coverage_content: content,
        coverage_sha256: digest,
      };
    },
    "private.accounting_payout_sources": ({ rows }) => ({
      payout_intent_id: rows.get("payout in the books")?.id,
      posting_intent_id: rows.get("private.accounting_posting_intents")?.id,
      component_id: rows.get("private.settlement_components")?.component_id,
    }),
    "private.accounting_payout_balances": ({ rows }) => ({
      payout_intent_id: rows.get("payout without a list")?.id,
      settlement_account_id: rows.get("payout without a list")
        ?.settlement_account_id,
      after_intent_id: null,
    }),
    "private.accounting_payout_counted": ({ rows }) => ({
      payout_intent_id: rows.get("payout without a list")?.id,
      posting_intent_id: rows.get("private.accounting_posting_intents")?.id,
      component_id: rows.get("private.settlement_components")?.component_id,
    }),
    "private.accounting_releases": ({ marker, cents, year }) => {
      const content = JSON.stringify({ note: `${marker} review` });
      const digest = createHash("sha256").update(content).digest("hex");

      return {
        id: randomUUID(),
        period_start: `${year}-01-01`,
        native_preparation: 1,
        policy_version: 1,
        mapping_version: 1,
        gift_count: 1,
        amount: cents,
        review_content: content,
        review_sha256: digest,
        mapping_coverage_content: content,
        mapping_coverage_sha256: digest,
        reason: `${marker} checked these gifts`,
      };
    },
    "private.accounting_evidence_artifacts": ({ marker }) => {
      const content = JSON.stringify({ note: `${marker} evidence` });

      return {
        content,
        content_sha256: createHash("sha256").update(content).digest("hex"),
      };
    },
    "private.accounting_source_readiness_changes": ({ marker }) => ({
      occurrence_types: ["posted_contribution"],
      recorded_by: marker.toLowerCase(),
    }),
    "private.mail_frozen_messages": ({ marker }) => ({
      environment: "test",
      envelope_version: "sealed_request@1",
      artifact_version: "update@1",
      renderer_version: "message@1",
      request_sha256: hexDigest(),
      recipient_ref: "member:1",
      profile_ref: "profile:1",
      connection_sha256: hexDigest(),
      credential_sha256: hexDigest(),
      key_id: "fixture",
      sealed: `${marker} sealed`,
      last_answer: null,
      created_at: "2026-02-15T12:00:00Z",
      expires_at: "2026-02-16T10:00:00Z",
      purged_at: null,
    }),
    "private.outside_journal_sources": ({ marker }) => ({
      conversation_id: `${marker}-before-handover`,
      intake_id: null,
    }),
    "private.mail_receiving_arrivals": ({ marker }) => ({
      provider_event_id: `${marker} event`,
      older_domain: null,
    }),
    "private.mail_receiving_origins": ({ marker }) => ({
      mail_server: "inbound.example.test",
      address: `${marker.toLowerCase()}@in.example.test`,
      address_reason: null,
      sender_domain: `${marker.toLowerCase()}.example.test`,
      sender_reason: null,
    }),
    "private.tenant_resend_accounts": () => ({ environment: "preview" }),
    "private.tenant_resend_evidence": () => ({
      kind: "domains",
      outcome: "read",
    }),
    "private.tenant_resend_lookups": ({ marker }) => ({
      since: "2026-02-15T12:00:00Z",
      begun_at: "2026-02-15T13:00:00Z",
      after_message: `${marker} message`,
    }),
    "private.tenant_resend_moved_domains": ({ marker }) => ({
      domain: `${marker.toLowerCase()}.example.test`,
    }),
    "private.tenant_resend_secret_revisions": ({ marker }) => ({
      purpose: "receiving_key",
      state: "current",
      sealed: `${marker} sealed key`,
      key_id: "fixture",
      hint: "9f2c",
    }),
    "private.reply_destinations": ({ marker, staff: actor }) => ({
      method: "external_mailbox",
      address: `${marker.toLowerCase()}-box@outside.example.test`,
      label: `${marker} box`,
      created_by: actor.user,
    }),
    "private.reply_mailbox_checks": ({ marker, staff: actor }) => {
      const { from, until } = fromNowFor(15);

      return {
        address_key: `${marker.toLowerCase()}-box@outside.example.test`,
        started_by: actor.user,
        assignment_id: actor.assignment,
        started_at: from,
        key_id: "sweep",
        code_digest: Buffer.alloc(32, 1),
        issued_at: from,
        expires_at: until,
        matched_at: minutesFromNow(60),
      };
    },
    "private.reply_destination_revisions": ({ staff: actor }) => ({
      revision: 1,
      check_id: randomUUID(),
      proved_by: actor.user,
      proved_at: minutesFromNow(0),
    }),
    "private.reply_route_checks": ({ marker, staff: actor }) => ({
      ...dayFromNow(),
      receiving_address: `${marker.toLowerCase()}@route.example.test`,
      reference: `TEST-${randomUUID().slice(0, 8).toUpperCase()}`,
      started_by: actor.user,
      assignment_id: actor.assignment,
      new_message_problem: null,
      reply_problem: null,
      ended_at: null,
      ended_reason: null,
      accept_request_id: null,
      accepted_by: null,
      accept_assignment_id: null,
      monitored_by: null,
    }),
    "private.support_address_setups": () => ({
      state: "open",
      inbox_id: null,
      path: null,
      existing_address: null,
      new_address: null,
      address_policy: null,
      mail_service: null,
      receiving_address: null,
      connection_id: null,
    }),
    "private.support_address_requests": () => ({
      input_digest: Buffer.alloc(32, 1),
    }),
    "private.support_address_targets": ({ marker }) => ({
      address: `sweep-${marker}@inbound.example.test`,
      public_address: `sweep-${marker}@inbound.example.test`,
      address_policy: "mailbox/1",
      connection_id: randomUUID(),
      mailbox_proof_id: null,
    }),
    "private.support_address_mail": ({ marker }) => {
      const { from, until } = fromNowFor(14 * 24 * 60);

      return {
        state: "held",
        reason: "in_setup",
        receiving_address: `sweep-${marker}@inbound.example.test`,
        received_at: from,
        receipt: "provider",
        expires_at: until,
        emptied_at: null,
      };
    },
    "private.support_reply_drafts": ({ marker, staff: actor }) => ({
      user_id: actor.user,
      body: JSON.stringify({ type: "doc", note: `${marker} draft` }),
    }),
    "private.support_reply_sends": ({ staff: actor }) => ({
      user_id: actor.user,
      reopened_at: null,
    }),
    "private.posted_refund_reservations": () => ({ state: "released" }),
    "private.field_support_participant_ends": () => ({
      ends_at: "2100-01-01T00:00:00Z",
      reason: "no_longer_takes_part",
    }),
    "private.field_support_participants": () => ({
      starts_at: "2026-01-01T00:00:00Z",
    }),
    "private.field_support_update_choices": () => ({
      version: 1,
      effective_at: "2026-01-01T00:00:00Z",
    }),
    "private.file_holds": ({ marker }) => ({
      kind: "statement",
      reason: `${marker} audit`,
      released_by: null,
      released_by_assignment_id: null,
      released_at: null,
      release_reason: null,
    }),
    "private.file_removals": () => ({ bucket: "private-files", problem: null }),
    "private.stored_files": ({ marker }) => ({
      kind: "statement",
      bucket: "private-files",
      status: "ready",
      file_name: `${marker} statement.csv`,
      content_type: "text/csv",
      byte_size: 100,
      sha256: hexDigest(),
      object_generation: `${marker} upload`,
      retention_class: "statement",
      ready_at: minutesFromNow(0),
    }),
    "private.ministry_update_create_keys": ({ missionary }) => ({
      author_user_id: missionary.user,
      create_key: randomUUID(),
    }),
    "private.import_batches": ({ side, marker, staff: actor }) => {
      const id = randomUUID();

      return {
        id,
        object_key: `${side.tenant}/${id}/input.ndjson`,
        source: marker,
        state: "ready",
        digest: hexDigest(),
        expected: {},
        rejected: 0,
        actor_id: actor.user,
        assignment_id: actor.assignment,
      };
    },
    "private.import_rows": ({ marker }) => ({
      kind: "donor",
      external_id: `${marker}-row`,
      payload: { name: `${marker} imported donor` },
      code: null,
    }),
    "private.import_bindings": ({ rows, marker }) => ({
      kind: "donor",
      external_id: `${marker}-row`,
      source: marker,
      party_id: rows.get("public.parties")?.id,
    }),
    "private.receipt_reissues": ({ rows }) => ({
      previous_facts_id: rows.get("public.gift_receipt_facts")?.id,
    }),
    "private.staged_gift_auto_post_failures": () => ({
      last_sqlstate: "P0001",
    }),
    "public.contribution_approval_policies": ({ cents }) => ({
      second_approver_amount_cents: cents,
    }),
    "public.communication_events": ({ rows }) => ({
      recipient_kind: "party",
      recipient_party_id: rows.get("public.donors")?.party_id,
      direction: "outbound",
      channel: "email",
      kind: "receipt",
      status: "queued",
      retention_class: "official",
      actor_kind: "system",
      idempotency_key: randomUUID(),
    }),
    "public.contribution_correction_requests": ({
      rows,
      operator: requester,
    }) => ({
      posted_gift_id: rows.get("public.posted_gifts")?.id,
      requested_by_profile_id: requester.user,
      action_type: "anonymity_correction",
      payload: { anonymous: true },
      expected_revision: 0,
      requester_assignment_id: requester.assignment,
      request_command_id: randomUUID(),
      status: "decision_pending",
    }),
    "public.crm_audit_events": ({ rows, staff: actor }) => ({
      id: randomUUID(),
      changed_fields: ["first_name"],
      actor_profile_id: actor.user,
      actor_kind: "human",
      operation: "person.create",
      resource_type: "party",
      resource_id: rows.get("public.parties")?.id,
      source_surface: "crm_record",
    }),
    "private.crm_audit_values": ({ rows, marker }) => ({
      event_id: rows.get("public.crm_audit_events")?.id,
      after_snapshot: JSON.stringify({ first_name: marker }),
    }),
    "public.crm_person_receipts": ({ rows }) => ({
      identity: `crm/${randomUUID()}`,
      values_digest: "a".repeat(64),
      party_id: rows.get("public.parties")?.id,
    }),
    "public.crm_shared_mailboxes": ({ marker, rows }) => ({
      party_id: rows.get("public.parties")?.id,
      email_normalized: `${marker.toLowerCase()}-home@example.test`,
      identity: `crm/${randomUUID()}`,
    }),
    "public.crm_command_logs": () => ({
      idempotency_key: randomUUID(),
      request_id: randomUUID(),
    }),
    "public.crm_notes": ({ marker, staff: author }) => ({
      idempotency_key: randomUUID(),
      title: `${marker} donor note`,
      author_profile_id: author.user,
    }),
    "public.donation_intake_lines": ({ rows }) => ({
      fund_id: rows.get("public.funds")?.id,
    }),
    "public.donation_saga_outbox": ({ rows }) => ({
      donor_id: rows.get("public.donors")?.id,
    }),
    "private.person_erasures": ({ rows, staff: actor }) => ({
      party_id: rows.get("erased person")?.id,
      actor_id: actor.user,
      request_key: randomUUID(),
      outcome: { outcome: "erased" },
    }),
    "private.erased_parties": ({ rows }) => ({
      party_id: rows.get("erased person")?.id,
      erasure_id: rows.get("private.person_erasures")?.id,
    }),
    "private.identity_obligations": ({ side, donor }) => ({
      kind: "remove_images",
      cause: "erasure",
      cause_id: randomUUID(),
      user_id: donor.user,
      bucket: "private-files",
      target: `avatars/${side.tenant}/${donor.user}/`,
      lease: randomUUID(),
      lease_until: minutesFromNow(30),
    }),
    "public.account_claim_requests": ({ marker, donor }) => ({
      email: `${marker.toLowerCase()}-claim@example.test`,
      requested_by: donor.user,
      status: "approved",
      token_redeemed_at: minutesFromNow(0),
    }),
    "public.crm_table_named_views": ({ marker, staff: owner }) => ({
      profile_id: owner.user,
      table_id: "crm.giftHistory",
      name: `${marker} view`,
    }),
    "public.donor_activities": ({ rows, marker }) => ({
      donor_id: rows.get("public.donors")?.id,
      title: `${marker} call`,
      date: minutesFromNow(0),
    }),
    "public.donor_pledges": ({ rows, cents }) => ({
      donor_id: rows.get("public.donors")?.id,
      fund_id: rows.get("public.funds")?.id,
      missionary_id: rows.get("public.missionaries")?.id,
      amount: cents,
      status: "active",
    }),
    "public.donor_portal_hosts": (organization) => ({
      primary_domain: homeHost(organization),
    }),
    "public.follower_requests": ({ rows, missionary }) => ({
      donor_id: rows.get("public.donors")?.id,
      missionary_id: missionary.user,
      ministry_assignment_id: rows.get("public.missionaries")?.id,
      status: "pending",
    }),
    "public.imports_migration_deletion_log": () => runEvidence,
    "public.imports_migration_gate_evidence": ({ marker }) => ({
      ...runEvidence,
      target: "people_import",
      gate_id: "sweep_gate",
      evidence_reference: `${marker}/evidence`,
    }),
    "public.imports_migration_held_review_requests": ({
      rows,
      staff: reviewer,
    }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      plan_revision: 1,
      import_revision: 1,
      actor_id: reviewer.user,
      assignment_id: reviewer.assignment,
      profile_id: randomUUID(),
      operation_id: randomUUID(),
      request_id: randomUUID(),
      asked_at: new Date().toISOString(),
      rows: [1],
      refused: [],
    }),
    "public.imports_migration_held_reviews": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      plan_revision: 1,
      row_number: 1,
      import_revision: 1,
      decision: "leave_out",
      outcome: "left_out",
      actor_id: randomUUID(),
    }),
    "public.imports_migration_held_rows": ({ rows }) => ({
      ...importStaging(rows),
      plan_revision: 1,
      row_number: rows.get("public.imports_migration_staged_rows")?.row_number,
      record_revision: "r1",
      state: "held",
    }),
    "public.imports_migration_import_activity": () => ({
      ...runEvidence,
      activity: "renamed",
    }),
    "public.imports_migration_import_steps": () => ({
      ...runEvidence,
      step: "draft_started",
      actor_id: randomUUID(),
    }),
    "public.imports_migration_imports": () => ({
      ...runEvidence,
      kind: "people_import",
      retention_class: "import_draft",
    }),
    "public.imports_migration_legal_hold_releases": ({ rows }) => ({
      ...runEvidence,
      hold_id: rows.get("public.imports_migration_legal_holds")?.id,
      reason_code: "matter_ended",
      released_as: "member",
    }),
    "public.imports_migration_legal_holds": ministryHold,
    "public.imports_migration_mapping_versions": ({ rows }) => ({
      ...importStaging(rows),
      separator: ",",
      columns: "[]",
    }),
    "public.imports_migration_left_out_fields": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      field_key: "sweep_field",
      reason_code: "confirmer_cannot_edit",
    }),
    "public.imports_migration_plan_edits": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      plan_revision: 1,
      revision: 1,
      row_number: 1,
      column_number: 1,
      edit_kind: "fix",
    }),
    "public.imports_migration_remembered_activity": ({ rows }) => ({
      ...runEvidence,
      mapping_id: rows.get("public.imports_migration_remembered_mappings")?.id,
      sequence: 1,
      version: 1,
      activity: "renamed",
    }),
    "public.imports_migration_remembered_mappings": ({ rows, marker }) => ({
      ...runEvidence,
      kind: "people_import",
      headers: '["Name"]',
      header_digest: createHash("sha256").update('["Name"]').digest(),
      source_namespace_id: rows.get(
        "public.imports_migration_source_namespaces",
      )?.id,
      mapping_name: marker,
      deleted_at: null,
    }),
    "public.imports_migration_remembered_versions": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      mapping_id: rows.get("public.imports_migration_remembered_mappings")?.id,
      version: 1,
      mapping_version: 1,
      parent_version: null,
      fields: '["name"]',
      value_choice: null,
    }),
    "public.imports_migration_review_counts": ({ rows }) => ({
      ...importStaging(rows),
      plan_revision: 1,
      revision: 1,
      people: "{}",
      groups: "{}",
    }),
    "public.imports_migration_plan_edit_values": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      revision: 1,
      row_number: 1,
      column_number: 1,
      old_value: "old",
      new_value: "new",
      cell_change_digest: hexDigest(),
      retention_class: "plan_edit_cell_values",
    }),
    "public.imports_migration_plan_decisions": ({ rows }) => ({
      ...importStaging(rows),
      plan_revision: 1,
      row_number: rows.get("public.imports_migration_staged_rows")?.row_number,
      choice: "leave_out",
      reason_code: "sweep_reason",
    }),
    "public.imports_migration_plan_revisions": ({ rows }) => ({
      ...importStaging(rows),
      mapping_version: 1,
      schema_version: 2,
      content: importPlan,
      content_sha256: createHash("sha256").update(importPlan).digest("hex"),
    }),
    "public.imports_migration_row_duplicates": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      row_number: rows.get("public.imports_migration_row_outcomes")?.row_number,
    }),
    "public.imports_migration_row_outcomes": ({ rows }) => ({
      ...runEvidence,
      import_id: rows.get("public.imports_migration_imports")?.id,
      outcome: "not_added",
      reason_code: "sweep_reason",
    }),
    "public.imports_migration_source_namespaces": ({ marker }) => ({
      ...runEvidence,
      source_system: "sweep_source",
      installation: marker,
      mode: "live",
    }),
    "public.imports_migration_staged_rows": ({ rows }) => ({
      ...importStaging(rows),
      plan_revision: 1,
      planned: "new",
      content: JSON.stringify({ ordinal: 1, disposition: "proposed" }),
    }),
    "public.imports_migration_storage_holds": ({ rows }) => ({
      ...runEvidence,
      step: "wanted",
      import_id: rows.get("public.imports_migration_imports")?.id,
    }),
    "public.imports_migration_sweep_findings": ({ rows }) => ({
      ...runEvidence,
      run_id: rows.get("public.imports_migration_sweep_runs")?.id,
      source: "imports",
      artifact_class: "run_staging",
      answer: "no_longer_due",
    }),
    "public.imports_migration_sweep_runs": () => ({
      ...runEvidence,
      sweep_cadence: "daily",
      from_place: 1,
      to_place: 1,
    }),
    "public.imports_migration_uploads": (organization) => ({
      ...sentFile(organization, "public.imports_migration_imports"),
      read_operation_id: randomUUID(),
    }),
    "public.imports_migration_switch_changes": ({ marker, operator }) => ({
      ...runEvidence,
      target: `${marker.toLowerCase()}_import`,
      was_on: false,
      is_on: true,
      operator_id: operator.user,
    }),
    "public.posted_gift_entries": ({ rows }) => ({
      ...adjustedGift(rows),
      entry_number: 1,
      entry_kind: "refund_reversal",
      amount_delta_cents: -1,
    }),
    "public.posted_gift_successors": ({ rows }) => ({
      posted_gift_id: rows.get("adjusted gift")?.id,
      action: "amount_correction",
    }),
    "public.support_bulk_move_operations": ({ rows }) => ({
      reason: "Moved by the foreign ID sweep",
      items: JSON.stringify([
        {
          conversationId: rows.get("public.support_conversations")?.id,
          status: "failed",
        },
      ]),
      status: "partial",
    }),
    "public.workflow_dispatch_requests": ({ rows }) => {
      const message = String(rows.get("public.email_inbound_messages")?.id);

      return {
        product_area: "email",
        workflow_name: "email/inbound-email.process.requested",
        subject_type: "email_inbound_message",
        subject_id: message,
        idempotency_key: `inbound-email-retry/${message}/1`,
        context: { retryKind: "body" },
        status: "pending",
      };
    },
    "public.workflow_chunk_leases": () => ({
      status: "leased",
      lease_expires_at: minutesFromNow(5),
    }),
    "public.workspace_guide_disables": () => ({ release_number: 2 }),
    "public.workspace_guide_releases": (organization) => ({
      guide_text: guideText(organization),
    }),
    "public.workspace_guides": (organization) => ({
      draft: guideText(organization),
      offer_state: "available",
      offered_release: 1,
    }),
    "public.workspace_resource_publications": (organization) => ({
      resource_id: organization.rows.get("public.workspace_resources")?.id,
      publication_number: 2,
      resource_text: resourceText(organization),
      accessible_confirmed: true,
      sharing_confirmed: true,
      revision: 4,
    }),
    "public.workspace_resource_withdrawals": ({ rows }) => ({
      resource_id: rows.get("public.workspace_resources")?.id,
      publication_number: 1,
      revision: 3,
    }),
    "public.workspace_resources": (organization) => ({
      revision: 4,
      publication_state: "published",
      current_publication: 2,
      draft: resourceText(organization),
      draft_revision: 1,
    }),
    "public.donor_avatar_uploads": ({ rows, donor }) => ({
      is_current: true,
      attached_at: minutesFromNow(0),
      asset_id: rows.get("donor photo")?.id,
      donor_id: rows.get("public.donors")?.id,
      user_id: donor.user,
    }),
    "public.donor_merge_audit": () => ({ merged_donor_id: randomUUID() }),
    "public.donor_merge_candidates": ({ rows }) => ({
      existing_donor_id: rows.get("public.donors")?.id,
      incoming_donor_id: rows.get("duplicate partner donor")?.id,
      confidence: "possible",
      status: "open",
      signals: JSON.stringify(["people_search", "same_phone"]),
    }),
    "public.donor_merge_redirects": () => ({ merged_donor_id: randomUUID() }),
    "public.eve_action_approvals": ({ marker }) => ({ target_key: marker }),
    "public.eve_admin_memory_entries": ({ marker, operator }) => ({
      scope_type: "admin_private",
      owner_profile_id: operator.user,
      title: `${marker} memory`,
      content: `${marker} remembered fact`,
    }),
    "public.eve_ai_settings_grants": ({ operator }) => ({
      profile_id: operator.user,
      is_active: true,
    }),
    "public.eve_budget_emergency_overrides": () => ({ additional_requests: 1 }),
    "public.eve_engineering_monitor_configs": () => ({
      dedupe_window_seconds: 3600,
      freshness_window_seconds: 3600,
      destination_policy: { kind: "none", minimumSeverity: "low" },
    }),
    "public.eve_launch_manifests": ({ marker }) => {
      const generatedAt = minutesFromNow(0);
      const expiresAt = minutesFromNow(5);
      const evalConfigRevision = hexDigest();
      const modelPolicyRevision = hexDigest();
      const revision = hexDigest().slice(0, 40);

      return {
        generated_at: generatedAt,
        expires_at: expiresAt,
        status: marker === WITH_THE_ACTIVE_LAUNCH ? "active" : "completed",
        content_hash: hexDigest(),
        environment: "production",
        deployment_id: marker,
        migration_version: "20270101000000_sweep",
        governance_state_version: 1,
        policy_version: 1,
        model_policy_revision: modelPolicyRevision,
        eval_config_revision: evalConfigRevision,
        revision,
        document: {
          schemaVersion: "eve-launch-manifest-v1",
          generatedAt,
          expiresAt,
          target: {
            deploymentId: marker,
            environment: "production",
            evalConfigRevision,
            governanceStateVersion: 1,
            migrationVersion: "20270101000000_sweep",
            modelPolicyRevision,
            policyVersion: 1,
            revision,
          },
          composition: [],
          reversal: [],
          runbooks: [],
          slices: [],
          observations: [],
        },
        evaluation: {
          ready: true,
          blockers: [],
          evaluatedAt: generatedAt,
          evidenceCount: 0,
        },
      };
    },
    "public.eve_launch_records": ({ marker }) => ({
      activated_at: minutesFromNow(0),
      canary_deadline: minutesFromNow(5),
      ...(marker === WITH_THE_ACTIVE_LAUNCH
        ? { status: "active" }
        : { status: "completed", closed_at: minutesFromNow(1) }),
    }),
    "public.eve_model_policies": () => ({
      scope_type: "tenant",
      policy_hash: hexDigest(),
    }),
    "public.eve_notification_channel_configs": () => ({
      channel: "email",
      destination_key: "platform-owners",
      dedupe_window_seconds: 3600,
      retry_base_seconds: 60,
      max_attempts: 3,
    }),
    "public.eve_notification_records": ({ staff: recipient }) => ({
      channel: "email",
      recipient_profile_id: recipient.user,
      safe_envelope: {
        version: "eve-notification-v1",
        sourceKind: "engineering_monitor",
        redactionVersion: "eve-notification-redaction-v1",
      },
    }),
    "public.eve_policy_decisions": ({ marker, staff: actor }) => ({
      target_key: marker,
      actor_profile_id: actor.user,
    }),
    "public.eve_policy_permission_grants": ({ operator }) => ({
      profile_id: operator.user,
      permission: "approval.policy.manage",
      is_active: true,
    }),
    "public.eve_run_summaries": ({ operator }) => ({
      initiated_by_profile_id: operator.user,
    }),
    "public.eve_policy_tracer_artifacts": ({ marker }) => ({
      target_key: marker,
    }),
    "public.eve_replay_artifacts": ({ side, operator }) => ({
      owner_profile_id: operator.user,
      storage_bucket: "eve-replay-artifacts",
      storage_path: `${side.tenant}/${randomUUID()}/${randomUUID()}.json`,
      redaction_version: "eve-audit-v1",
      status: "upload_pending",
    }),
    "public.eve_retention_holds": () => ({ target_id: randomUUID() }),
    "public.eve_session_ownership": ({ operator: owner, marker }) => ({
      session_id: `${marker}-session`,
      identity_mode: "admin",
      owner_profile_id: owner.user,
      owner_actor_id: owner.user,
      initiator_type: "authenticated_admin",
      initiator_id: owner.user,
    }),
    "public.eve_shared_context_claims": ({ rows }) => ({
      root_session_id: rows.get("public.eve_session_ownership")?.session_id,
      evidence: JSON.stringify([{ note: "observed" }]),
      field_path: "sweep.field",
      relationship: "independent",
      schema_version: 1,
    }),
    "public.eve_shared_context_conflicts": ({ rows }) => ({
      root_session_id: rows.get("public.eve_session_ownership")?.session_id,
      field_path: "sweep.field",
      claim_ids: [
        rows.get("public.eve_shared_context_claims")?.id,
        randomUUID(),
      ],
    }),
    "public.eve_shared_context_resolutions": ({ rows }) => ({
      conflict_id: randomUUID(),
      evidence: JSON.stringify([{ note: "observed" }]),
      selected_claim_ids: [rows.get("public.eve_shared_context_claims")?.id],
    }),
    "public.external_identifiers": ({ rows, marker }) => ({
      source: marker,
      external_id: `${marker}-external`,
      target_type: "donor",
      target_id: rows.get("public.donors")?.id,
      donor_id: rows.get("public.donors")?.id,
    }),
    "private.sealed_care_cases": ({ staff: lead, marker }) => ({
      purpose: `${marker} sealed case`,
      created_by: lead.user,
    }),
    "private.sealed_care_emergencies": ({ operator, marker }) => ({
      user_id: operator.user,
      reason: `${marker} was in danger and nobody answered`,
      ...dayFromNow(),
    }),
    "private.sealed_care_emergency_reviews": ({ rows }) => ({
      case_id: rows.get("private.sealed_care_cases")?.id,
    }),
    "private.sealed_care_entries": ({ rows, staff: lead, marker }) => ({
      case_id: rows.get("private.sealed_care_cases")?.id,
      entry_no: 1,
      author_user_id: lead.user,
      author_name_snapshot: `${marker} person`,
      content: `${marker} sealed note`,
    }),
    "private.sealed_care_files": ({ rows, staff: lead, marker }) => ({
      file_id: rows.get("kept case file")?.id,
      case_id: rows.get("private.sealed_care_cases")?.id,
      file_name: `${marker} letter.pdf`,
      content_type: "application/pdf",
      byte_size: 1024,
      added_by: lead.user,
      added_by_name_snapshot: `${marker} person`,
    }),
    "private.sealed_care_intake_messages": ({ rows, marker }) => ({
      intake_id: rows.get("private.sealed_care_intakes")?.id,
      message_no: 1,
      kind: "received",
      author_name: `${marker} person`,
      body_text: `${marker} sealed message`,
      original: "{}",
    }),
    "private.sealed_care_intakes": ({ staff: sender, marker }) => ({
      conversation_id: `${marker}-handed-over`,
      subject: `${marker} sealed conversation`,
      sender_email: `${marker}@field.example.test`,
      transferred_by: sender.user,
      support_record: "{}",
    }),
    "private.sealed_care_log": ({ rows, staff: lead }) => ({
      case_id: rows.get("private.sealed_care_cases")?.id,
      actor_user_id: lead.user,
      action: "case_started",
    }),
    "private.sealed_care_participants": ({ staff: lead }) => ({
      user_id: lead.user,
      care_role: "lead",
      added_by: lead.user,
    }),
    "private.sealed_care_receivers": ({ staff: receiver }) => ({
      user_id: receiver.user,
      named_by: receiver.user,
    }),
    "public.gift_disputes": ({ side }) => ({
      provider_account_ref: side.account,
      livemode: false,
      payment_intent_id: "pi_sweep",
      dispute_id: "dp_sweep",
      last_event_id: randomUUID(),
    }),
    "public.gift_receipt_facts": ({ rows }) => ({
      issuer_country_code: "US",
      lines_snapshot: JSON.stringify([{ amount: 1 }]),
      donor_id: rows.get("public.donors")?.id,
    }),
    "public.giving_source_codes": ({ marker }) => ({
      code: marker.toLowerCase(),
    }),
    "public.giving_target_entity_locks": ({ rows }) => ({
      fund_id: rows.get("public.funds")?.id,
    }),
    "public.media_assets": image,
    "public.media_purge_claims": ({ rows }) => ({
      claim_kind: "staging",
      asset_id: rows.get("public.media_assets")?.id,
    }),
    "public.media_uses": ({ rows }) => ({
      asset_id: rows.get("public.media_assets")?.id,
      care_private_note_id: rows.get("public.member_care_private_notes")?.id,
    }),
    "public.member_care_private_notes": ({ marker }) => ({
      content: `${marker} private care note`,
    }),
    "public.membership_invitations": ({ marker }) => ({
      email: `${marker.toLowerCase()}-invited@example.test`,
      purpose: "member_invite",
      role: "staff",
      staff_role: "finance",
      delivery_mode: "email",
      issuance_key: null,
      verifier_digest_version: 1,
      verifier_digest: Buffer.alloc(32, 1),
      selector: randomUUID().replaceAll("-", ""),
      status: "issued",
    }),
    "public.payment_event_cases": () => ({
      provenance: "event",
      event_id: randomUUID(),
      kind: "unmatched_payment",
    }),
    "public.ministry_media_uploads": ({ rows, missionary }) => ({
      asset_id: rows.get("missionary photo")?.id,
      ministry_assignment_id: rows.get("public.missionaries")?.id,
      created_by: missionary.user,
    }),
    "public.ministry_profile_revisions": ({ missionary }) => ({
      author_user_id: missionary.user,
      review_state: "submitted",
    }),
    "public.pdf_template_artifacts": ({ marker }) => ({
      storage_path: `${marker.toLowerCase()}/artifact.pdf`,
    }),
    "public.post_comments": ({ rows, marker }) => ({
      post_id: rows.get("approved update")?.id,
      content: `${marker} comment`,
    }),
    "public.posts": ({ rows, marker, missionary }) => ({
      missionary_id: missionary.user,
      ministry_assignment_id: rows.get("public.missionaries")?.id,
      author_user_id: missionary.user,
      title: `${marker} update`,
      content: `${marker} ministry update`,
      status: "published",
    }),
    "public.protected_action_links": () => ({
      kind: "invitation",
      status: "issued",
      selector: hexDigest().slice(0, 43),
      verifier_digest_version: 1,
    }),
    "public.publish_intents": ({ marker }) => ({
      request_key: randomUUID(),
      request_fingerprint: hexDigest(),
      page_doc_id: randomUUID(),
      page_version_id: randomUUID(),
      page_path: `/${marker.toLowerCase()}`,
      subject_kind: "standard",
      expected_page_head_revision: 0,
      status: "fulfilled",
      fulfilled_at: minutesFromNow(0),
      fulfil_digest: hexDigest(),
    }),
    "public.recurring_pause_events": ({ rows }) => ({
      group_id: rows.get("paused gift")?.id,
      cohort_id: rows.get("paused gift card")?.id,
      kind: "opened",
      starts_on: minutesFromNow(0),
      by_kind: "system",
    }),
    "public.recurring_pm_setups": ({ side, donor }) => ({
      binding_id: side.binding,
      provider_account_id: side.account,
      livemode: false,
      req_user_id: donor.user,
      status: "created",
      setup_intent_id: `seti_${hexDigest()}`,
    }),
    "public.email_inbound_messages": () => ({
      routing_failure_dispatch_id: randomUUID(),
    }),
    "public.recurring_cohorts": ({ side }) => ({
      binding_id: side.binding,
      provider_account_id: side.account,
      livemode: false,
      ctrl_state: "managed",
    }),
    "public.recurring_groups": ({ rows, side }) => ({
      donor_id: rows.get("public.donors")?.id,
      binding_id: side.binding,
      provider_account_id: side.account,
      livemode: false,
      is_anonymous: false,
      needs_proof: false,
      commitment_status: "active",
    }),
    "public.recurring_invoices": ({ rows }) => ({
      donation_id: rows.get("public.donations")?.id,
    }),
    "public.recurring_lines": ({ rows }) => ({
      missionary_id: rows.get("public.missionaries")?.id,
      status: "active",
    }),
    "public.recurring_line_terms": ({ rows, cents }) => ({
      missionary_id: rows.get("public.missionaries")?.id,
      by_kind: "intake",
      amount_cents: cents,
    }),
    "public.missionary_tasks": ({ rows, marker, missionary }) => ({
      missionary_id: missionary.user,
      ministry_assignment_id: rows.get("public.missionaries")?.id,
      donor_id: rows.get("public.donors")?.id,
      title: `${marker} task`,
    }),
    "public.recurring_execution_legs": ({ side }) => ({
      is_current: true,
      p_status: "active",
      provider_account_id: side.account,
      livemode: false,
      sub_id: `sub_${hexDigest()}`,
    }),
    "public.signed_in_repeat_checks": () => ({
      checked_at: minutesFromNow(0),
      expires_at: minutesFromNow(5),
      outcome: "check_unavailable",
    }),
    "public.site_domains": ({ rows, marker }) => ({
      host: `${marker.toLowerCase()}.example.org`,
      site_id: rows.get("public.sites")?.id,
      surfaces: ["website"],
      ...everyDomainProof(),
    }),
    "public.site_domain_verification_attempts": ({ rows, marker }) => ({
      host: `new-${marker.toLowerCase()}.example.org`,
      challenge_record_name: `_asym-verify.new-${marker.toLowerCase()}.example.org`,
      challenge_token: `asym-verify=${hexDigest()}`,
      site_id: rows.get("public.sites")?.id,
      surfaces: ["website"],
      started_by_kind: "operator",
    }),
    "public.site_releases": ({ rows, marker }) => ({
      doc_kind: "page",
      doc_id: rows.get("public.publish_intents")?.page_doc_id,
      doc_version_id: rows.get("public.publish_intents")?.page_version_id,
      path: `/${marker.toLowerCase()}`,
      subject_kind: "standard",
      body: { heading: `${marker} published page` },
    }),
    "public.site_release_heads": ({ rows, marker }) => ({
      doc_kind: "page",
      doc_id: rows.get("public.site_releases")?.doc_id,
      status: "live",
      path: `/${marker.toLowerCase()}`,
      release_id: rows.get("public.site_releases")?.id,
    }),
    "public.sites": ({ marker }) => ({
      name: `${marker} site`,
      is_default: true,
      status: "active",
      primary_domain: `${marker.toLowerCase()}.example.org`,
    }),
    "public.staged_gift_holds": ({ side }) => ({
      legal_entity_id: side.entity,
    }),
    "public.stripe_connect_events": ({ side }) => ({
      provider_account_id: side.account,
    }),
    "public.support_agents": ({ staff: agent }) => ({
      user_id: agent.user,
      is_active: true,
    }),
    "public.support_automation_rules": () => ({
      actions: JSON.stringify([{ type: "assign" }]),
      conditions: "[]",
    }),
    "public.support_conversations": ({ marker }) => ({
      external_contact_email: `${marker.toLowerCase()}-contact@example.test`,
      first_message_at: "2026-01-05T09:00:00Z",
      last_message_at: "2026-01-05T09:00:00Z",
      last_message_direction: "inbound",
    }),
    "public.support_inboxes": ({ marker }) => ({
      inbound_address: `${marker.toLowerCase()}-in@example.test`,
      from_address: `${marker.toLowerCase()}-from@example.test`,
      from_name: marker,
    }),
    "public.support_teams": ({ marker }) => ({ initials: marker.slice(0, 2) }),
    "public.tenant_fee_cover_config": ({ year }) => ({
      method: "card",
      enabled: true,
      rate_bps: 220,
      mode: "optional_opt_in",
      revision: year,
    }),
    "private.processor_payouts": ({ rows, marker, cents }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      payout_id: `po_${marker}`,
      revision: 1,
      amount: cents,
      currency: "usd",
      status: "paid",
      destination_id: `ba_${marker}`,
      evidence_sha256: hexDigest(),
    }),
    "private.settlement_accounts": ({ side }) => ({
      legal_entity_id: side.entity,
      provider_account_id: side.account,
      livemode: false,
    }),
    "private.settlement_components": ({ rows, marker, cents }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      component_id: `txn_${marker}`,
      revision: 1,
      amount: cents,
      fee: 0,
      net: cents,
      currency: "usd",
      fee_parts: "[]",
      evidence_sha256: hexDigest(),
    }),
    "private.settlement_debit_reads": ({ rows }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      payout_id: rows.get("private.processor_payouts")?.payout_id,
      payout_revision: 1,
      component_id: rows.get("private.settlement_components")?.component_id,
      component_revision: 1,
      evidence_sha256: hexDigest(),
    }),
    "private.settlement_balance_pages": ({ rows }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      page: 1,
      pins: "[]",
    }),
    "private.settlement_balance_windows": ({ rows, cents }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      read_started_at: rows.get("private.settlement_balance_pages")
        ?.read_started_at,
      pages: 1,
      currency: "usd",
      balance_type: "payments",
      from_at: "2026-01-01T00:00:00Z",
      until_at: "2026-02-01T00:00:00Z",
      movement_count: 1,
      amount: cents,
      fee: 0,
      net: cents,
      unclassified: 0,
      classifications: "[]",
      transfers: JSON.stringify({ external: { count: 1 } }),
      evidence_sha256: hexDigest(),
    }),
    "private.settlement_member_lists": ({ rows }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      payout_id: rows.get("private.processor_payouts")?.payout_id,
    }),
    "private.settlement_snapshots": ({ rows, cents }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      payout_id: rows.get("private.processor_payouts")?.payout_id,
      revision: 1,
      payout_revision: 1,
      member_count: 1,
      amount: cents,
      fee: 0,
      net: cents,
      problems: "{debit_missing}",
      pages: 1,
      evidence_sha256: hexDigest(),
    }),
    "private.settlement_snapshot_members": ({ rows }) => ({
      settlement_account_id: rows.get("private.settlement_accounts")?.id,
      payout_id: rows.get("private.processor_payouts")?.payout_id,
      snapshot_revision: 1,
      component_id: rows.get("private.settlement_components")?.component_id,
      component_revision: 1,
    }),
  }),
);

const release = (
  organization: Organization,
  path: string,
  values?: Row,
): Row => ({
  intent_id: randomUUID(),
  doc_kind: "page",
  doc_id: randomUUID(),
  doc_version_id: randomUUID(),
  path,
  body: { heading: `${organization.marker} published page` },
  ...(values ?? { subject_kind: "standard" }),
});

const releaseHead = ({ rows }: Organization, name: string): Row => {
  const { id, doc_kind, doc_id, path } = rows.get(name) ?? {};

  return { release_id: id, doc_kind, doc_id, path, status: "live" };
};

const caseFile = ({ staff: actor }: Organization): Row => ({
  id: randomUUID(),
  kind: "sealed_care_file",
  bucket: "private-files",
  file_name: "case-file",
  content_type: "application/pdf",
  byte_size: 1024,
  retention_class: "sealed_care_case",
  created_by: actor.user,
  upload_ends_at: minutesFromNow(60),
});

const kept = (): Row => ({
  status: "ready",
  sha256: hexDigest(),
  object_generation: "1",
  ready_at: minutesFromNow(0),
});

const NAMED_ROWS: [string, string, (organization: Organization) => Row][] = [
  [
    "kept case file",
    "private.stored_files",
    (organization) => ({ ...caseFile(organization), ...kept() }),
  ],
  [
    "people import switch",
    "public.imports_migration_switch_changes",
    ({ operator }) => ({
      ...runEvidence,
      target: "people_import",
      was_on: false,
      is_on: true,
      operator_id: operator.user,
    }),
  ],
  ["standing legal hold", "public.imports_migration_legal_holds", ministryHold],
  [
    "erased person",
    "public.parties",
    () => ({
      display_name: "Erased",
      party_kind: "person",
      party_kind_source: "staff",
      security_level: "standard",
      security_level_source: "manual",
    }),
  ],
  [
    "duplicate partner party",
    "public.parties",
    ({ marker }) => ({
      display_name: `${marker} duplicate partner`,
      party_kind: "person",
      party_kind_source: "staff",
      security_level: "standard",
      security_level_source: "manual",
    }),
  ],
  [
    "duplicate partner donor",
    "public.donors",
    ({ rows, marker }) => ({
      party_id: rows.get("duplicate partner party")?.id,
      name: `${marker} duplicate partner`,
      type: "individual",
    }),
  ],
  ["put away expense", "private.expense_claims", () => ({})],
  ["missionary photo", "public.media_assets", image],
  ["donor photo", "public.media_assets", image],
  ["approved photo", "public.media_assets", image],
  ["unused photo", "public.media_assets", image],
  [
    "website upload",
    "public.media_assets",
    ({ staff: uploader }) => ({
      created_by: uploader.user,
      status: "uploading",
      declared_byte_size: 1024,
      declared_mime_type: "image/png",
    }),
  ],
  [
    "care image",
    "public.media_assets",
    (organization) => ({
      ...image(organization),
      care_purpose: "care-note",
      created_by: organization.staff.user,
    }),
  ],
  [
    "approved update",
    "public.posts",
    (organization) => ({
      ...EXPLICIT.get("public.posts")?.(organization),
      review_state: "approved",
      media: JSON.stringify([
        {
          type: "image",
          url: `/api/media/${readRowId(organization.rows.get("missionary photo"))}`,
        },
      ]),
    }),
  ],
  [
    "approved profile",
    "public.ministry_profile_revisions",
    ({ rows, marker, missionary }) => ({
      author_user_id: missionary.user,
      ministry_assignment_id: rows.get("public.missionaries")?.id,
      photo_asset_id: rows.get("approved photo")?.id,
      review_state: "approved",
      display_name: `${marker} worker`,
      tagline: `${marker} tagline`,
      story: `${marker} story`,
    }),
  ],
  [
    "approved photo use",
    "public.media_uses",
    ({ rows }) => ({
      asset_id: rows.get("approved photo")?.id,
      profile_revision_id: rows.get("approved profile")?.id,
    }),
  ],
  [
    "legacy gift",
    "public.donations",
    ({ rows, year }) => ({
      amount: 17,
      currency: "usd",
      status: "completed",
      intake_format: "legacy_header",
      donor_id: rows.get("public.donors")?.id,
      missionary_id: rows.get("public.missionaries")?.id,
      gift_date: `${year}-06-15`,
    }),
  ],
  [
    "first legacy gift",
    "public.donations",
    ({ rows, year }) => ({
      id: sortsFirst(),
      amount: 19,
      currency: "usd",
      status: "completed",
      intake_format: "legacy_header",
      donor_id: rows.get("public.donors")?.id,
      missionary_id: rows.get("public.missionaries")?.id,
      gift_date: `${year}-06-14`,
    }),
  ],
  [
    "first pledge",
    "public.donor_pledges",
    (organization) => ({
      ...EXPLICIT.get("public.donor_pledges")?.(organization),
      id: sortsFirst(),
    }),
  ],
  [
    "first ticket",
    "public.support_tickets",
    ({ marker }) => ({ id: sortsFirst(), public_id: `${marker} first ticket` }),
  ],
  [
    "other task",
    "public.missionary_tasks",
    (organization) => ({
      ...EXPLICIT.get("public.missionary_tasks")?.(organization),
      title: `${organization.marker} other task`,
    }),
  ],
  [
    "task receipt",
    "public.crm_command_logs",
    ({ rows, missionary }) => ({
      actor_user_id: missionary.user,
      idempotency_key: randomUUID(),
      request_id: randomUUID(),
      action: "missionary.task.edit",
      resource_type: "missionary_task",
      resource_id: rows.get("other task")?.id,
      status: "succeeded",
    }),
  ],
  [
    "closed fund",
    "public.funds",
    ({ side, marker }) => ({
      legal_entity_id: side.entity,
      name: `${marker} closed fund`,
      fund_kind: "organization",
      fund_code: `${marker.toLowerCase()}-closed`,
      public_visibility: "listed",
      is_active: false,
    }),
  ],
  [
    "paused gift",
    "public.recurring_groups",
    (organization) => ({
      ...EXPLICIT.get("public.recurring_groups")?.(organization),
      key_digest: hexDigest(),
    }),
  ],
  [
    "paused gift card",
    "public.recurring_cohorts",
    (organization) => ({
      ...EXPLICIT.get("public.recurring_cohorts")?.(organization),
      group_id: organization.rows.get("paused gift")?.id,
    }),
  ],
  [
    "paused gift dates",
    "public.recurring_schedule_epochs",
    ({ rows }) => ({ cohort_id: rows.get("paused gift card")?.id }),
  ],
  [
    "paused gift subscription",
    "public.recurring_execution_legs",
    (organization) => ({
      ...EXPLICIT.get("public.recurring_execution_legs")?.(organization),
      cohort_id: organization.rows.get("paused gift card")?.id,
    }),
  ],
  [
    "legacy adjustment",
    "public.contribution_adjustments",
    ({ rows }) => ({
      donation_id: rows.get("legacy gift")?.id,
      status: "applied",
      effective_values: { missionaryId: rows.get("public.missionaries")?.id },
    }),
  ],
];

const bankFile = ({ marker, staff: actor }: Organization): Row => ({
  id: randomUUID(),
  kind: "bank_statement",
  bucket: "private-files",
  file_name: `${marker} statement.csv`,
  content_type: "text/csv",
  byte_size: 1024,
  retention_class: "bank_statement_evidence",
  created_by: actor.user,
  upload_ends_at: minutesFromNow(60),
});

const openingFile = (organization: Organization): Row => ({
  ...bankFile(organization),
  kind: "opening_evidence",
  file_name: "opening-evidence.csv",
  retention_class: "opening_balance_evidence",
});

const LATE_ROWS: typeof NAMED_ROWS = [
  [
    "repaired integrity case",
    "private.field_account_integrity_events",
    (organization) => ({
      ...missingGiftFound(organization),
      number: 2,
      kind: "repaired",
      previous_kind: "opened",
      recorded_by: organization.finance.user,
      recorded_by_assignment_id: organization.finance.assignment,
      command_id: randomUUID(),
      correlation_id: randomUUID(),
    }),
  ],
  [
    "first inbound email",
    "public.email_inbound_messages",
    () => ({ id: sortsFirst(), resend_email_id: randomUUID() }),
  ],
  [
    "inbound body dispatch",
    "public.workflow_dispatch_requests",
    () => {
      const message = `f${randomUUID().slice(1)}`;

      return {
        product_area: "email",
        workflow_name: "email/inbound-email.process.requested",
        subject_type: "email_inbound_message",
        subject_id: message,
        idempotency_key: `inbound-email-row/${message}`,
        status: "dispatched",
        created_at: minutesFromNow(-5),
      };
    },
  ],
  [
    "failed inbound body",
    "public.email_inbound_messages",
    ({ rows }) => ({
      id: rows.get("inbound body dispatch")?.subject_id,
      initial_dispatch_request_id: rows.get("inbound body dispatch")?.id,
      resend_email_id: randomUUID(),
      body_retrieval_status: "failed",
      body_retrieval_error: "inbound_receiving_key_gone",
      body_retrieval_attempts: 1,
    }),
  ],
  ["opening file to keep", "private.stored_files", openingFile],
  [
    "kept opening file",
    "private.stored_files",
    (organization) => ({
      ...openingFile(organization),
      status: "ready",
      sha256: hexDigest(),
      object_generation: "1",
      ready_at: minutesFromNow(0),
    }),
  ],
  [
    "live opening file",
    "private.accounting_opening_files",
    ({ rows, side, staff: actor, marker }) => ({
      legal_entity_id: side.entity,
      file_id: rows.get("kept opening file")?.id,
      shows: "other_record",
      label: `${marker} count of the bank`,
      kept_by: actor.user,
      kept_by_assignment_id: actor.assignment,
    }),
  ],
  [
    "import with a read file",
    "public.imports_migration_imports",
    () => ({
      ...runEvidence,
      kind: "people_import",
      retention_class: "import_draft",
    }),
  ],
  [
    "read import file",
    "public.imports_migration_uploads",
    (organization) => sentFile(organization, "import with a read file"),
  ],
  [
    "conversation of a sealed case",
    "private.sealed_care_intakes",
    (organization) => ({
      ...EXPLICIT.get("private.sealed_care_intakes")?.(organization),
      conversation_id: `${organization.marker}-of-a-case`,
      case_id: organization.rows.get("private.sealed_care_cases")?.id,
      linked_by: organization.staff.user,
      linked_at: "2026-01-15",
    }),
  ],
  ["bank file to import", "private.stored_files", bankFile],
  ["case file to add", "private.stored_files", caseFile],
  [
    "kept bank file",
    "private.stored_files",
    (organization) => ({ ...bankFile(organization), ...kept() }),
  ],
  [
    "live bank statement",
    "private.bank_statements",
    (organization) => ({
      ...accountOf(organization.rows),
      statement_id: randomUUID(),
      file_id: organization.rows.get("kept bank file")?.id,
      file_sha256: organization.rows.get("kept bank file")?.sha256,
      reading: {},
      first_date: "2026-03-01",
      last_date: "2026-03-31",
      row_count: 1,
      new_count: 1,
      changed_count: 0,
      repeated_count: 0,
      accepts_changes: false,
      imported_by: organization.staff.user,
      imported_by_assignment_id: organization.staff.assignment,
    }),
  ],
  [
    "live bank row",
    "private.bank_evidence_observations",
    (organization) => ({
      ...accountOf(organization.rows),
      statement_id: organization.rows.get("live bank statement")?.statement_id,
      source_lane: "statement_import",
      standing: "observed",
      booking_status: "posted",
      bank_date: "2026-03-15",
      direction: "money_in",
      amount_minor: organization.cents,
      description: `${organization.marker} deposit`,
      row_number: 1,
      row_sha256: hexDigest(),
      row_place: 1,
    }),
  ],
  [
    "own care emergency",
    "private.sealed_care_emergencies",
    ({ staff: carer, marker }) => ({
      user_id: carer.user,
      reason: `${marker} needs help and no lead is left`,
      ...dayFromNow(),
    }),
  ],
  [
    "care case without a lead",
    "private.sealed_care_cases",
    ({ operator, marker }) => ({
      purpose: `${marker} case without a lead`,
      created_by: operator.user,
    }),
  ],
  [
    "own care emergency review",
    "private.sealed_care_emergency_reviews",
    ({ rows }) => ({
      emergency_id: rows.get("own care emergency")?.id,
      case_id: rows.get("care case without a lead")?.id,
    }),
  ],
  [
    "monthly follow-up",
    "public.mission_control_attention_items",
    ({ rows, marker }) => ({
      dedupe_key: `task-attention:${marker}`,
      issue_type: "recurring_reconciliation",
      last_seen_at: "2026-02-15T12:00:00Z",
      summary: `${marker} payment to review`,
      task_id: rows.get("public.mission_control_tasks")?.id,
    }),
  ],
  [
    "receipt delivery",
    "public.email_send_logs",
    ({ rows, marker }) => ({
      purpose: "receipt",
      source_kind: "staged_gift",
      source_id: rows.get("posted staged gift")?.id,
      staged_gift_id: rows.get("posted staged gift")?.id,
      recipient_kind: "donor",
      recipient_id: rows.get("public.donors")?.id,
      status: "unknown",
      idempotency_key: `${marker} receipt ${hexDigest()}`,
      request_digest: hexDigest(),
      consent: {},
      metadata: {},
    }),
  ],
  [
    "receipt resend",
    "public.email_send_logs",
    ({ rows, marker }) => ({
      purpose: "receipt",
      source_kind: "staged_gift",
      source_id: rows.get("public.staged_gifts")?.id,
      staged_gift_id: rows.get("public.staged_gifts")?.id,
      recipient_kind: "donor",
      recipient_id: rows.get("public.donors")?.id,
      status: "failed",
      idempotency_key: `${marker} receipt ${hexDigest()}`,
      request_digest: hexDigest(),
      resend_of: rows.get("receipt delivery")?.id,
      consent: {},
      metadata: {},
    }),
  ],
  [
    "budget permission",
    "public.eve_policy_permission_grants",
    ({ operator }) => ({
      profile_id: operator.user,
      permission: "budget.emergency_override",
      is_active: true,
    }),
  ],
  [
    "finance legal entities",
    "authz.assignment_legal_entity_grants",
    ({ finance }) => ({
      assignment_id: finance.assignment,
      scope: "all_legal_entities",
    }),
  ],
  [
    "home domain",
    "public.site_domains",
    (organization) => ({
      host: homeHost(organization),
      surfaces: ["donor_account"],
      ...everyDomainProof(),
    }),
  ],
  [
    "address source",
    "public.site_releases",
    (organization) =>
      release(organization, `/archive-${randomUUID()}`, {
        subject_kind: "standard",
        reach: "listed",
        body: { title: "Archive" },
      }),
  ],
  [
    "address target",
    "public.site_releases",
    (organization) =>
      release(organization, `/guide-${randomUUID()}`, {
        subject_kind: "standard",
        reach: "listed",
        body: { title: "Donor guide" },
      }),
  ],
  [
    "address source head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "address source"),
  ],
  [
    "address target head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "address target"),
  ],
  [
    "home page",
    "public.site_releases",
    (organization) => release(organization, "/"),
  ],
  [
    "worker page",
    "public.site_releases",
    (organization) =>
      release(organization, "/worker", {
        subject_kind: "missionary",
        ministry_assignment_id: organization.rows.get("public.missionaries")
          ?.id,
      }),
  ],
  [
    "project page",
    "public.site_releases",
    (organization) =>
      release(organization, "/project", {
        subject_kind: "project",
        fund_id: organization.rows.get("public.funds")?.id,
      }),
  ],
  [
    "closed fund page",
    "public.site_releases",
    (organization) =>
      release(organization, "/closed", {
        subject_kind: "project",
        fund_id: organization.rows.get("closed fund")?.id,
      }),
  ],
  [
    "trail parent page",
    "public.site_releases",
    (organization) =>
      release(organization, `/trail-${organization.marker.toLowerCase()}`, {
        subject_kind: "standard",
        body: { title: `${organization.marker} section` },
      }),
  ],
  [
    "nested page",
    "public.site_releases",
    (organization) =>
      release(
        organization,
        `/trail-${organization.marker.toLowerCase()}/child`,
        {
          subject_kind: "standard",
          body: { title: `${organization.marker} child` },
        },
      ),
  ],
  [
    "home page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "home page"),
  ],
  [
    "worker page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "worker page"),
  ],
  [
    "project page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "project page"),
  ],
  [
    "closed fund page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "closed fund page"),
  ],
  [
    "trail parent page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "trail parent page"),
  ],
  [
    "nested page head",
    "public.site_release_heads",
    (organization) => releaseHead(organization, "nested page"),
  ],
];

export function seededRow(organization: Organization, name: string): Row {
  const row = organization.rows.get(name);

  if (row === undefined) {
    throw new Error(
      `The sweep seeded no ${name} row for ${organization.marker}: ${organization.unfilled.join(" ## ")}`,
    );
  }

  return row;
}

async function insertFieldAccountEntries(
  db: pg.Client,
  organization: Organization,
) {
  const { rows } = await db.query(
    `WITH pair AS (
       INSERT INTO private.field_account_entries
         (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
          posted_gift_line_id, side, field_account_id, amount_minor)
       SELECT c.tenant_id, c.legal_entity_id, c.currency, c.occurrence_id, c.posted_gift_id,
              c.posted_gift_line_id, leg.side, leg.account, leg.sign * l.amount
         FROM private.field_account_coverage AS c
         JOIN public.posted_gift_lines AS l
           ON l.tenant_id = c.tenant_id AND l.id = c.posted_gift_line_id
        CROSS JOIN (VALUES ('account', $3::uuid, 1), ('control', NULL, -1)) AS leg(side, account, sign)
        WHERE c.tenant_id = $1 AND c.occurrence_id = $2 AND c.source_kind = 'line'
       RETURNING *
     )
     SELECT to_jsonb(pair) AS row FROM pair WHERE side = 'account'`,
    [
      organization.side.tenant,
      seededRow(organization, "private.field_account_coverage").occurrence_id,
      seededRow(organization, "private.field_accounts").id,
    ],
  );

  organization.rows.set(
    "private.field_account_entries",
    readRow(readRow(rows[0]).row),
  );
}

const PAYOUT_IN_THE_BOOKS: (typeof NAMED_ROWS)[number] = [
  "payout in the books",
  "private.accounting_posting_intents",
  ({ rows }) => {
    const snapshot = rows.get("private.settlement_snapshots");

    return {
      ...rows.get("private.accounting_posting_intents"),
      id: randomUUID(),
      command_id: randomUUID(),
      source_event: "payout_left",
      payout_round: 1,
      source_revision: rows.get("private.processor_payouts")?.revision,
      source_fact_id: randomUUID(),
      posted_gift_id: null,
      settlement_account_id: snapshot?.settlement_account_id,
      payout_id: snapshot?.payout_id,
      snapshot_revision: snapshot?.revision,
    };
  },
];

const PAYOUT_WITHOUT_A_LIST: (typeof NAMED_ROWS)[number] = [
  "payout without a list",
  "private.accounting_posting_intents",
  (organization) => ({
    ...organization.rows.get("payout in the books"),
    id: randomUUID(),
    command_id: randomUUID(),
    source_fact_id: randomUUID(),
    payout_id: `po_${organization.marker.toLowerCase()}_by_hand`,
    snapshot_revision: null,
  }),
];

async function seedMembership(
  db: pg.Client,
  side: Side,
  user: string,
  membershipRole: "donor" | "missionary",
) {
  return readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, $3, true) RETURNING id`,
        [user, side.tenant, membershipRole],
      )
    ).rows[0],
  );
}

async function insertCopies(
  db: pg.Client,
  tables: TenantTables,
  organization: Organization,
  prefix: string,
  copies: [string, () => Row][],
) {
  for (const [table, changes] of copies) {
    const row = { ...seededRow(organization, table), ...changes() };

    if (row.command_id !== undefined) {
      row.command_id = randomUUID();
    }

    const inserted = await insertRow(
      db,
      tables,
      organization,
      table,
      row,
      `${prefix} ${table}`,
    );

    if (!inserted.ok) {
      throw new Error(`${prefix} ${table}: ${refusal(inserted)}`);
    }
  }
}

async function insertCardFinding(
  db: pg.Client,
  tables: TenantTables,
  organization: Organization,
) {
  const claim = { claim_id: randomUUID() };

  const { legal_entity_id, version, currency, amount_minor } = seededRow(
    organization,
    "private.expense_claim_versions",
  );

  await insertCopies(db, tables, organization, "paid by card", [
    ["private.expense_claims", () => ({ id: claim.claim_id })],
    ["private.expense_claim_versions", () => claim],
    ["private.expense_claim_items", () => claim],
    ["private.expense_submissions", () => ({ ...claim, id: randomUUID() })],
    [
      "private.expense_decisions",
      () => ({
        ...claim,
        id: randomUUID(),
        disposition: "rejected",
        note: "The organization paid this by card.",
      }),
    ],
  ]);

  return await insertRow(
    db,
    tables,
    organization,
    "private.expense_card_findings",
    {
      ...claim,
      legal_entity_id,
      version,
      item: 1,
      currency,
      amount_minor,
      evidence: "recorded_by_reviewer",
    },
  );
}

async function insertLaterPackage(
  db: pg.Client,
  tables: TenantTables,
  organization: Organization,
) {
  const claim = { claim_id: randomUUID() };
  const snapshot = randomUUID();
  const owed = randomUUID();
  const later = randomUUID();

  const copies: [string, () => Row][] = [
    ["private.expense_claims", () => ({ id: claim.claim_id })],
    ["private.expense_claim_versions", () => claim],
    ["private.expense_claim_items", () => claim],
    ["private.expense_submissions", () => ({ ...claim, id: randomUUID() })],
    ["private.expense_decisions", () => ({ ...claim, id: randomUUID() })],
    ["private.approved_expense_snapshots", () => ({ ...claim, id: snapshot })],
    [
      "private.reimbursement_obligations",
      () => ({ id: owed, approved_snapshot_id: snapshot }),
    ],
    [
      "private.reimbursement_packages",
      () => ({
        ...packageOf(
          organization.rows,
          organization.rows.get("later private.reimbursement_obligations"),
        ),
        id: later,
        number: 2,
        recorded_at: minutesFromNow(1),
      }),
    ],
    [
      "private.reimbursement_package_items",
      () => ({ package_id: later, obligation_id: owed }),
    ],
  ];

  await insertCopies(db, tables, organization, "later", copies);
}

async function insertFundMapping(db: pg.Client, organization: Organization) {
  const { side, rows, marker } = organization;

  const destination = {
    destination: "core_ledger",
    source_family: "posted_contributions",
    contract_version: 1,
  };

  const assignment = {
    missionary_id: seededRow(organization, "public.missionaries").id,
    fund_id: seededRow(organization, "closed fund").id,
  };

  const content = JSON.stringify({
    ...destination,
    policy: { version: 1 },
    note: `${marker} mapping`,
    assignments: [assignment],
  });

  const inserted = await db.query(
    `WITH new_version AS (
       INSERT INTO private.accounting_mapping_versions
         (tenant_id, legal_entity_id, destination, source_family, version, replaces_version,
          contract_version, policy_version, content, content_sha256, effective_from,
          activated_at, activated_by, activated_by_assignment_id, command_id)
       VALUES ($1, $2, $3, $4, 1, 0, $5, 1, $6, $7, now(), now(), $8, $9, $10)
       RETURNING *
     ), new_assignment AS (
       INSERT INTO private.accounting_mapping_assignments
         (tenant_id, legal_entity_id, destination, source_family, version, missionary_id, fund_id)
       VALUES ($1, $2, $3, $4, 1, $11, $12)
       RETURNING *
     )
     SELECT to_jsonb(new_version) AS version, to_jsonb(new_assignment) AS assignment
       FROM new_version, new_assignment`,
    [
      side.tenant,
      side.entity,
      ...Object.values(destination),
      content,
      createHash("sha256").update(content).digest("hex"),
      organization.staff.user,
      organization.staff.assignment,
      randomUUID(),
      ...Object.values(assignment),
    ],
  );

  const { version, assignment: assigned } = readRow(inserted.rows[0]);
  rows.set("private.accounting_mapping_versions", readRow(version));
  rows.set("private.accounting_mapping_assignments", readRow(assigned));
}

async function insertPassedBookCheck(
  db: pg.Client,
  organization: Organization,
) {
  const { side, rows, marker, staff: actor } = organization;

  const content = JSON.stringify({
    note: `${marker} check`,
    findings: [],
    settled_before: [],
  });

  const inserted = await db.query(
    `INSERT INTO private.accounting_book_checks AS kept
       (tenant_id, legal_entity_id, native_preparation, sequence, kind, database_identity,
        reason, content, content_sha256, recorded_at, recorded_by, recorded_by_assignment_id,
        command_id)
     VALUES ($1, $2, 1, 1, 'passed', private.database_identity(), $3, $4, $5, now(), $6, $7, $8)
     RETURNING to_jsonb(kept) AS row`,
    [
      side.tenant,
      side.entity,
      `${marker} looked at these months`,
      content,
      createHash("sha256").update(content).digest("hex"),
      actor.user,
      actor.assignment,
      randomUUID(),
    ],
  );

  rows.set(
    "private.accounting_book_checks",
    readRow(readRow(inserted.rows[0]).row),
  );
}

async function postGift(
  db: pg.Client,
  { side, operator }: Organization,
  donationId: string,
) {
  const by = { ...operator, tenant: side.tenant };
  const staged = readRowId(await giftOf(db, donationId));

  const holds = await db.query(
    "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND resolved_at IS NULL",
    [staged],
  );

  const command = async (sql: string, values: unknown[]) => {
    const done = await asCaller(db, by, sql, values);
    await role(db, null);

    if (!done.ok) {
      throw new Error(`The sweep could not post its gift: ${done.message}`);
    }
  };

  for (const hold of readRows(holds.rows)) {
    await command("SELECT public.resolve_gift_hold($1, $2, $3)", [
      side.tenant,
      readRowId(hold),
      "Reviewed for the foreign ID sweep",
    ]);
  }

  await command(
    `SELECT public.approve_and_post_staged_gift($1, $2,
              (SELECT updated_at FROM public.staged_gifts WHERE id = $2), $3, $4)`,
    [side.tenant, staged, randomUUID(), "Posted for the foreign ID sweep"],
  );
}

async function keepRow(
  db: pg.Client,
  organization: Organization,
  name: string,
  table: string,
  column: string,
  value: unknown,
) {
  const { rows } = await db.query(
    `SELECT to_jsonb(own) AS row FROM ${table} AS own WHERE ${column} = $1`,
    [value],
  );

  organization.rows.set(name, readRow(readRow(rows[0]).row));
}

async function seedOrganization(
  db: pg.Client,
  tables: TenantTables,
  side: Side,
  marker: string,
  cents: number,
  year: number,
): Promise<Organization> {
  await role(db, null);
  await db.query("UPDATE public.tenants SET name = $2 WHERE id = $1", [
    side.tenant,
    `${marker} organization`,
  ]);
  await db.query("UPDATE public.funds SET name = $2 WHERE id = $1", [
    side.fund,
    `${marker} fund`,
  ]);
  await db.query(
    "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
    [side.entity],
  );

  const admin = await staff(db, side, "member_care");
  const operator = await staff(db, side, "admin");
  const colleague = await staff(db, side, "finance");
  const careColleague = await staff(db, side, "member_care");
  await db.query(
    "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
    [admin.assignment],
  );
  await db.query(
    `INSERT INTO authz.platform_operators (user_id, added_by, reason)
     VALUES ($1, 'foreign ID sweep', 'foreign ID sweep')`,
    [operator.user],
  );

  const giver = await person(db, side, {
    link: true,
    donor: true,
    donorName: `${marker} donor`,
    donorEmail: `${marker.toLowerCase()}-donor@example.test`,
    partyName: `${marker} donor`,
  });

  const field = await person(db, side, {
    link: true,
    worker: true,
    partyName: `${marker} worker`,
  });

  const recruit = await person(db, side, {
    worker: true,
    partyName: `${marker} new worker`,
  });

  const guarded = await person(db, side, {
    worker: true,
    partyName: `${marker} guarded worker`,
  });

  for (const user of [
    admin.user,
    operator.user,
    careColleague.user,
    giver.user,
    field.user,
  ]) {
    await db.query(
      "UPDATE public.profiles SET tenant_id = $2, display_name = $3 WHERE user_id = $1",
      [user, side.tenant, `${marker} person`],
    );
  }

  const organization: Organization = {
    side,
    marker,
    cents,
    year,
    staff: admin,
    operator,
    finance: colleague,
    donor: {
      user: giver.user,
      assignment: await seedMembership(db, side, giver.user, "donor"),
    },
    missionary: {
      user: field.user,
      assignment: await seedMembership(db, side, field.user, "missionary"),
    },
    rows: new Map(),
    unfilled: [],
  };

  const workerFund = readRowId(
    (
      await db.query(
        `INSERT INTO public.funds
           (tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility,
            deductibility_policy)
         VALUES ($1, $2, $3, 'missionary', $4, 'listed', 'fully_deductible') RETURNING id`,
        [side.tenant, side.entity, `${marker} worker fund`, field.worker],
      )
    ).rows[0],
  );

  const adjusted = await insertPostedGift(
    db,
    { ...side, donor: readText(giver.donor) },
    { amount: 23, lines: [{ amount: 23 }] },
  );

  const gift = {
    contact: {
      email: `${marker.toLowerCase()}-donor@example.test`,
      first: marker,
      last: "donor",
    },
    actor: { user: giver.user, email: giver.email, confirmed: true },
  };

  const posted = await giftIntake(db, side, {
    ...gift,
    lines: [{ amount: cents, fund: workerFund }],
  });

  await pay(db, posted);
  await postGift(db, organization, posted.donationId);

  const intake = await giftIntake(db, side, {
    ...gift,
    contact: { email: `${marker.toLowerCase()}-giver@example.test` },
    lines: [{ amount: cents }],
  });

  const { event } = await pay(db, intake);

  await db.query(
    `INSERT INTO public.crm_relationships
       (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role, staff_from)
     SELECT tenant_id, $2, $3, id, role_vocabulary[1], requires_staff_from
       FROM public.crm_relationship_types
      WHERE tenant_id = $1 AND NOT requires_staff_from
        AND 'person' = ANY(from_party_kinds) AND 'person' = ANY(to_party_kinds)
      ORDER BY key LIMIT 1`,
    [side.tenant, field.party, recruit.party],
  );

  for (const table of tables.keys()) {
    if (
      table === "public.crm_command_logs" ||
      table === "public.crm_table_named_views"
    ) {
      continue;
    }

    const existing = await db.query(
      `SELECT to_jsonb(existing) AS row FROM ${table} AS existing WHERE tenant_id = $1 LIMIT 1`,
      [side.tenant],
    );

    for (const { row } of readRows(existing.rows)) {
      organization.rows.set(table, readRow(row));
    }
  }

  for (const [name, table, column, value] of [
    ["public.account_links", "public.account_links", "user_id", giver.user],
    ["public.donors", "public.donors", "id", giver.donor],
    ["public.missionaries", "public.missionaries", "id", field.worker],
    ["public.funds", "public.funds", "id", side.fund],
    ["public.legal_entities", "public.legal_entities", "id", side.entity],
    ["public.parties", "public.parties", "id", field.party],
    ["public.profiles", "public.profiles", "user_id", admin.user],
    [
      "public.stripe_connect_events",
      "public.stripe_connect_events",
      "id",
      event.id,
    ],
    ["public.donations", "public.donations", "id", intake.donationId],
    [
      "public.donation_intake_contacts",
      "public.donation_intake_contacts",
      "donation_id",
      intake.donationId,
    ],
    [
      "public.donation_intake_lines",
      "public.donation_intake_lines",
      "donation_id",
      intake.donationId,
    ],
    [
      "public.payment_observations",
      "public.payment_observations",
      "donation_id",
      intake.donationId,
    ],
    [
      "public.staged_gifts",
      "public.staged_gifts",
      "donation_id",
      intake.donationId,
    ],
    [
      "public.posted_gifts",
      "public.posted_gifts",
      "donation_id",
      posted.donationId,
    ],
    ["new worker", "public.parties", "id", recruit.party],
    ["worker fund", "public.funds", "id", workerFund],
    ["posted donation", "public.donations", "id", posted.donationId],
    [
      "posted staged gift",
      "public.staged_gifts",
      "donation_id",
      posted.donationId,
    ],
    ["adjusted gift", "public.posted_gifts", "id", adjusted],
    [
      "adjusted gift line",
      "public.posted_gift_lines",
      "posted_gift_id",
      adjusted,
    ],
    [
      "authz.memberships",
      "authz.memberships",
      "id",
      organization.missionary.assignment,
    ],
    ["staff membership", "authz.memberships", "id", operator.assignment],
    ["caller membership", "authz.memberships", "id", admin.assignment],
    ["colleague membership", "authz.memberships", "id", colleague.assignment],
    ["operator profile", "public.profiles", "user_id", operator.user],
    [
      "care colleague profile",
      "public.profiles",
      "user_id",
      careColleague.user,
    ],
  ] as const) {
    await keepRow(db, organization, name, table, column, value);
  }

  for (const [table, column, parent] of [
    ["public.posted_gift_lines", "posted_gift_id", "public.posted_gifts"],
    ["public.staged_gift_allocations", "staged_gift_id", "public.staged_gifts"],
  ] as const) {
    await keepRow(
      db,
      organization,
      table,
      table,
      column,
      seededRow(organization, parent).id,
    );
  }

  await keepRow(
    db,
    organization,
    "private.donor_account_names",
    "private.donor_account_names",
    "tenant_id",
    side.tenant,
  );

  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `UPDATE public.donors
        SET ministry_assignment_id = $2, missionary_id = $3,
            giving_preferences = '{"defaultAnonymousToRecipient": false}'
      WHERE id = $1`,
    [giver.donor, field.worker, field.user],
  );
  await db.query(
    "UPDATE public.funds SET fund_kind = 'organization', public_visibility = 'listed' WHERE id = $1",
    [side.fund],
  );
  await db.query(
    `UPDATE public.parties
        SET security_level = 'standard', security_level_source = 'manual',
            tags = array_append(tags, $2::text)
      WHERE id = $1`,
    [field.party, marker],
  );
  await db.query(
    "UPDATE public.parties SET security_level = 'restricted', security_level_source = 'manual', public_alias = display_name WHERE id = $1",
    [guarded.party],
  );
  await db.query(
    `INSERT INTO private.party_restricted (tenant_id, party_id, legal_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (party_id) DO UPDATE SET legal_name = EXCLUDED.legal_name`,
    [side.tenant, guarded.party, `${marker} Withheld`],
  );
  await db.query(
    `INSERT INTO public.funds
       (tenant_id, legal_entity_id, name, fund_code, fund_kind, public_visibility)
     VALUES ($1, $2, $3, $4, 'organization', 'hidden')`,
    [
      side.tenant,
      side.entity,
      `${marker} Withheld wells`,
      `${marker.toLowerCase()}-withheld`,
    ],
  );

  const refusedRows = new Map<string, string>();

  const insertNamed = async (named: typeof NAMED_ROWS) => {
    for (const [name, table, values] of named) {
      const inserted = await insertRow(
        db,
        tables,
        organization,
        table,
        values(organization),
        name,
      );

      if (!inserted.ok) {
        refusedRows.set(name, `${refusal(inserted)} ${inserted.constraint}`);
      }
    }
  };

  await insertNamed(NAMED_ROWS);
  await insertFundMapping(db, organization);
  await insertPassedBookCheck(db, organization);

  await db.query(`SET CONSTRAINTS ${CLAIM_AMOUNTS_AGREE} DEFERRED`);

  for (const [table, trigger] of CYCLE_IS_PROVED) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  }

  let refusals = new Map<string, string>();
  let waiting = [...tables.keys()].filter((t) => !organization.rows.has(t));

  const lacksParent = (table: string) =>
    (tables.get(table) ?? []).some(
      ({ parent, required }) =>
        required &&
        parent !== null &&
        parent !== table &&
        tables.has(parent) &&
        !organization.rows.has(parent),
    );

  for (
    let ordered = true, previous = Infinity;
    ordered || waiting.length < previous;
  ) {
    ordered = waiting.length < previous;
    previous = waiting.length;
    refusals = new Map();

    for (const table of waiting) {
      if (table === "private.field_account_entries") {
        if (
          organization.rows.has("private.field_account_coverage") &&
          organization.rows.has("private.field_accounts")
        ) {
          await insertFieldAccountEntries(db, organization);
        } else {
          refusals.set(table, "waits for the covered line and field account");
        }

        continue;
      }

      if (table === "private.accounting_payout_sources") {
        if (
          !organization.rows.has("private.accounting_posting_intents") ||
          !organization.rows.has("private.settlement_snapshots") ||
          !organization.rows.has("private.settlement_components")
        ) {
          refusals.set(table, "waits for a payout and what it holds");
          continue;
        }

        await insertNamed([PAYOUT_IN_THE_BOOKS, PAYOUT_WITHOUT_A_LIST]);
      }

      if (
        table === "private.accounting_payout_balances" &&
        !organization.rows.has("payout without a list")
      ) {
        refusals.set(table, "waits for a payout in the books");
        continue;
      }

      if (ordered && lacksParent(table)) {
        refusals.set(table, "waits for its parent row");
        continue;
      }

      if (
        table === "private.expense_card_findings" &&
        !organization.rows.has("private.expense_submissions")
      ) {
        refusals.set(table, "waits for a sent expense");
        continue;
      }

      const inserted =
        table === "private.expense_card_findings"
          ? await insertCardFinding(db, tables, organization)
          : await insertRow(
              db,
              tables,
              organization,
              table,
              EXPLICIT.get(table)?.(organization),
            );

      if (!inserted.ok) {
        refusals.set(table, `${refusal(inserted)} ${inserted.constraint}`);
      }
    }

    waiting = [...refusals.keys()];
  }

  await insertLaterPackage(db, tables, organization);
  await db.query(`SET CONSTRAINTS ${CLAIM_AMOUNTS_AGREE} IMMEDIATE`);

  for (const [table, trigger] of CYCLE_IS_PROVED) {
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`);
  }

  await insertNamed(LATE_ROWS);
  const formerPath = `/${marker.toLowerCase()}-former`;

  await db.query(
    `INSERT INTO private.site_page_addresses (tenant_id, site_id, locale, path_key, path, page_id, reach, left_at)
      SELECT tenant_id, site_id, locale, sha256(convert_to($1,'UTF8')), $1, doc_id, reach, published_at
        FROM public.site_releases WHERE id = $2`,
    [formerPath, seededRow(organization, "public.site_releases").id],
  );

  organization.rows.set("former address", { path: formerPath });
  const images = seededRow(organization, "private.identity_obligations");
  await db.query(
    "INSERT INTO storage.objects (id, bucket_id, name, created_at) VALUES ($1, $2, $3, $4)",
    [
      randomUUID(),
      images.bucket,
      `${readText(images.target)}${marker}.png`,
      images.owed_at,
    ],
  );

  await db.query(
    `INSERT INTO private.site_page_addresses (tenant_id, site_id, locale, path_key, path, page_id, reach)
      SELECT tenant_id, site_id, locale, sha256(convert_to(path,'UTF8')), path, doc_id, reach
        FROM public.site_releases WHERE id IN ($1, $2)`,
    [
      seededRow(organization, "address source").id,
      seededRow(organization, "address target").id,
    ],
  );

  const repairPath = `/repaired-${randomUUID()}`;

  await db.query(
    `INSERT INTO private.site_page_addresses (tenant_id, site_id, locale, path_key, path, page_id, reach, left_at, kind, revision)
      SELECT tenant_id, site_id, locale, sha256(convert_to($1,'UTF8')), $1, doc_id, reach, published_at, 'repair', $3
        FROM public.site_releases WHERE id = $2`,
    [
      repairPath,
      seededRow(organization, "address source").id,
      seededRow(organization, "private.site_address_receipts").request_key,
    ],
  );

  organization.rows.set("repaired address", { path: repairPath });
  await uploadFile(db, organization, "bank file to import");
  await uploadFile(db, organization, "case file to add");
  await readImportFile(db, organization);
  await db.query(
    `INSERT INTO private.accounting_accounts
       (tenant_id, legal_entity_id, native_preparation, account_id, account_role,
        number, name, revision, changed_at, changed_by)
     SELECT a.tenant_id, a.legal_entity_id, a.native_preparation, gen_random_uuid(),
            r.account_role, r.starter_number, r.starter_name, 1, a.changed_at, a.changed_by
       FROM private.accounting_accounts AS a
      CROSS JOIN private.accounting_account_roles() AS r
      WHERE a.tenant_id = $1 AND r.account_role <> a.account_role`,
    [side.tenant],
  );

  const { rows: refunds } = await db.query(
    `SELECT private.accounting_refund_fact_id(posted_gift_id, source_key, entry_kind) AS id
       FROM public.posted_gift_entries
      WHERE tenant_id = $1 AND entry_kind = 'refund_reversal'`,
    [side.tenant],
  );

  organization.rows.set("recorded refund", readRow(refunds[0]));

  const { rows: costs } = await db.query(
    `SELECT private.accounting_cost_fact_id(settlement_account_id, component_id, revision) AS id
       FROM private.settlement_components WHERE tenant_id = $1`,
    [side.tenant],
  );

  organization.rows.set("cost of the processor", readRow(costs[0]));

  const { rows: payouts } = await db.query(
    `SELECT private.accounting_payout_fact_id(settlement_account_id, payout_id, 'payout_left') AS id
       FROM private.processor_payouts WHERE tenant_id = $1`,
    [side.tenant],
  );

  organization.rows.set("payout that left", readRow(payouts[0]));
  await db.query(
    "DELETE FROM private.crm_donor_giving_pending WHERE tenant_id = $1",
    [side.tenant],
  );
  await db.query("SET LOCAL session_replication_role = origin");
  await db.query(
    `UPDATE auth.users AS u
        SET email = COALESCE(
          (SELECT d.login_address FROM private.donor_logins AS d
            WHERE d.tenant_id = m.tenant_id AND d.user_id = u.id),
          $2 || '-' || u.email
        )
       FROM authz.memberships AS m
      WHERE m.tenant_id = $1 AND m.user_id = u.id`,
    [side.tenant, marker.toLowerCase()],
  );

  await db.query(
    `INSERT INTO public.parties
       (tenant_id, display_name, party_kind, party_kind_source, merged_into_party_id)
     VALUES ($1, $2, 'person', 'staff', $3)`,
    [side.tenant, `${marker} merged person`, field.party],
  );

  organization.unfilled = [...refusals, ...refusedRows].map(
    ([table, reason]) => `${table}: ${reason}`,
  );

  return organization;
}

async function insertRecordsSchedule(db: pg.Client) {
  await db.query(
    `INSERT INTO private.field_records_schedules
       (purpose, starts_from, jurisdiction, version, period_unit, floor_length, keep_lengths,
        kept_because, use_limits, copies, sources, reviewed_by, reviewed_on, review_due_on,
        effective_from, earlier_results)
     SELECT purpose, starts_from, 'US', 1, 'year', 7, ARRAY[7], 'Fixture', 'Fixture', 'Fixture',
            ARRAY['Fixture'], 'Fixture', '2000-01-01', '2999-01-01', '2000-01-01', 'keep'
       FROM private.field_records_purposes WHERE purpose = 'support_participant'`,
  );
}

export async function seedOrganizations(db: pg.Client) {
  await insertRecordsSchedule(db);
  const tables = await readTenantTables(db);
  const sides = await seedTwoTenants(db);
  await db.query(
    "INSERT INTO private.check_in_draft_period (days) VALUES ($1)",
    [CHECK_IN_DAYS],
  );

  const organizations = {
    north: await seedOrganization(
      db,
      tables,
      sides.A,
      WITH_THE_ACTIVE_LAUNCH,
      4_173_701,
      2003,
    ),
    south: await seedOrganization(
      db,
      tables,
      sides.B,
      "Quillonby",
      6_291_907,
      2007,
    ),
  };

  return { tables, organizations };
}
