import { z } from "zod";

import type { Json } from "@asym/database/types";

import type {
  CreateDispatchRequestInput,
  WorkflowDispatchRequestRow,
} from "../../src/workflows/ledger";

type UnvalidatedColumn = "context" | "last_error_code" | "last_error_message";

export type FixtureRow = Omit<
  WorkflowDispatchRequestRow,
  UnvalidatedColumn | "status"
> &
  Record<UnvalidatedColumn, Json> & {
    status: WorkflowDispatchRequestRow["status"] | "processing";
  };

export type FixtureContext = Record<string, Json>;

export type FixtureInput = Omit<CreateDispatchRequestInput, "context"> & {
  context: FixtureContext;
};

export type Fields = Record<string, Json | undefined>;

export type Result<Data = never> = {
  count?: number | null;
  data: Data | null;
  error: { message: string; code?: string } | null;
};

export type Operation = "read" | "insert" | "update" | "deadLetter";

export const tableName = "workflow_dispatch_requests";

export class UnsupportedLedgerQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedLedgerQueryError";
  }
}

export const lengths = {
  product_area: 64,
  workflow_name: 128,
  subject_type: 64,
  subject_id: 128,
  idempotency_key: 256,
};

const timestamps: ReadonlySet<string> = new Set([
  "next_attempt_at",
  "created_at",
  "updated_at",
  "dispatched_at",
  "dead_letter_at",
]);

const columnNames: ReadonlySet<string> = new Set<keyof FixtureRow>([
  "id",
  "tenant_id",
  "product_area",
  "workflow_name",
  "subject_type",
  "subject_id",
  "idempotency_key",
  "schema_version",
  "status",
  "dispatch_attempts",
  "next_attempt_at",
  "created_at",
  "updated_at",
  "dispatched_at",
  "dead_letter_at",
  "event_ids",
  "context",
  "last_error_code",
  "last_error_message",
]);

export const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const uuidText = z.string().regex(uuid);

const integer = z.number().refine((value) => Number.isInteger(value));

const ledgerTimestamp = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)));

const ledgerText = z.string();

const ledgerRow = z.object({
  id: uuidText,
  tenant_id: uuidText,
  schema_version: integer.refine((value) => value >= 1),
  dispatch_attempts: integer.refine((value) => value >= 0),
  status: z.enum([
    "pending",
    "processing",
    "dispatched",
    "failed",
    "dead_letter",
  ]),
  context: z.unknown().refine((value) => value !== null && value !== undefined),
  event_ids: z.array(z.string()),
});

const ledgerScalar = z.union([z.number(), z.string()]);

function isColumn(field: string): field is keyof FixtureRow {
  return columnNames.has(field);
}

export function supported(field: string): keyof FixtureRow {
  if (!isColumn(field)) {
    throw new UnsupportedLedgerQueryError(`unmodelled ledger column ${field}`);
  }

  return field;
}

export function only(fields: readonly string[], names: readonly string[]) {
  for (const field of fields) {
    if (!names.includes(field)) {
      throw new UnsupportedLedgerQueryError(`unmodelled argument ${field}`);
    }
  }
}

export function present(fields: Fields) {
  for (const key of Object.keys(fields)) {
    supported(key);
  }

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

export function instant(value: unknown) {
  const parsed = ledgerTimestamp.safeParse(value);

  if (!parsed.success) {
    throw new Error("invalid ledger timestamp");
  }

  return Date.parse(parsed.data);
}

export function verificationInstant(value: unknown) {
  const milliseconds = instant(value);
  const fraction = /\.(\d+)/.exec(String(value))?.[1] ?? "";

  if (fraction.length > 6) {
    throw new Error("unsupported inbox verification precision");
  }

  return (
    BigInt(milliseconds) * 1000n + BigInt(fraction.padEnd(6, "0").slice(3))
  );
}

export function boundedText(value: unknown, max: number) {
  const text = ledgerText.safeParse(value);

  if (!text.success || text.data.length === 0) {
    return null;
  }

  return (text.data.match(/./gsu)?.length ?? 0) <= max ? text.data : null;
}

export function validate(row: Fields): asserts row is Fields & FixtureRow {
  for (const [name, max] of Object.entries(lengths)) {
    if (boundedText(row[supported(name)], max) === null) {
      throw new Error(`invalid ledger field ${name}`);
    }
  }

  if (!ledgerRow.safeParse(row).success) {
    throw new Error("invalid ledger row");
  }

  for (const date of [row.next_attempt_at, row.created_at, row.updated_at]) {
    instant(date);
  }

  for (const date of [row.dispatched_at, row.dead_letter_at]) {
    if (date !== null) {
      instant(date);
    }
  }
}

export function comparable(column: string, value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }

  if (timestamps.has(column)) {
    return instant(value);
  }

  const scalar = ledgerScalar.safeParse(value);

  if (scalar.success) {
    return scalar.data;
  }

  throw new UnsupportedLedgerQueryError(
    `unmodelled ledger comparison ${column}`,
  );
}
