import { createHash, randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createBankEvidenceService } from "../../../../packages/api/src/admin/accounting/bank-service";
import { createBankStatementService } from "../../../../packages/api/src/admin/accounting/bank-statement-service";
import type { BankFiles } from "../../../../packages/api/src/admin/accounting/bank-statement-service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { addEntity, callerOf } from "../issue-1041/accounting-doorway-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { asCaller, role, staff } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";

const ARGUMENTS = {
  add_bank_account: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_label",
    "p_last4",
    "p_currency",
    "p_command_id",
    "p_correlation_id",
  ],
  check_bank_statement: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_file_id",
    "p_file_sha256",
    "p_rows",
    "p_left_out",
    "p_replaces_statement_id",
  ],
  import_bank_statement: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_file_id",
    "p_file_sha256",
    "p_file_byte_size",
    "p_reading",
    "p_rows",
    "p_left_out",
    "p_replaces_statement_id",
    "p_comparison_sha256",
    "p_accepts_changes",
    "p_command_id",
    "p_correlation_id",
  ],
  withdraw_bank_statement: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_statement_id",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
  confirm_bank_evidence: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_bank_date",
    "p_direction",
    "p_amount_minor",
    "p_explanation",
    "p_replaces_observation_id",
    "p_command_id",
    "p_correlation_id",
  ],
  withdraw_bank_evidence: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_observation_id",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
  read_bank_evidence: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_bank_account_id",
    "p_statement_id",
    "p_with_earlier",
    "p_before_date",
    "p_before_observation_id",
    "p_limit",
  ],
} as const;

export type BankCall = keyof typeof ARGUMENTS;

export const BANK_CALLS = [
  "add_bank_account",
  "check_bank_statement",
  "import_bank_statement",
  "withdraw_bank_statement",
  "confirm_bank_evidence",
  "withdraw_bank_evidence",
  "read_bank_evidence",
] as const satisfies readonly BankCall[];

export const BANK_TABLES = [
  "private.tenant_bank_accounts",
  "private.bank_statements",
  "private.bank_statement_withdrawals",
  "private.bank_evidence_observations",
  "private.bank_statement_repeats",
] as const;

const isBankCall = (name: string): name is BankCall => name in ARGUMENTS;

export async function callBank(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isBankCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${ARGUMENTS[name]
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    ARGUMENTS[name].map((argument) => {
      const value = args[argument] ?? null;

      return argument === "p_rows" || argument === "p_reading"
        ? JSON.stringify(value)
        : value;
    }),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export async function openFile(db: Client, who: Staff, file: string) {
  const answer = await asCaller(
    db,
    who,
    "SELECT public.open_bank_statement_file($1) AS r",
    [file],
  );

  if (!answer.ok) {
    throw new Error(`${answer.code} ${answer.message}`);
  }

  return readRow(answer.rows[0]?.r);
}

export type Org = { tenant: string; entity: string; finance: Staff };

export async function neighbourOf(db: Client, { tenant }: Org): Promise<Org> {
  const entity = await addEntity(db, tenant);
  const finance = await staff(db, { tenant }, "finance");
  await role(db, null);
  await db.query(
    "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
    [finance.assignment],
  );
  await db.query(
    `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
     VALUES ($1, $2, 'legal_entity', $3)`,
    [tenant, finance.assignment, entity],
  );

  return { tenant, entity, finance };
}

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export type BankRow = {
  date: string;
  cents: number;
  text: string | null;
  reference?: string | null;
  status?: "posted" | "pending";
};

export const bankRow = (
  date: string,
  cents: number,
  text: string | null,
  extra: Partial<BankRow> = {},
): BankRow => ({ date, cents, text, ...extra });

export function sent(rows: BankRow[]): JsonObject[] {
  const seen = new Map<string, number>();

  return rows.map((row, index) => {
    const digest = sha256(JSON.stringify(row));
    const place = (seen.get(digest) ?? 0) + 1;
    seen.set(digest, place);

    return {
      row: index + 2,
      date: row.date,
      direction: row.cents > 0 ? "money_in" : "money_out",
      amount: Math.abs(row.cents),
      status: row.status ?? "posted",
      description: row.text,
      reference: row.reference ?? null,
      sha256: digest,
      place,
    };
  });
}

const ids = () => ({
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
});

const scope = (org: Org) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

export const adding = (org: Org, extra: JsonObject = {}): JsonObject => ({
  ...scope(org),
  p_label: "Main checking",
  p_last4: "4821",
  p_currency: "usd",
  ...ids(),
  ...extra,
});

export async function addAccount(db: Client, org: Org, extra: JsonObject = {}) {
  const { data, error } = await callBank(
    db,
    org.finance,
    "add_bank_account",
    adding(org, extra),
  );

  if (error) {
    throw new Error(`The account was not added: ${error.message}`);
  }

  return readText(readRow(data).bank_account_id);
}

export type Sending = {
  account: string;
  rows: BankRow[];
  file?: string;
  fileId?: string;
  leftOut?: number[];
  replaces?: string | null;
};

type FileFacts = {
  sha: string;
  kind?: string;
  bytes?: number;
  status?: "uploading" | "checked" | "ready";
};

export const FILE_BYTES = 100;

export async function storedFile(
  db: Client,
  { tenant, user }: Pick<Staff, "tenant" | "user">,
  {
    sha,
    kind = "bank_statement",
    status = "checked",
    bytes = FILE_BYTES,
  }: FileFacts,
) {
  await role(db, null);
  const id = randomUUID();
  await db.query(
    `INSERT INTO private.stored_files
       (id, tenant_id, kind, bucket, file_name, content_type, byte_size, retention_class, created_by)
     VALUES ($1, $2, $3, 'private-files', 'march.csv', 'text/csv', $5, 'test', $4)`,
    [id, tenant, kind, user, bytes],
  );
  await db.query(
    "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, 'private-files', $2)",
    [randomUUID(), `${tenant}/${id}`],
  );

  if (status !== "uploading") {
    await db.query(
      `UPDATE private.stored_files
          SET status = 'checked', sha256 = $2,
              object_generation = private.stored_object_generation(tenant_id, id)
        WHERE id = $1`,
      [id, sha],
    );
  }

  if (status === "ready") {
    await db.query(
      "UPDATE private.stored_files SET status = 'ready', ready_at = now() WHERE id = $1",
      [id],
    );
  }

  return id;
}

const fileOf = ({ rows, file }: Sending) =>
  sha256(file ?? JSON.stringify(rows));

export const checking = async (
  db: Client,
  org: Org,
  sending: Sending,
): Promise<JsonObject> => ({
  ...scope(org),
  p_bank_account_id: sending.account,
  p_file_id:
    sending.fileId ??
    (await storedFile(db, org.finance, { sha: fileOf(sending) })),
  p_file_sha256: fileOf(sending),
  p_rows: sent(sending.rows),
  p_left_out: sending.leftOut ?? [],
  p_replaces_statement_id: sending.replaces ?? null,
});

export const check = async (
  db: Client,
  org: Org,
  sending: Sending,
  who = org.finance,
) =>
  await callBank(
    db,
    who,
    "check_bank_statement",
    await checking(db, org, sending),
  );

export async function importing(
  db: Client,
  org: Org,
  sending: Sending,
  extra: JsonObject = {},
): Promise<JsonObject> {
  const command = await checking(db, org, sending);

  const checked = readRow(
    (await callBank(db, org.finance, "check_bank_statement", command)).data,
  );

  return {
    ...command,
    p_file_byte_size: FILE_BYTES,
    p_reading: { date: "Date" },
    p_comparison_sha256: String(checked.comparison_sha256),
    p_accepts_changes: false,
    ...ids(),
    ...extra,
  };
}

export const send = async (
  db: Client,
  org: Org,
  name: BankCall,
  args: JsonObject,
  who = org.finance,
) => {
  const { data, error } = await callBank(db, who, name, args);

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  return readRow(data);
};

export const admit = async (
  db: Client,
  org: Org,
  sending: Sending,
  extra: JsonObject = {},
) =>
  await send(
    db,
    org,
    "import_bank_statement",
    await importing(db, org, sending, extra),
  );

export async function admitted(
  db: Client,
  org: Org,
  sending: Sending,
  extra: JsonObject = {},
) {
  const answer = await admit(db, org, sending, extra);

  if (answer.outcome !== "applied") {
    throw new Error(
      `The statement was not imported: ${JSON.stringify(answer)}`,
    );
  }

  return readText(answer.statement_id);
}

export const withdrawing = (
  org: Org,
  statement: string,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_statement_id: statement,
  p_reason: "The wrong account was chosen.",
  ...ids(),
  ...extra,
});

export const confirming = (
  org: Org,
  account: string,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_bank_account_id: account,
  p_bank_date: "2026-03-05",
  p_direction: "money_out",
  p_amount_minor: 4500,
  p_explanation: "Seen on the paper statement of March.",
  p_replaces_observation_id: null,
  ...ids(),
  ...extra,
});

export const takingBack = (
  org: Org,
  observation: string,
  extra: JsonObject = {},
): JsonObject => ({
  ...scope(org),
  p_observation_id: observation,
  p_reason: "Entered twice.",
  ...ids(),
  ...extra,
});

export const reading = (org: Org, extra: JsonObject = {}): JsonObject => ({
  ...scope(org),
  p_bank_account_id: null,
  p_statement_id: null,
  p_with_earlier: false,
  p_before_date: null,
  p_before_observation_id: null,
  p_limit: 100,
  ...extra,
});

export const listOf = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a list");
  }

  return readRows(value);
};

export const read = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) => await send(db, org, "read_bank_evidence", reading(org, extra), who);

export const shown = async (db: Client, org: Org, extra: JsonObject = {}) =>
  listOf((await read(db, org, extra)).observations);

export const signed = (row: ReturnType<typeof readRow>) =>
  [
    readText(row.bank_date),
    `${row.direction === "money_in" ? "+" : "-"}${Number(row.amount_minor)}`,
    readText(row.description ?? row.explanation),
  ].join(" ");

export const lines = async (db: Client, org: Org, extra: JsonObject = {}) =>
  (await shown(db, org, extra)).map(signed).toSorted();

export async function countsOf(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    BANK_TABLES.map(
      (table) =>
        `SELECT '${table}' AS name, count(*)::int AS n FROM ${table} WHERE tenant_id = $1`,
    ).join(" UNION ALL "),
    [tenant],
  );

  return Object.fromEntries(
    readRows(rows).map((row) => [readText(row.name), row.n]),
  );
}

export function bankServiceFor(db: Client, who: Staff, files: BankFiles) {
  const context = { tenantId: who.tenant, correlationId: randomUUID() };

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        callerOf(who, "finance"),
        async (name, args) => await callBank(db, who, name, args),
      ),
    },
  });

  return {
    ...createBankEvidenceService(context, database),
    ...createBankStatementService(context, database, files),
  };
}
