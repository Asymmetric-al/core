import { z } from "zod";
import type { Json } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { mailRpc } from "../email/mail-gateway-emulation";
import { isRecord } from "../../../../../packages/api/src/shared/json-coerce";
import { assert } from "vitest";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export type Row = Record<string, Json | undefined>;

const rowSchema = z.record(z.string(), z.json());
const text = z.string();

const scalar = z.union([
  text,
  z.number(),
  z.boolean(),
  z.null(),
  z.undefined(),
]);

export const TENANT_ID = "tenant-1";
export const DONATION_ID = "donation-1";
export const W = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a01";
export const V = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a02";
export const X = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a03";
export const GONE = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a04";
export const OTHER_WORKER = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0a05";
export const FUND_W = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f01";
export const FUND_OTHER = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f02";
export const FUND_X = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f03";
export const FUND_V = "0d8f6a52-4f0e-4a77-9a55-1f3f2b6c0f04";

export const FORBIDDEN =
  /Profile Rowan|Profile Vale|Profile Xu|Profile Gone|Party Xu|Legal Rowan/;

export const profile = (first: string, last: string) => ({
  display_name: `${first} ${last}`,
  full_name: `${first} ${last}`,
  first_name: first,
  last_name: last,
  email: `${last.toLowerCase()}@example.test`,
});

export const WORKER_ROWS = {
  [W]: {
    id: W,
    party_id: "party-w",
    worker_public_name: "Cedar",
  },
  [V]: {
    id: V,
    party_id: "party-v",
    worker_public_name: "Party Vale",
  },
  [X]: {
    id: X,
    party_id: "party-x",
    worker_public_name: null,
  },
  [GONE]: {
    id: GONE,
    party_id: "party-gone",
  },
  [OTHER_WORKER]: {
    id: OTHER_WORKER,
    tenant_id: "tenant-2",
    party_id: "party-other",
    worker_public_name: "Other Worker",
  },
};

const workersById = new Map<string, Row>(Object.entries(WORKER_ROWS));

export const PARTY_ROWS: Row[] = [
  {
    id: "party-w",
    tenant_id: TENANT_ID,
    security_level: "restricted",
    do_not_publish: false,
  },
  {
    id: "party-v",
    tenant_id: TENANT_ID,
    security_level: "standard",
    do_not_publish: false,
  },
  {
    id: "party-x",
    tenant_id: TENANT_ID,
    security_level: "high_risk",
    do_not_publish: false,
  },
  {
    id: "party-other",
    tenant_id: "tenant-2",
    security_level: "standard",
    do_not_publish: false,
  },
];

export const fundRow = (
  id: string,
  tenantId: string,
  missionaryId: string,
) => ({
  id,
  tenant_id: tenantId,
  name: `Fund of ${missionaryId.slice(-4)}`,
  missionary_id: missionaryId,
  goal_amount: null,
  start_date: null,
  end_date: null,
});

export const ACCOUNT_LINK_ROWS: Row[] = [
  { tenant_id: TENANT_ID, party_id: "party-w", user_id: "login-w" },
  { tenant_id: TENANT_ID, party_id: "party-v", user_id: "login-v" },
  { tenant_id: TENANT_ID, party_id: "party-x", user_id: "login-x" },
  { tenant_id: TENANT_ID, party_id: "party-gone", user_id: "login-gone" },
  { tenant_id: "tenant-2", party_id: "party-other", user_id: "login-other" },
];

export const PROFILE_ROWS: Row[] = [
  { id: "login-w", ...profile("Profile", "Rowan") },
  { id: "login-v", ...profile("Profile", "Vale") },
  { id: "login-x", ...profile("Profile", "Xu") },
  { id: "login-gone", ...profile("Profile", "Gone") },
  { id: "login-other", ...profile("Other", "Worker") },
];

export const EMBEDDED = new Set(["profile"]);

export function topLevel(columns: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < columns.length; i++) {
    if (columns[i] === "(") {
      depth++;
    }

    if (columns[i] === ")") {
      depth--;
    }

    if (columns[i] === "," && depth === 0) {
      parts.push(columns.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(columns.slice(start));

  return parts.flatMap((p) => {
    const trimmed = p.trim();

    return trimmed === "" ? [] : [trimmed];
  });
}

export function project(row: Row, select: string) {
  const out: Row = {};

  for (const part of topLevel(select)) {
    const embed = /^(?:(\w+):)?(\w+)(?:![\w!]+)?\((.+)\)$/s.exec(part);
    const key = embed ? (embed[1] ?? embed[2]) : null;

    if (embed && key && EMBEDDED.has(key)) {
      const value = row[key];
      const inner = embed[3];
      assert.isDefined(inner);

      if (value === null || value === undefined) {
        out[key] = null;
      } else if (isRecord(value)) {
        out[key] = project(rowSchema.parse(value), inner);
      } else {
        throw new Error(`the stub's embedded "${key}" is not a row`);
      }
    } else if (part === "*") {
      for (const [k, v] of Object.entries(row)) {
        if (!EMBEDDED.has(k)) {
          out[k] = v;
        }
      }
    } else if (/^\w+$/.test(part)) {
      if (!Object.hasOwn(row, part)) {
        throw new Error(`the stub's row has no column "${part}"`);
      }

      out[part] = row[part];
    } else {
      throw new Error(`the stub cannot project "${part}"`);
    }
  }

  return out;
}

export const STAGED_GIFT = {
  id: "staged-1",
  tenant_id: TENANT_ID,
  donation_id: DONATION_ID,
  donor_id: "donor-1",
  missionary_id: null,
  fund_id: null,
  stripe_raw_event_id: null,
  stripe_event_id: null,
  stripe_payment_intent_id: null,
  stripe_charge_id: null,
  amount: 25_000,
  currency: "usd",
  status: "posted",
  donor_match_status: "matched",
  allocation_status: "allocated",
  review_reason: null,
  receipt_status: "sent",
  crm_post_status: "posted",
  crm_outbound_job_id: null,
  twenty_record_id: null,
  metadata: {},
};

const rulesByTable = new Map([
  [
    "contribution_adjustments",
    {
      required: [
        "tenant_id",
        "donation_id",
        "adjustment_type",
        "reason",
        "source_surface",
      ],
      notNull: [
        "id",
        "tenant_id",
        "donation_id",
        "adjustment_type",
        "status",
        "effective_values",
        "reason",
        "source_surface",
        "created_at",
      ],
      unique: [["tenant_id", "idempotency_key"]],
    },
  ],
  [
    "contribution_receipt_snapshots",
    {
      required: ["tenant_id", "donation_id", "kind"],
      notNull: [
        "id",
        "tenant_id",
        "donation_id",
        "kind",
        "content",
        "created_at",
      ],
      unique: [["adjustment_id", "kind"]],
    },
  ],
  [
    "email_send_logs",
    {
      required: ["tenant_id", "idempotency_key", "correlation_id"],
      notNull: [
        "id",
        "tenant_id",
        "idempotency_key",
        "correlation_id",
        "status",
        "recipient_count",
        "message_type",
        "requested_at",
        "retry_count",
        "metadata",
      ],
      unique: [
        ["tenant_id", "idempotency_key"],
        ["resend_message_id"],
        ["tenant_id", "id"],
      ],
    },
  ],
  [
    "staged_gifts",
    {
      required: ["tenant_id", "donation_id", "amount", "intake_format"],
      notNull: [
        "id",
        "tenant_id",
        "donation_id",
        "amount",
        "currency",
        "status",
        "donor_match_status",
        "allocation_status",
        "receipt_status",
        "crm_post_status",
        "metadata",
        "created_at",
        "updated_at",
        "intake_format",
      ],
      unique: [
        ["donation_id"],
        ["tenant_id", "id", "legal_entity_id"],
        ["tenant_id", "id"],
      ],
    },
  ],
]);

export const TABLE_RULES = Object.fromEntries(rulesByTable);

function notNullRefusal(
  table: string,
  operation: "insert" | "update",
  payload: Row,
): { code: string; message: string } | null {
  const rules = rulesByTable.get(table);

  if (!rules) {
    return null;
  }

  const missing =
    operation === "insert"
      ? rules.required.find(
          (column) => payload[column] === undefined || payload[column] === null,
        )
      : undefined;

  const nulled = rules.notNull.find(
    (column) => Object.hasOwn(payload, column) && payload[column] === null,
  );

  const column = missing ?? nulled;

  return column
    ? {
        code: "23502",
        message: `null value in column "${column}" of relation "${table}" violates not-null constraint`,
      }
    : null;
}

const STORES = new Map(
  Object.entries({
    email_send_logs: (state: State) => state.emailSendLogs,
    contribution_receipt_snapshots: (state: State) => state.snapshots,
    contribution_adjustments: (state: State) => state.adjustments,
  }),
);

const DEFAULTS = {
  email_send_logs: { status: "pending" },
};

function uniqueRefusal(
  table: string,
  candidate: Row,
  rows: Row[],
  skip: ReadonlySet<Row>,
): { code: string; message: string } | null {
  for (const key of rulesByTable.get(table)?.unique ?? []) {
    if (
      key.some(
        (column) =>
          candidate[column] === null || candidate[column] === undefined,
      )
    ) {
      continue;
    }

    if (
      rows.some(
        (row) =>
          !skip.has(row) &&
          key.every((column) => row[column] === candidate[column]),
      )
    ) {
      return {
        code: "23505",
        message: `duplicate key value violates unique constraint ${table}_${key.join("_")}_key`,
      };
    }
  }

  return null;
}

export interface State {
  donationMissionaryId: string | null;
  allocations: Row[];
  adjustments: Row[];
  snapshots: Row[];
  emailSendLogs: Row[];
  selects: [string, string][];
  failWorkerNames?: number;
  donationFundId?: string | null;
  funds?: Row[];
  failFundWorkers?: number;
  ops?: string[];
  failHoldsOnceCorrected?: boolean;
  failSnapshotInserts?: number;
  snapshotConflictOnce?: boolean;
  winnerRow?: Row;
  stagedGift: Row;
  commitOnFirstKeyLookup?: Row;
  commitOnSecondKeyLookup?: Row;
  keyLookups?: number;
  donorDoNotEmail?: boolean;
  suppressionTypes?: string[];
  writeGate?: (
    table: string,
    operation: "insert" | "update",
    payload: Row,
  ) => Promise<void> | void;
  onSecondKeyLookup?: () => void;
  currentDonorId?: string;
  donorRows?: Record<string, Row>;
}

export class QueryBuilder {
  private operation: "select" | "insert" | "update" = "select";
  private payload: Row | null = null;
  private columns = "*";
  private wantsSingle = false;
  private inValues: unknown[] = [];
  private readonly eqs: [string, unknown][] = [];
  private readonly neqs: [string, unknown][] = [];
  private readonly ors: [string, string, string][][] = [];

  private readonly table: string;
  private readonly state: State;

  constructor(table: string, state: State) {
    this.table = table;
    this.state = state;
  }

  select(columns = "*") {
    if (this.operation === "select") {
      this.columns = columns;
      this.state.selects.push([this.table, columns]);
    }

    return this;
  }
  insert(payload: Row) {
    this.operation = "insert";
    this.payload = payload;

    return this;
  }
  update(payload: Row) {
    this.operation = "update";
    this.payload = payload;

    return this;
  }
  eq(column: string, value: unknown) {
    this.eqs.push([column, value]);

    return this;
  }
  neq(column: string, value: unknown) {
    this.neqs.push([column, value]);

    return this;
  }
  or(filters: string) {
    this.ors.push(
      filters.split(",").map((clause) => {
        const [column, op, ...rest] = clause.split(".");
        assert.isDefined(column, clause);
        assert.isDefined(op, clause);

        return [column, op, rest.join(".")];
      }),
    );

    return this;
  }
  ilike() {
    return this;
  }
  is() {
    return this;
  }
  in(_column: string, values: unknown[]) {
    this.inValues = values;

    return this;
  }
  order() {
    return this;
  }
  limit() {
    return this;
  }
  single() {
    this.wantsSingle = true;

    return this;
  }
  maybeSingle() {
    this.wantsSingle = true;

    return this;
  }

  private cell(row: Row, column: string) {
    if (!column.startsWith("metadata->>")) {
      return row[column];
    }

    return isRecord(row.metadata)
      ? row.metadata[column.slice("metadata->>".length)]
      : undefined;
  }

  private matches(row: Row) {
    return (
      this.eqs.every(([column, value]) => this.cell(row, column) === value) &&
      this.neqs.every(([column, value]) => this.cell(row, column) !== value) &&
      this.ors.every((clauses) =>
        clauses.some(([column, op, value]) => {
          const actual = this.cell(row, column);

          const missing = actual === null || actual === undefined;

          if (op === "is" && value === "null") {
            return missing;
          }

          if (op === "eq") {
            return !missing && String(scalar.parse(actual)) === value;
          }

          if (op === "neq") {
            return !missing && String(scalar.parse(actual)) !== value;
          }

          throw new Error(`the stub cannot filter ${column}.${op}.${value}`);
        }),
      )
    );
  }

  private resolve() {
    const { state } = this;

    if (this.operation !== "select" && this.payload) {
      const refused = notNullRefusal(this.table, this.operation, this.payload);

      if (refused) {
        return { data: null, error: refused };
      }
    }

    const store = STORES.get(this.table)?.(state);

    if (store && this.operation === "insert" && this.payload) {
      const refused = uniqueRefusal(
        this.table,
        {
          ...(this.table === "email_send_logs"
            ? DEFAULTS.email_send_logs
            : undefined),
          ...this.payload,
        },
        store,
        new Set(),
      );

      if (refused) {
        return { data: null, error: refused };
      }
    }

    if (store && this.operation === "update" && this.payload) {
      const targets = store.filter((row) => this.matches(row));
      const updated: Row[] = [];

      for (const row of targets) {
        const candidate = { ...row, ...this.payload };

        const refused = uniqueRefusal(
          this.table,
          candidate,
          [...store, ...updated],
          new Set(targets),
        );

        if (refused) {
          return { data: null, error: refused };
        }

        updated.push(candidate);
      }
    }

    state.ops?.push(
      this.operation === "select"
        ? `select ${this.table} ${this.columns}`
        : `${this.operation} ${this.table}`,
    );

    switch (this.table) {
      case "donations": {
        return {
          data: {
            id: DONATION_ID,
            tenant_id: TENANT_ID,
            donor_id: state.currentDonorId ?? "donor-1",
            missionary_id: state.donationMissionaryId,
            fund_id: state.donationFundId ?? null,
            amount: 25_000,
            currency: "usd",
            status: "completed",
            gift_date: "2026-05-01",
            refund_amount: 0,
            refunded_at: null,
            created_at: "2026-05-01T00:00:00.000Z",
            updated_at: "2026-05-01T00:00:00.000Z",
          },
          error: null,
        };
      }

      case "staged_gifts": {
        if (this.operation === "update") {
          if (this.matches(state.stagedGift)) {
            Object.assign(state.stagedGift, this.payload);
          }

          return { data: null, error: null };
        }

        return { data: state.stagedGift, error: null };
      }

      case "staged_gift_allocations": {
        return { data: state.allocations, error: null };
      }

      case "donors": {
        const id = this.eqs.find(([column]) => column === "id")?.[1];

        const donor = text.safeParse(id);

        const own = donor.success ? state.donorRows?.[donor.data] : undefined;

        if (own) {
          return { data: structuredClone(own), error: null };
        }

        return {
          data: {
            id: "donor-1",
            profile_id: null,
            name: "Ada Lovelace",
            email: "donor@example.com",
            do_not_email: state.donorDoNotEmail === true,
            do_not_contact: false,
          },
          error: null,
        };
      }

      case "missionaries": {
        const wantsPublicName = /\bworker_public_name\b/.test(this.columns);

        if (
          wantsPublicName &&
          state.failWorkerNames !== undefined &&
          state.failWorkerNames > 0
        ) {
          state.failWorkerNames -= 1;

          return {
            data: null,
            error: { message: "worker public names are unavailable" },
          };
        }

        return {
          data: this.inValues.flatMap((id) => {
            const row = workersById.get(text.parse(id));

            if (
              !row ||
              (wantsPublicName && !("worker_public_name" in row)) ||
              !this.eqs.every(([column, value]) =>
                column in row ? row[column] === value : true,
              )
            ) {
              return [];
            }

            return [project(row, this.columns)];
          }),
          error: null,
        };
      }

      case "funds": {
        if (
          this.columns.replaceAll(" ", "") ===
            "id,name,system_purpose,missionary_id" &&
          state.failFundWorkers !== undefined &&
          state.failFundWorkers > 0
        ) {
          state.failFundWorkers -= 1;

          return { data: null, error: { message: "funds are unavailable" } };
        }

        return {
          data: (state.funds ?? []).filter(
            (row) =>
              this.inValues.includes(row.id) &&
              this.eqs.every(([column, value]) => row[column] === value),
          ),
          error: null,
        };
      }

      case "account_links": {
        return {
          data: ACCOUNT_LINK_ROWS.flatMap((row) =>
            this.inValues.includes(row.party_id) &&
            this.eqs.every(([column, value]) => row[column] === value)
              ? [project(row, this.columns)]
              : [],
          ),
          error: null,
        };
      }

      case "profiles": {
        return {
          data: PROFILE_ROWS.flatMap((row) =>
            this.inValues.includes(row.id) ? [project(row, this.columns)] : [],
          ),
          error: null,
        };
      }

      case "parties": {
        return {
          data: PARTY_ROWS.flatMap((row) =>
            this.inValues.includes(row.id) &&
            this.eqs.every(([column, value]) => row[column] === value)
              ? [project(row, this.columns)]
              : [],
          ),
          error: null,
        };
      }

      case "staged_gift_holds": {
        return state.failHoldsOnceCorrected && state.adjustments.length > 0
          ? { data: null, error: { message: "gift holds are unavailable" } }
          : { data: [], error: null };
      }

      case "contribution_receipt_snapshots": {
        if (this.operation === "update") {
          for (const row of state.snapshots.filter((r) => this.matches(r))) {
            Object.assign(row, structuredClone(this.payload));
          }

          return { data: null, error: null };
        }

        if (this.operation !== "insert") {
          return {
            data: state.snapshots
              .filter((row) =>
                this.eqs.every(([column, value]) => row[column] === value),
              )
              .map((row) => structuredClone(row)),
            error: null,
          };
        }

        if (
          state.failSnapshotInserts !== undefined &&
          state.failSnapshotInserts > 0
        ) {
          state.failSnapshotInserts -= 1;

          return {
            data: null,
            error: { message: "snapshots are unavailable" },
          };
        }

        if (state.snapshotConflictOnce) {
          state.snapshotConflictOnce = false;
          state.snapshots.push({
            id: `snap-${state.snapshots.length + 1}`,
            created_at: new Date().toISOString(),
            ...structuredClone(this.payload),
          });

          return {
            data: null,
            error: {
              code: "23505",
              message: "duplicate key value violates unique constraint",
            },
          };
        }

        const row = {
          id: `snap-${state.snapshots.length + 1}`,
          created_at: new Date().toISOString(),
          ...structuredClone(this.payload),
        };

        state.snapshots.push(row);

        return { data: { id: row.id }, error: null };
      }

      case "email_send_logs": {
        const matching = () =>
          state.emailSendLogs
            .filter((row) => this.matches(row))
            .sort((a, b) =>
              String(scalar.parse(b.requested_at) ?? "").localeCompare(
                String(scalar.parse(a.requested_at) ?? ""),
              ),
            );

        if (this.operation === "update") {
          for (const row of matching()) {
            Object.assign(row, structuredClone(this.payload));
          }

          return { data: null, error: null };
        }

        if (this.operation === "select") {
          const rows = matching().map((row) => structuredClone(row));

          return {
            data: this.wantsSingle ? (rows[0] ?? null) : rows,
            error: null,
          };
        }

        const row = {
          id: `send-log-${state.emailSendLogs.length + 1}`,
          ...DEFAULTS.email_send_logs,
          ...structuredClone(this.payload),
        };

        state.emailSendLogs.push(row);

        return { data: { id: row.id, status: row.status }, error: null };
      }

      case "email_suppressions": {
        return {
          data: (state.suppressionTypes ?? []).map((type) => ({
            suppression_type: type,
          })),
          error: null,
        };
      }

      case "contribution_operation_audit_events":
      case "contribution_corrections": {
        return { data: [], error: null };
      }

      case "contribution_adjustments": {
        if (this.operation === "update") {
          for (const row of state.adjustments.filter((r) => this.matches(r))) {
            Object.assign(row, structuredClone(this.payload));
          }

          return { data: null, error: null };
        }

        if (this.operation === "insert") {
          const key = this.payload?.idempotency_key;

          if (state.winnerRow && state.winnerRow.idempotency_key === key) {
            state.adjustments.push(state.winnerRow);
            state.winnerRow = undefined;

            return {
              data: null,
              error: { code: "23505", message: "duplicate idempotency key" },
            };
          }

          const row = {
            id: `adj-${state.adjustments.length + 1}`,
            created_at: new Date(
              Date.UTC(2026, 5, 1, 0, 0, state.adjustments.length),
            ).toISOString(),
            ...this.payload,
          };

          state.adjustments.push(row);

          return { data: { id: row.id }, error: null };
        }

        if (this.eqs.some(([column]) => column === "idempotency_key")) {
          state.keyLookups = (state.keyLookups ?? 0) + 1;

          if (state.keyLookups === 2 && state.commitOnSecondKeyLookup) {
            state.adjustments.push(state.commitOnSecondKeyLookup);
            state.commitOnSecondKeyLookup = undefined;
            state.onSecondKeyLookup?.();
          }
        }

        const adjustments = state.adjustments.filter((row) =>
          this.eqs.every(
            ([column, value]) => !(column in row) || row[column] === value,
          ),
        );

        if (
          state.commitOnFirstKeyLookup &&
          this.eqs.some(([column]) => column === "idempotency_key")
        ) {
          state.adjustments.push(state.commitOnFirstKeyLookup);
          state.commitOnFirstKeyLookup = undefined;
        }

        return {
          data: this.wantsSingle ? (adjustments[0] ?? null) : adjustments,
          error: null,
        };
      }

      default: {
        return { data: null, error: null };
      }
    }
  }

  async result() {
    const gate =
      this.operation === "select"
        ? undefined
        : this.state.writeGate?.(
            this.table,
            this.operation,
            this.payload ?? {},
          );

    await gate;

    return this.resolve();
  }
}

function parseStubTimestampNs(value: unknown): bigint {
  const parsed = text.safeParse(value);

  if (!parsed.success) {
    return 0n;
  }

  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(
      parsed.data.trim(),
    );

  if (!match) {
    return 0n;
  }

  const [, y, mo, d, h, mi, s, frac = "", tz = "Z"] = match;

  const baseMs = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
  );

  let offsetMinutes = 0;

  if (tz !== "Z" && tz !== "z") {
    const sign = tz.startsWith("-") ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    offsetMinutes =
      sign *
      (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || 0));
  }

  const utcMs = BigInt(baseMs) - BigInt(offsetMinutes) * 60_000n;

  return utcMs * 1_000_000n + BigInt(frac.slice(0, 9).padEnd(9, "0"));
}

async function runClaimCorrectionReceiptSnapshotStub(state: State, args: Row) {
  const tenantId = String(scalar.parse(args.p_tenant_id) ?? "");
  const donationId = String(scalar.parse(args.p_donation_id) ?? "");

  const adjustmentId = text.safeParse(args.p_adjustment_id).data ?? null;

  const kind = String(scalar.parse(args.p_kind) ?? "");
  const content = args.p_content ?? {};
  const allowResend = args.p_allow_resend === true;
  const inFlightMs = Number(args.p_in_flight_ms ?? 300_000);

  let hasNewer = false;

  if (adjustmentId) {
    const own = state.adjustments.find(
      (row) =>
        row.tenant_id === tenantId &&
        row.donation_id === donationId &&
        row.id === adjustmentId &&
        row.status === "applied",
    );

    if (own) {
      const ownNs = parseStubTimestampNs(own.created_at);
      hasNewer = state.adjustments.some((other) => {
        if (
          other.tenant_id !== tenantId ||
          other.donation_id !== donationId ||
          other.status !== "applied" ||
          other.id === adjustmentId
        ) {
          return false;
        }

        const otherNs = parseStubTimestampNs(other.created_at);

        if (otherNs !== ownNs) {
          return otherNs > ownNs;
        }

        return String(scalar.parse(other.id)) > adjustmentId;
      });
    } else {
      hasNewer = true;
    }
  }

  let snap = adjustmentId
    ? state.snapshots.find(
        (row) =>
          row.tenant_id === tenantId &&
          row.adjustment_id === adjustmentId &&
          row.kind === kind,
      )
    : undefined;

  if (!snap && state.snapshotConflictOnce) {
    state.snapshotConflictOnce = false;
    snap = {
      id: `snap-${state.snapshots.length + 1}`,
      tenant_id: tenantId,
      donation_id: donationId,
      adjustment_id: adjustmentId,
      kind,
      content: structuredClone(content),
      created_at: new Date().toISOString(),
    };
    state.snapshots.push(snap);
  }

  const nowMs = Date.now();

  if (snap) {
    if (kind === "pdf") {
      return {
        data: [
          {
            outcome: "existing_pdf",
            snapshot_id: snap.id,
            snapshot_created_at: snap.created_at,
            snapshot_content: structuredClone(snap.content),
            last_send_status: null,
            is_superseded: hasNewer,
          },
        ],
        error: null,
      };
    }

    const matchingLogs = state.emailSendLogs
      .filter(
        (log) =>
          log.tenant_id === tenantId &&
          (isRecord(log.metadata)
            ? log.metadata.receiptSnapshotId
            : undefined) === snap.id &&
          !state.emailSendLogs.some(
            (other) =>
              other.tenant_id === log.tenant_id && other.resend_of === log.id,
          ),
      )
      .sort(
        (a, b) =>
          String(scalar.parse(b.requested_at) ?? "").localeCompare(
            String(scalar.parse(a.requested_at) ?? ""),
          ) ||
          String(scalar.parse(b.id)).localeCompare(String(scalar.parse(a.id))),
      );

    const latestLog = matchingLogs[0];

    const lastStatus = text.safeParse(latestLog?.status).data ?? null;

    const requestedAt = text.safeParse(latestLog?.requested_at);

    const lastRequestedMs = requestedAt.success
      ? Date.parse(requestedAt.data)
      : Number.NaN;

    if (
      lastStatus === "sent" ||
      lastStatus === "suppressed" ||
      lastStatus === "bounced" ||
      lastStatus === "complained"
    ) {
      return {
        data: [
          {
            outcome: "existing_terminal",
            snapshot_id: snap.id,
            snapshot_created_at: snap.created_at,
            snapshot_content: structuredClone(snap.content),
            last_send_status: lastStatus,
            is_superseded: hasNewer,
          },
        ],
        error: null,
      };
    }

    if (
      lastStatus !== null &&
      lastStatus !== "pending" &&
      lastStatus !== "failed"
    ) {
      return {
        data: [
          {
            outcome: "existing_unrecognized",
            snapshot_id: snap.id,
            snapshot_created_at: snap.created_at,
            snapshot_content: structuredClone(snap.content),
            last_send_status: lastStatus,
            is_superseded: hasNewer,
          },
        ],
        error: null,
      };
    }

    if (lastStatus === null && hasNewer) {
      return {
        data: [
          {
            outcome: "superseded",
            snapshot_id: null,
            snapshot_created_at: null,
            snapshot_content: null,
            last_send_status: null,
            is_superseded: true,
          },
        ],
        error: null,
      };
    }

    const createdAt = text.safeParse(snap.created_at);

    const snapCreatedMs = createdAt.success
      ? Date.parse(createdAt.data)
      : Number.NaN;

    const inFlight =
      lastStatus === null || lastStatus === "pending"
        ? Number.isNaN(snapCreatedMs) || nowMs - snapCreatedMs < inFlightMs
        : !Number.isNaN(lastRequestedMs) &&
          !Number.isNaN(snapCreatedMs) &&
          snapCreatedMs > lastRequestedMs &&
          nowMs - snapCreatedMs < inFlightMs;

    if (inFlight) {
      return {
        data: [
          {
            outcome: "existing_in_flight",
            snapshot_id: snap.id,
            snapshot_created_at: snap.created_at,
            snapshot_content: structuredClone(snap.content),
            last_send_status: lastStatus,
            is_superseded: hasNewer,
          },
        ],
        error: null,
      };
    }

    if (!allowResend) {
      return {
        data: [
          {
            outcome: "existing_not_sent",
            snapshot_id: snap.id,
            snapshot_created_at: snap.created_at,
            snapshot_content: structuredClone(snap.content),
            last_send_status: lastStatus,
            is_superseded: hasNewer,
          },
        ],
        error: null,
      };
    }

    if (hasNewer) {
      return {
        data: [
          {
            outcome: "superseded",
            snapshot_id: null,
            snapshot_created_at: null,
            snapshot_content: null,
            last_send_status: lastStatus,
            is_superseded: true,
          },
        ],
        error: null,
      };
    }

    const bumpedMs = Number.isNaN(lastRequestedMs)
      ? nowMs
      : Math.max(nowMs, lastRequestedMs + 1);

    snap.created_at = new Date(bumpedMs).toISOString();

    return {
      data: [
        {
          outcome: "proceed",
          snapshot_id: snap.id,
          snapshot_created_at: snap.created_at,
          snapshot_content: structuredClone(snap.content),
          last_send_status: lastStatus,
          is_superseded: false,
        },
      ],
      error: null,
    };
  }

  if (hasNewer) {
    return {
      data: [
        {
          outcome: "superseded",
          snapshot_id: null,
          snapshot_created_at: null,
          snapshot_content: null,
          last_send_status: null,
          is_superseded: true,
        },
      ],
      error: null,
    };
  }

  await state.writeGate?.("contribution_receipt_snapshots", "insert", {
    tenant_id: tenantId,
    donation_id: donationId,
    adjustment_id: adjustmentId,
    kind,
    content,
  });

  if (
    state.failSnapshotInserts !== undefined &&
    state.failSnapshotInserts > 0
  ) {
    state.failSnapshotInserts -= 1;

    return {
      data: null,
      error: { message: "snapshots are unavailable" },
    };
  }

  const created = {
    id: `snap-${state.snapshots.length + 1}`,
    tenant_id: tenantId,
    donation_id: donationId,
    adjustment_id: adjustmentId,
    kind,
    content: structuredClone(content),
    created_at: new Date().toISOString(),
  };

  state.snapshots.push(created);

  return {
    data: [
      {
        outcome: "proceed",
        snapshot_id: created.id,
        snapshot_created_at: created.created_at,
        snapshot_content: structuredClone(created.content),
        last_send_status: null,
        is_superseded: false,
      },
    ],
    error: null,
  };
}

export function receiptMailRpc(state: State, name: string, args: Row) {
  return mailRpc(
    {
      logs: state.emailSendLogs,
      gift: (tenantId, giftId) =>
        state.stagedGift.tenant_id === tenantId &&
        state.stagedGift.id === giftId
          ? state.stagedGift
          : undefined,
      gate: (table, operation, payload) =>
        state.writeGate?.(table, operation, rowSchema.parse(payload)),
      ops: state.ops,
    },
    name,
    args,
  );
}

export function stub(state: State): AdminSupabaseClient {
  async function rpc(name: string, args: Row) {
    const mail = await receiptMailRpc(state, name, args);

    if (mail) {
      return mail;
    }

    if (name === "apply_contribution_adjustment_locked") {
      const key = args.p_idempotency_key;

      if (state.winnerRow && state.winnerRow.idempotency_key === key) {
        const winner = state.winnerRow;
        state.adjustments.push(winner);
        state.winnerRow = undefined;

        return {
          data: [
            {
              adjustment_id: winner.id,
              reused: true,
              existing_donation_id: winner.donation_id,
              existing_adjustment_type: winner.adjustment_type,
              existing_effective_values: winner.effective_values,
              stored_receipt_decision: winner.receipt_decision,
              decision_recorded: Boolean(args.p_correction_request_id),
            },
          ],
          error: null,
        };
      }

      const existing = text.safeParse(key).success
        ? state.adjustments.find(
            (row) =>
              row.tenant_id === args.p_tenant_id && row.idempotency_key === key,
          )
        : undefined;

      if (existing) {
        return {
          data: [
            {
              adjustment_id: existing.id,
              reused: true,
              existing_donation_id: existing.donation_id,
              existing_adjustment_type: existing.adjustment_type,
              existing_effective_values: existing.effective_values,
              stored_receipt_decision: existing.receipt_decision,
              decision_recorded: Boolean(args.p_correction_request_id),
            },
          ],
          error: null,
        };
      }

      await state.writeGate?.("contribution_adjustments", "insert", {
        tenant_id: args.p_tenant_id,
        donation_id: args.p_donation_id,
        adjustment_type: args.p_adjustment_type,
        effective_values: args.p_effective_values,
        reason: args.p_reason,
        idempotency_key: args.p_idempotency_key,
      });
      state.ops?.push("insert contribution_adjustments");

      const row = {
        id: `adj-${state.adjustments.length + 1}`,
        tenant_id: args.p_tenant_id,
        donation_id: args.p_donation_id,
        adjustment_type: args.p_adjustment_type,
        status: "applied",
        effective_values: args.p_effective_values ?? {},
        receipt_decision: args.p_expected_receipt_decision,
        reason: args.p_reason,
        actor_profile_id: args.p_actor_profile_id ?? null,
        source_surface: args.p_source_surface,
        base_revision: args.p_base_revision,
        idempotency_key: args.p_idempotency_key ?? null,
        created_at: new Date(
          Date.UTC(2026, 5, 1, 0, 0, state.adjustments.length),
        ).toISOString(),
      };

      state.adjustments.push(row);

      return {
        data: [
          {
            adjustment_id: row.id,
            reused: false,
            existing_donation_id: row.donation_id,
            existing_adjustment_type: row.adjustment_type,
            existing_effective_values: row.effective_values,
            stored_receipt_decision: row.receipt_decision,
            decision_recorded: Boolean(args.p_correction_request_id),
          },
        ],
        error: null,
      };
    }

    if (name === "claim_correction_receipt_snapshot") {
      return await runClaimCorrectionReceiptSnapshotStub(state, args);
    }

    if (name === "check_correction_receipt_claim_current") {
      const tenantId = String(scalar.parse(args.p_tenant_id) ?? "");
      const donationId = String(scalar.parse(args.p_donation_id) ?? "");

      const adjustmentId = text.safeParse(args.p_adjustment_id).data ?? null;

      const snapshotId = String(scalar.parse(args.p_snapshot_id) ?? "");

      const snapExists = state.snapshots.some(
        (row) =>
          row.tenant_id === tenantId &&
          row.donation_id === donationId &&
          row.id === snapshotId &&
          row.kind === "email" &&
          (adjustmentId === null || row.adjustment_id === adjustmentId),
      );

      if (!snapExists) {
        return { data: false, error: null };
      }

      if (adjustmentId === null) {
        const anyApplied = state.adjustments.some(
          (row) =>
            row.tenant_id === tenantId &&
            row.donation_id === donationId &&
            row.status === "applied",
        );

        return { data: !anyApplied, error: null };
      }

      const own = state.adjustments.find(
        (row) =>
          row.tenant_id === tenantId &&
          row.donation_id === donationId &&
          row.id === adjustmentId &&
          row.status === "applied",
      );

      if (!own) {
        return { data: false, error: null };
      }

      const ownNs = parseStubTimestampNs(own.created_at);

      const hasNewer = state.adjustments.some((other) => {
        if (
          other.tenant_id !== tenantId ||
          other.donation_id !== donationId ||
          other.status !== "applied" ||
          other.id === adjustmentId
        ) {
          return false;
        }

        const otherNs = parseStubTimestampNs(other.created_at);

        if (otherNs !== ownNs) {
          return otherNs > ownNs;
        }

        return String(scalar.parse(other.id)) > adjustmentId;
      });

      return { data: !hasNewer, error: null };
    }

    return { data: null, error: null };
  }

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table.startsWith("rpc/")) {
      const result = await rpc(
        table.slice(4),
        await parsePostgrestJsonBody(init, rowSchema),
      );

      return result.error
        ? Response.json(result.error, { status: 400 })
        : Response.json(result.data);
    }

    const query = new QueryBuilder(table, state);

    if (init?.method === "POST") {
      query.insert(await parsePostgrestJsonBody(init, rowSchema));
    }

    if (init?.method === "PATCH") {
      query.update(await parsePostgrestJsonBody(init, rowSchema));
    }

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        query.select(filter);
      } else if (column === "or") {
        query.or(filter.slice(1, -1));
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("neq.")) {
        query.neq(column, filter.slice(4));
      } else if (filter.startsWith("in.(")) {
        query.in(column, filter.slice(4, -1).split(","));
      }
    }

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      query.single();
    }

    const result = await query.result();

    return result.error
      ? Response.json(result.error, { status: 400 })
      : Response.json(result.data);
  });
}

export const allocation = (
  id: string,
  cents: number,
  missionaryId: string,
) => ({
  id,
  amount: cents,
  fund_id: null,
  missionary_id: missionaryId,
  memo: `Memo ${id}`,
});

export function freshState(split: boolean): State {
  return {
    donationMissionaryId: split ? null : X,
    allocations: split
      ? [
          allocation("w", 10_000, W),
          allocation("v", 8000, V),
          allocation("x", 4000, X),
          allocation("gone", 3000, GONE),
        ]
      : [],
    adjustments: [],
    snapshots: [],
    emailSendLogs: [],
    selects: [],
    stagedGift: { ...STAGED_GIFT },
  };
}

export const workerNameLookups = (state: State) =>
  state.selects.filter(
    ([table, columns]) =>
      table === "missionaries" && /\bworker_public_name\b/.test(columns),
  ).length;

const designationContent = z.object({
  designationLines: z.array(
    z.object({
      missionaryId: text.nullable(),
      missionaryName: text.nullable(),
    }),
  ),
});

export const namesOf = (content: unknown) =>
  designationContent
    .parse(content)
    .designationLines.map((line) => [line.missionaryId, line.missionaryName]);
