import { StrictTableQuery } from "../fixtures/strict-table-client";

import type {
  CreateDispatchRequestInput,
  RequestWorkflowDispatchDeps,
  WorkflowDispatchRequestRow,
} from "../../src/workflows/ledger";

type UnvalidatedColumn = "context" | "last_error_code" | "last_error_message";

export type FixtureRow = Omit<
  WorkflowDispatchRequestRow,
  UnvalidatedColumn | "status"
> &
  Record<UnvalidatedColumn, unknown> & {
    status: WorkflowDispatchRequestRow["status"] | "processing";
  };

export type FixtureInput = Omit<CreateDispatchRequestInput, "context"> & {
  context: Record<string, unknown>;
};

export type InboxMessage = {
  id: string;
  tenant_id: string;
  resend_email_id: string;
  initial_dispatch_request_id: string | null;
};

export type DeferredInbox = {
  id: string;
  tenant_id: string;
  connection_verified_at: string;
  resend_api_key_encrypted: string;
};

export type InboxFault = "settings" | "outcome" | "messages";

const INBOUND_EVENT = "email/inbound-email.process.requested";

const inboxOutcomeArguments = [
  "p_settings_id",
  "p_connection_verified_at",
  "p_outcome",
];

type Fields = Record<string, unknown>;

type Result = {
  count?: number | null;
  data: unknown;
  error: { message: string; code?: string } | null;
};

type Operation = "read" | "insert" | "update" | "deadLetter";

const tableName = "workflow_dispatch_requests";

type UpsertOptions = { onConflict?: string; ignoreDuplicates?: boolean };

type AuxQuery = {
  select(columns?: string): AuxQuery;
  update(fields: Fields): AuxQuery;
  eq(field: string, value: unknown): AuxQuery;
  is(field: string, value: unknown): AuxQuery;
  not(field: string, operator: string, value: unknown): AuxQuery;
  lte(field: string, value: unknown): AuxQuery;
  order(field: string, options?: Fields): AuxQuery;
  limit(count: number): AuxQuery;
  maybeSingle(): Promise<Result>;
  then<A = Result, B = never>(
    resolve?: ((value: Result) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B>;
};

type LedgerAdapter = {
  from(table: string):
    | {
        select(columns?: string): LedgerQuery;
        update(fields: Fields, options?: { count: "exact" }): LedgerQuery;
        insert(input: Fields): LedgerQuery;
        upsert(input: Fields, options: UpsertOptions): LedgerQuery;
      }
    | AuxQuery;
  rpc(
    name:
      | "acquire_workflow_work_claim"
      | "release_workflow_work_claim"
      | "record_workflow_dispatch_outcome"
      | "mark_tenant_email_settings_inbound_proven",
    args: Fields,
  ): Result | Promise<Result>;
};

const requiredOutcomeArguments = [
  "p_request_id",
  "p_dispatched",
  "p_event_ids",
  "p_error_code",
  "p_error_message",
  "p_retry_backoff_seconds",
];

const outcomeArguments = [
  ...requiredOutcomeArguments,
  "p_attempt_already_counted",
];

const refusedArgument = (message: string): Result => ({
  data: null,
  error: { code: "22023", message },
});

const lengths = {
  product_area: 64,
  workflow_name: 128,
  subject_type: 64,
  subject_id: 128,
  idempotency_key: 256,
};

const timestamps = [
  "next_attempt_at",
  "created_at",
  "updated_at",
  "dispatched_at",
  "dead_letter_at",
];

const columns = [
  "id",
  "tenant_id",
  ...Object.keys(lengths),
  "schema_version",
  "status",
  "dispatch_attempts",
  ...timestamps,
  "event_ids",
  "context",
  "last_error_code",
  "last_error_message",
];

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class UnsupportedLedgerQuery extends Error {}

function supported(field: string) {
  if (!columns.includes(field)) {
    throw new UnsupportedLedgerQuery(`unmodelled ledger column ${field}`);
  }

  return field as keyof FixtureRow;
}

function only(fields: Fields, names: string[]) {
  for (const field of Object.keys(fields)) {
    if (!names.includes(field)) {
      throw new UnsupportedLedgerQuery(`unmodelled argument ${field}`);
    }
  }
}

function present(fields: Fields) {
  for (const key of Object.keys(fields)) {
    supported(key);
  }

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
}

function instant(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error("invalid ledger timestamp");
  }

  return Date.parse(value);
}

function verificationInstant(value: unknown) {
  const milliseconds = instant(value);
  const fraction = /\.(\d+)/.exec(String(value))?.[1] ?? "";

  if (fraction.length > 6) {
    throw new Error("unsupported inbox verification precision");
  }

  return (
    BigInt(milliseconds) * 1000n + BigInt(fraction.padEnd(6, "0").slice(3))
  );
}

function validate(row: Fields): asserts row is Fields & FixtureRow {
  for (const [name, max] of Object.entries(lengths)) {
    const value = row[supported(name)];

    if (typeof value !== "string" || !value.length || [...value].length > max) {
      throw new Error(`invalid ledger field ${name}`);
    }
  }

  if (
    typeof row.id !== "string" ||
    !uuid.test(row.id) ||
    typeof row.tenant_id !== "string" ||
    !uuid.test(row.tenant_id) ||
    typeof row.schema_version !== "number" ||
    !Number.isInteger(row.schema_version) ||
    row.schema_version < 1 ||
    typeof row.dispatch_attempts !== "number" ||
    !Number.isInteger(row.dispatch_attempts) ||
    row.dispatch_attempts < 0 ||
    typeof row.status !== "string" ||
    !["pending", "processing", "dispatched", "failed", "dead_letter"].includes(
      row.status,
    ) ||
    row.context == null ||
    !Array.isArray(row.event_ids) ||
    !row.event_ids.every((id) => typeof id === "string")
  ) {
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

function comparable(column: string, value: unknown) {
  if (value === null || value === undefined) {
    return null;
  }

  if (timestamps.includes(column)) {
    return instant(value);
  }

  if (typeof value === "number" || typeof value === "string") {
    return value;
  }

  throw new UnsupportedLedgerQuery(`unmodelled ledger comparison ${column}`);
}

class LedgerQuery {
  private readonly filters: ((row: FixtureRow) => boolean)[] = [];
  private readonly orders: {
    column: keyof FixtureRow;
    ascending: boolean;
    nullsFirst: boolean;
  }[] = [];
  private count = Infinity;
  private projection: string | null = null;
  private mode: "single" | "maybeSingle" | null = null;
  constructor(
    private readonly execute: (
      matches: (row: FixtureRow) => boolean,
    ) => FixtureRow[] | Result,
    private readonly exactCount = false,
  ) {}
  eq(field: string, value: unknown) {
    if (field === "tenants.status") {
      this.filters.push(() => value === "active");

      return this;
    }

    return this.in(field, [value]);
  }
  neq(field: string, value: unknown) {
    const column = supported(field);
    const excluded = comparable(field, value);
    this.filters.push((row) => {
      const actual = comparable(field, row[column]);

      return actual !== null && excluded !== null && actual !== excluded;
    });

    return this;
  }
  in(field: string, values: unknown[]) {
    const column = supported(field);

    const allowed = values
      .map((value) => comparable(field, value))
      .filter((value) => value !== null);

    this.filters.push((row) => {
      const value = comparable(field, row[column]);

      return value !== null && allowed.includes(value);
    });

    return this;
  }
  lte(field: string, upper: unknown) {
    const column = supported(field);
    const limit = comparable(field, upper);
    this.filters.push((row) => {
      const value = comparable(field, row[column]);

      return value !== null && limit !== null && value <= limit;
    });

    return this;
  }
  order(
    field: string,
    options: { ascending?: boolean; nullsFirst?: boolean } = {},
  ) {
    only(options, ["ascending", "nullsFirst"]);
    const ascending = options.ascending ?? true;
    this.orders.push({
      column: supported(field),
      ascending,
      nullsFirst: options.nullsFirst ?? !ascending,
    });

    return this;
  }
  limit(count: number) {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error("invalid ledger limit");
    }

    this.count = count;

    return this;
  }
  select(columns = "*", ...options: unknown[]) {
    if (options.length) {
      throw new UnsupportedLedgerQuery("unmodelled ledger select options");
    }

    const stripped = columns
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && part !== "tenants!inner(status)");

    if (stripped.length !== 1 || stripped[0] !== "*") {
      for (const key of stripped) {
        supported(key);
      }
    }

    this.projection = stripped.length ? stripped.join(", ") : "*";

    return this;
  }
  single() {
    this.mode = "single";

    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";

    return this;
  }
  private async result(): Promise<Result> {
    const response = this.execute((row) =>
      this.filters.every((filter) => filter(row)),
    );

    if (!Array.isArray(response)) {
      return response;
    }

    const count = this.exactCount ? { count: response.length } : {};

    if (this.projection === null) {
      return { data: null, error: null, ...count };
    }

    const rows = response
      .sort((a, b) => {
        for (const { column, ascending, nullsFirst } of this.orders) {
          const left = comparable(column, a[column]);
          const right = comparable(column, b[column]);

          if (left === right) {
            continue;
          }

          if (left === null || right === null) {
            return (left === null) === nullsFirst ? -1 : 1;
          }

          return (left < right ? -1 : 1) * (ascending ? 1 : -1);
        }

        return 0;
      })
      .slice(0, this.count)
      .map((row) => ({ ...structuredClone(row) }));

    const query = new StrictTableQuery(tableName, rows).select(this.projection);
    const projected = this.mode ? await query[this.mode]() : await query;

    return { ...projected, ...count };
  }
  then<A = Result, B = never>(
    resolve?: ((value: Result) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ) {
    return this.result().then(resolve, reject);
  }
}

export class WorkflowLedgerTable {
  readonly rows: FixtureRow[] = [];
  readonly writes: object[] = [];
  readonly readTenants: string[] = [];
  readonly failedReleaseTenants = new Set<string>();
  readonly claimsTakenOver = new Set<string>();
  readonly claims = new Map<string, string>();
  held: string | null = null;
  now = "";
  fault?: Operation;
  omitDeadLetterCount = false;
  failureOperation: Operation | null = null;
  beforeWrite: (() => void) | null = null;
  beforeDeadLetter?: (patch: Fields, exactCount: boolean) => void;
  autoOwnInbound = false;
  readonly inbox: InboxMessage[] = [];
  readonly deferredInboxes: DeferredInbox[] = [];
  readonly inboxOutcomes: { settingsId: string; outcome: string }[] = [];
  inboxFault: InboxFault | null = null;
  private sequence = 0;
  private outstanding = 0;
  assertComplete() {
    if (this.outstanding !== 0) {
      throw new Error("incomplete ledger query chain");
    }
  }
  private query(
    op: Operation,
    run: (rows: FixtureRow[]) => FixtureRow[] | Result,
    exactCount = false,
    deadLetterPatch?: Fields,
  ) {
    return new LedgerQuery((matches) => {
      this.outstanding--;

      if (deadLetterPatch) {
        this.beforeDeadLetter?.(deadLetterPatch, exactCount);
      }

      if (op === this.fault) {
        this.failureOperation = op;

        return { data: null, error: { message: "scripted storage failure" } };
      }

      if (op === "update") {
        this.beforeWrite?.();
      }

      const matched = this.rows.filter(matches);

      if (op === "read") {
        this.readTenants.push(...matched.map((row) => row.tenant_id));
      }

      return run(matched);
    }, exactCount);
  }
  private update(fields: Fields, options?: { count: "exact" }) {
    const patch = present(fields);

    return this.query(
      patch.status === "dead_letter" && this.fault === "deadLetter"
        ? "deadLetter"
        : "update",
      (rows) => {
        const updated = rows.map((row) => ({
          ...row,
          ...structuredClone(patch),
          updated_at: this.now,
        }));

        updated.forEach(validate);

        for (const [i, row] of updated.entries()) {
          Object.assign(rows[i]!, row);
          this.writes.push(structuredClone(patch));
        }

        if (patch.status === "dead_letter" && this.omitDeadLetterCount) {
          this.failureOperation = "deadLetter";

          return { data: null, error: null, count: null };
        }

        return updated;
      },
      options?.count === "exact",
      patch.status === "dead_letter" ? patch : undefined,
    );
  }
  private candidate(input: Fields) {
    const row: Fields = {
      id: `dddddddd-dddd-4ddd-8ddd-${String(this.rows.length + 1).padStart(12, "0")}`,
      dispatch_attempts: 0,
      event_ids: [],
      next_attempt_at: this.now,
      last_error_code: null,
      last_error_message: null,
      dispatched_at: null,
      dead_letter_at: null,
      created_at: this.now,
      updated_at: this.now,
      schema_version: 1,
      status: "pending",
      context: {},
      ...present(input),
    };

    validate(row);

    return row;
  }
  private insert(input: Fields, options?: UpsertOptions) {
    if (options) {
      only(options, ["onConflict", "ignoreDuplicates"]);

      if (
        options.onConflict
          ?.split(",")
          .map((k) => k.trim())
          .sort()
          .join(",") !== "idempotency_key,tenant_id"
      ) {
        throw new UnsupportedLedgerQuery("unmodelled ledger conflict target");
      }
    }

    return this.query("insert", () => {
      const row = this.candidate(input);

      const existing = this.rows.find(
        (item) =>
          item.tenant_id === row.tenant_id &&
          item.idempotency_key === row.idempotency_key,
      );

      if (existing) {
        if (!options) {
          return {
            data: null,
            error: { code: "23505", message: "duplicate ledger key" },
          };
        }

        if (options.ignoreDuplicates) {
          return [];
        }

        Object.assign(existing, present(input), { updated_at: this.now });
        this.writes.push(structuredClone(existing));

        return [existing];
      }

      this.rows.push(structuredClone(row));
      this.writes.push(structuredClone(row));
      this.linkInbound(row);

      return [row];
    });
  }
  private linkInbound(row: FixtureRow) {
    if (
      row.workflow_name !== INBOUND_EVENT ||
      row.subject_type !== "email_inbound_message" ||
      row.product_area !== "email" ||
      !(
        row.idempotency_key.startsWith("inbound-email/") ||
        row.idempotency_key === `inbound-email-row/${row.subject_id}`
      )
    ) {
      return;
    }

    for (const message of this.inbox) {
      if (
        message.tenant_id === row.tenant_id &&
        message.id === row.subject_id &&
        (row.idempotency_key === `inbound-email/${message.resend_email_id}` ||
          row.idempotency_key === `inbound-email-row/${message.id}`)
      ) {
        message.initial_dispatch_request_id = row.id;
      }
    }
  }
  private recordInboxOutcome(args: Fields): Result {
    only(args, inboxOutcomeArguments);
    const id = args.p_settings_id;
    const verifiedAt = verificationInstant(args.p_connection_verified_at);

    if (typeof id !== "string" || !uuid.test(id)) {
      throw new Error("invalid inbox outcome arguments");
    }

    const outcome = args.p_outcome;

    if (outcome !== "recovered" && outcome !== "incomplete") {
      return refusedArgument("The inbound recovery outcome is not valid.");
    }

    if (this.inboxFault === "outcome") {
      return { data: null, error: { message: "scripted inbox failure" } };
    }

    const settings = this.deferredInboxes.find((item) => item.id === id);

    if (
      !settings ||
      verificationInstant(settings.connection_verified_at) !== verifiedAt ||
      this.inboxOutcomes.some((item) => item.settingsId === id)
    ) {
      return { data: false, error: null };
    }

    this.inboxOutcomes.push({ settingsId: id, outcome });

    return { data: true, error: null };
  }
  deliverElsewhere(row: FixtureRow, receipt: string) {
    if (row.status !== "failed" && row.status !== "pending") {
      return false;
    }

    const delivered = {
      ...row,
      status: "dispatched",
      dispatched_at: this.now,
      event_ids: [receipt],
      dispatch_attempts: row.dispatch_attempts + 1,
      last_error_code: null,
      last_error_message: null,
      updated_at: this.now,
    };

    validate(delivered);
    Object.assign(row, delivered);

    return true;
  }
  refusedElsewhere(id: string, refusals: number, parks: boolean) {
    const row = this.rows.find((item) => item.id === id);

    if (!row || (row.status !== "pending" && row.status !== "failed")) {
      return false;
    }

    const attempts = row.dispatch_attempts + refusals;

    const moved = {
      ...row,
      status: parks ? "dead_letter" : "failed",
      dispatch_attempts: attempts,
      last_error_code: "workflow_dispatch_failed",
      last_error_message: "executor refused",
      next_attempt_at: new Date(
        Date.parse(this.now) + 60_000 * attempts,
      ).toISOString(),
      dead_letter_at: parks ? this.now : row.dead_letter_at,
      updated_at: this.now,
    };

    validate(moved);
    Object.assign(row, moved);

    return true;
  }
  seedStored(input: FixtureInput, due = this.now) {
    const row = this.candidate({
      tenant_id: input.tenantId,
      idempotency_key: input.idempotencyKey,
      product_area: input.productArea,
      workflow_name: input.workflowName,
      subject_type: input.subject.type,
      subject_id: input.subject.id,
      context: input.context ?? {},
      next_attempt_at: due,
    });

    if (
      this.rows.some(
        (r) =>
          r.tenant_id === row.tenant_id &&
          r.idempotency_key === row.idempotency_key,
      )
    ) {
      throw new Error("stored fixture must have its own key");
    }

    this.rows.push(row);

    return structuredClone(row);
  }
  private recordOutcome(args: Fields): Result {
    only(args, outcomeArguments);
    const sent = outcomeArguments.filter((name) => args[name] !== undefined);

    const sentRequired = requiredOutcomeArguments.filter(
      (name) => args[name] !== undefined,
    );

    if (sentRequired.length < requiredOutcomeArguments.length) {
      return {
        data: null,
        error: {
          code: "PGRST202",
          message: `Could not find the function public.record_workflow_dispatch_outcome(${[
            ...sent,
          ]
            .sort()
            .join(", ")}) in the schema cache`,
        },
      };
    }

    const id = args.p_request_id;
    const dispatched = args.p_dispatched ?? null;
    const eventIds = args.p_event_ids ?? null;
    const code = args.p_error_code ?? null;
    const message = args.p_error_message ?? null;
    const backoff = args.p_retry_backoff_seconds ?? null;

    const attemptAlreadyCounted =
      args.p_attempt_already_counted === undefined
        ? false
        : args.p_attempt_already_counted;

    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      (dispatched !== null && typeof dispatched !== "boolean") ||
      (attemptAlreadyCounted !== null &&
        typeof attemptAlreadyCounted !== "boolean") ||
      (eventIds !== null &&
        !(
          Array.isArray(eventIds) &&
          eventIds.every(
            (item) =>
              item === null || typeof item === "string" || Array.isArray(item),
          )
        )) ||
      (code !== null && typeof code !== "string") ||
      (message !== null && typeof message !== "string") ||
      (backoff !== null &&
        !(typeof backoff === "number" && Number.isInteger(backoff)))
    ) {
      throw new Error("invalid outcome argument");
    }

    if (this.fault === "update") {
      this.failureOperation = "update";

      return { data: null, error: { message: "scripted storage failure" } };
    }

    this.beforeWrite?.();
    const row = this.rows.find((item) => item.id === id);

    if (!row) {
      return {
        data: { outcome: "unknown_anchor", request_id: id },
        error: null,
      };
    }

    if (dispatched === null) {
      return refusedArgument("A dispatch outcome is accepted or refused");
    }

    if (attemptAlreadyCounted === null) {
      return refusedArgument("Attempt counted flag must be true or false");
    }

    if (dispatched && (code !== null || message !== null)) {
      return refusedArgument("An accepted dispatch carries no error");
    }

    if (dispatched && backoff !== null) {
      return refusedArgument("An accepted dispatch carries no retry backoff");
    }

    if (
      dispatched &&
      eventIds !== null &&
      !eventIds.every((item) => typeof item === "string")
    ) {
      return refusedArgument("Event ids are one flat list without a null");
    }

    if (!dispatched && eventIds !== null && eventIds.length > 0) {
      return refusedArgument("A refused dispatch carries no event ids");
    }

    if (!dispatched && (code === null || /^[ \t\n\r\f\v]*$/.test(code))) {
      return refusedArgument("A refused dispatch names its error code");
    }

    if (!dispatched && (backoff === null || backoff < 0 || backoff > 86_400)) {
      return refusedArgument(
        "Retry backoff seconds must be between 0 and 86400",
      );
    }

    const answer = (outcome: "recorded" | "unchanged"): Result => ({
      data: {
        outcome,
        request: structuredClone(row),
        tenant_id: row.tenant_id,
      },
      error: null,
    });

    const takesOutcome =
      row.status === "pending" ||
      row.status === "failed" ||
      (dispatched && row.status === "dead_letter");

    if (!takesOutcome) {
      return answer("unchanged");
    }

    if (attemptAlreadyCounted && row.dispatch_attempts < 1) {
      return refusedArgument(
        "An already-counted dispatch requires a recorded attempt",
      );
    }

    const attempts = attemptAlreadyCounted
      ? row.dispatch_attempts
      : row.dispatch_attempts + 1;

    const patch = dispatched
      ? {
          status: "dispatched",
          dispatch_attempts: attempts,
          event_ids: [...(eventIds ?? [])],
          dispatched_at: this.now,
          last_error_code: null,
          last_error_message: null,
        }
      : {
          status: "failed",
          dispatch_attempts: attempts,
          last_error_code: code,
          last_error_message: message,
          next_attempt_at: new Date(
            instant(this.now) + (backoff ?? 0) * 1000 * attempts,
          ).toISOString(),
        };

    const recorded = { ...row, ...patch, updated_at: this.now };
    validate(recorded);
    Object.assign(row, recorded);
    this.writes.push(structuredClone(patch));

    return answer("recorded");
  }
  private rpc(name: string, args: Fields) {
    if (name === "record_workflow_dispatch_outcome") {
      return this.recordOutcome(args);
    }

    if (name === "mark_tenant_email_settings_inbound_proven") {
      return this.recordInboxOutcome(args);
    }

    const tenant = args.p_tenant_id;

    if (typeof tenant !== "string" || !uuid.test(tenant)) {
      throw new Error("invalid claim tenant");
    }

    if (name === "acquire_workflow_work_claim") {
      only(args, [
        "p_tenant_id",
        "p_subject_type",
        "p_subject_id",
        "p_claimed_by",
        "p_ttl_seconds",
      ]);

      for (const [key, max] of [
        ["p_subject_type", 64],
        ["p_subject_id", 128],
        ["p_claimed_by", 128],
      ] as const) {
        const value = args[key];

        if (
          typeof value !== "string" ||
          !value.length ||
          [...value].length > max
        ) {
          throw new Error(`invalid claim field ${key}`);
        }
      }

      const ttl = args.p_ttl_seconds === undefined ? 300 : args.p_ttl_seconds;

      if (
        typeof ttl !== "number" ||
        !Number.isInteger(ttl) ||
        ttl < 1 ||
        ttl > 3600
      ) {
        throw new Error("invalid claim TTL");
      }

      const subject = [tenant, args.p_subject_type, args.p_subject_id].join(
        "/",
      );

      if (subject === this.held || this.claims.has(subject)) {
        return { data: { acquired: false, tenant_id: tenant }, error: null };
      }

      const id = `cccccccc-cccc-4ccc-8ccc-${String(++this.sequence).padStart(12, "0")}`;
      this.claims.set(subject, id);

      return {
        data: {
          acquired: true,
          claim_id: id,
          tenant_id: tenant,
          expires_at: new Date(instant(this.now) + ttl * 1000).toISOString(),
        },
        error: null,
      };
    }

    if (name !== "release_workflow_work_claim") {
      throw new UnsupportedLedgerQuery(`unmodelled ledger RPC ${name}`);
    }

    only(args, ["p_tenant_id", "p_claim_id", "p_status"]);

    if (
      typeof args.p_claim_id !== "string" ||
      !uuid.test(args.p_claim_id) ||
      (args.p_status !== undefined &&
        args.p_status !== "released" &&
        args.p_status !== "expired")
    ) {
      throw new Error("invalid release arguments");
    }

    if (this.failedReleaseTenants.has(tenant)) {
      return { data: null, error: { message: "claim release unavailable" } };
    }

    const entry = [...this.claims].find(
      ([key, id]) => key.startsWith(`${tenant}/`) && id === args.p_claim_id,
    );

    if (entry && this.claimsTakenOver.has(tenant)) {
      this.claims.set(
        entry[0],
        `bbbbbbbb-bbbb-4bbb-8bbb-${String(++this.sequence).padStart(12, "0")}`,
      );

      return { data: { released: false, tenant_id: tenant }, error: null };
    }

    return {
      data: {
        released: entry ? this.claims.delete(entry[0]) : false,
        tenant_id: tenant,
      },
      error: null,
    };
  }
  private auxTable(
    table: "email_inbound_messages" | "tenant_email_settings" | "tenants",
  ): AuxQuery {
    const eqFilters = new Map<string, unknown>();
    let updating = false;
    let count = Infinity;

    const failed = (fault: InboxFault): Result | null =>
      this.inboxFault === fault
        ? { data: null, error: { message: "scripted inbox failure" } }
        : null;

    const resolveMany = async (): Promise<Result> => {
      if (updating) {
        return { data: [], error: null };
      }

      if (table === "email_inbound_messages") {
        return (
          failed("messages") ?? {
            data: this.inbox
              .filter((message) => message.initial_dispatch_request_id === null)
              .slice(0, count)
              .map(({ id, tenant_id, resend_email_id }) => ({
                id,
                tenant_id,
                resend_email_id,
              })),
            error: null,
          }
        );
      }

      if (table === "tenant_email_settings") {
        return (
          failed("settings") ?? {
            data: structuredClone(this.deferredInboxes.slice(0, count)),
            error: null,
          }
        );
      }

      return { data: [], error: null };
    };

    const resolveOne = async (): Promise<Result> => {
      if (table === "tenants") {
        return { data: { status: "active" }, error: null };
      }

      const message = this.inbox.find(
        (item) =>
          item.id === eqFilters.get("id") &&
          item.tenant_id === eqFilters.get("tenant_id"),
      );

      if (table === "email_inbound_messages" && message) {
        return {
          data: {
            initial_dispatch_request_id: message.initial_dispatch_request_id,
          },
          error: null,
        };
      }

      if (table === "email_inbound_messages" && this.autoOwnInbound) {
        const subjectId = eqFilters.get("id");
        const tenantId = eqFilters.get("tenant_id");

        const owner = this.rows.find(
          (row) => row.subject_id === subjectId && row.tenant_id === tenantId,
        );

        return {
          data: { initial_dispatch_request_id: owner?.id ?? null },
          error: null,
        };
      }

      return { data: null, error: null };
    };

    const query: AuxQuery = {
      select: () => query,
      update: () => {
        updating = true;

        return query;
      },
      eq: (field, value) => {
        eqFilters.set(field, value);

        return query;
      },
      is: () => query,
      not: () => query,
      lte: () => query,
      order: () => query,
      limit: (value) => {
        count = value;

        return query;
      },
      maybeSingle: () => resolveOne(),
      then: (resolve, reject) => resolveMany().then(resolve, reject),
    };

    return query;
  }
  client(beforeRecord?: () => Promise<void>) {
    const adapter = {
      from: (table: string) => {
        if (
          table === "email_inbound_messages" ||
          table === "tenant_email_settings" ||
          table === "tenants"
        ) {
          return this.auxTable(table);
        }

        if (table !== tableName) {
          throw new UnsupportedLedgerQuery(`unmodelled ledger table ${table}`);
        }

        this.outstanding++;

        return {
          select: (columns?: string, ...options: unknown[]) =>
            this.query("read", (rows) => rows).select(columns, ...options),
          update: this.update.bind(this),
          insert: (input: Fields) => this.insert(input),
          upsert: this.insert.bind(this),
        };
      },
      rpc: (name, args) =>
        beforeRecord && name === "record_workflow_dispatch_outcome"
          ? beforeRecord().then(() => this.rpc(name, args))
          : this.rpc(name, args),
    } satisfies LedgerAdapter;

    return adapter as unknown as RequestWorkflowDispatchDeps["client"];
  }
}
