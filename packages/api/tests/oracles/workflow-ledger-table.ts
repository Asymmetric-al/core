import { z } from "zod";

import { LedgerQuery } from "./workflow-ledger-query";
import {
  boundedText,
  instant,
  only,
  present,
  tableName,
  UnsupportedLedgerQueryError,
  uuidText,
  validate,
  verificationInstant,
} from "./workflow-ledger-rows";
import type {
  Fields,
  FixtureInput,
  FixtureRow,
  Operation,
  Result,
} from "./workflow-ledger-rows";

import type { RequestWorkflowDispatchDeps } from "../../src/workflows/ledger";

export { UnsupportedLedgerQueryError } from "./workflow-ledger-rows";

export type {
  FixtureContext,
  FixtureInput,
  FixtureRow,
} from "./workflow-ledger-rows";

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

type UpsertOptions = { onConflict?: string; ignoreDuplicates?: boolean };

type AuxQuery = Promise<Result> & {
  select: (columns?: string) => AuxQuery;
  update: (fields: Fields) => AuxQuery;
  eq: (field: string, value: unknown) => AuxQuery;
  is: (field: string, value: unknown) => AuxQuery;
  not: (field: string, operator: string, value: unknown) => AuxQuery;
  lte: (field: string, value: unknown) => AuxQuery;
  order: (field: string, options?: Fields) => AuxQuery;
  limit: (count: number) => AuxQuery;
  maybeSingle: () => Promise<Result>;
};

type LedgerAdapter = {
  from: (table: string) =>
    | {
        select: (columns?: string) => LedgerQuery;
        update: (fields: Fields, options?: { count: "exact" }) => LedgerQuery;
        insert: (input: Fields) => LedgerQuery;
        upsert: (input: Fields, options: UpsertOptions) => LedgerQuery;
      }
    | AuxQuery;
  rpc: (
    name:
      | "acquire_workflow_work_claim"
      | "release_workflow_work_claim"
      | "record_workflow_dispatch_outcome"
      | "mark_tenant_email_settings_inbound_proven",
    args: Fields,
  ) => Result | Promise<Result>;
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

const outcomeArgs = z.object({
  id: uuidText,
  dispatched: z.boolean().nullable(),
  attemptAlreadyCounted: z.boolean().nullable(),
  eventIds: z
    .array(z.union([z.null(), z.string(), z.array(z.unknown())]))
    .nullable(),
  code: z.string().nullable(),
  message: z.string().nullable(),
  backoff: z
    .number()
    .refine((value) => Number.isInteger(value))
    .nullable(),
});

const flatEventIds = z.array(z.string());

const claimTtl = z
  .number()
  .refine((value) => Number.isInteger(value) && value >= 1 && value <= 3600);

const releaseArgs = z.object({
  p_claim_id: uuidText,
  p_status: z.enum(["released", "expired"]).optional(),
});

const refusedArgument = (message: string): Result => ({
  data: null,
  error: { code: "22023", message },
});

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
          target: row,
          next: {
            ...row,
            ...structuredClone(patch),
            updated_at: this.now,
          },
        }));

        for (const { next } of updated) {
          validate(next);
        }

        for (const { target, next } of updated) {
          Object.assign(target, next);
          this.writes.push(structuredClone(patch));
        }

        if (patch.status === "dead_letter" && this.omitDeadLetterCount) {
          this.failureOperation = "deadLetter";

          return { data: null, error: null, count: null };
        }

        return updated.map(({ next }) => next);
      },
      options?.count === "exact",
      patch.status === "dead_letter" ? patch : undefined,
    );
  }
  private candidate(input: Fields) {
    const row = {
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
      only(Object.keys(options), ["onConflict", "ignoreDuplicates"]);

      if (
        options.onConflict
          ?.split(",")
          .map((k) => k.trim())
          .sort()
          .join(",") !== "idempotency_key,tenant_id"
      ) {
        throw new UnsupportedLedgerQueryError(
          "unmodelled ledger conflict target",
        );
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
    only(Object.keys(args), inboxOutcomeArguments);
    const settingsId = uuidText.safeParse(args.p_settings_id);
    const verifiedAt = verificationInstant(args.p_connection_verified_at);

    if (!settingsId.success) {
      throw new Error("invalid inbox outcome arguments");
    }

    const id = settingsId.data;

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
    only(Object.keys(args), outcomeArguments);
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

    const parsed = outcomeArgs.safeParse({
      id: args.p_request_id,
      dispatched: args.p_dispatched ?? null,
      eventIds: args.p_event_ids ?? null,
      code: args.p_error_code ?? null,
      message: args.p_error_message ?? null,
      backoff: args.p_retry_backoff_seconds ?? null,
      attemptAlreadyCounted:
        args.p_attempt_already_counted === undefined
          ? false
          : args.p_attempt_already_counted,
    });

    if (!parsed.success) {
      throw new Error("invalid outcome argument");
    }

    const {
      id,
      dispatched,
      eventIds,
      code,
      message,
      backoff,
      attemptAlreadyCounted,
    } = parsed.data;

    const flatIds = eventIds === null ? null : flatEventIds.safeParse(eventIds);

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

    if (dispatched && flatIds !== null && !flatIds.success) {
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
          event_ids: flatIds?.success ? [...flatIds.data] : [],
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

    const claimTenant = uuidText.safeParse(args.p_tenant_id);

    if (!claimTenant.success) {
      throw new Error("invalid claim tenant");
    }

    const tenant = claimTenant.data;

    if (name === "acquire_workflow_work_claim") {
      only(Object.keys(args), [
        "p_tenant_id",
        "p_subject_type",
        "p_subject_id",
        "p_claimed_by",
        "p_ttl_seconds",
      ]);

      const claimText = (key: string, max: number) => {
        const text = boundedText(args[key], max);

        if (text === null) {
          throw new Error(`invalid claim field ${key}`);
        }

        return text;
      };

      const subjectType = claimText("p_subject_type", 64);
      const subjectId = claimText("p_subject_id", 128);
      claimText("p_claimed_by", 128);

      const ttlSeconds = claimTtl.safeParse(
        args.p_ttl_seconds === undefined ? 300 : args.p_ttl_seconds,
      );

      if (!ttlSeconds.success) {
        throw new Error("invalid claim TTL");
      }

      const ttl = ttlSeconds.data;

      const subject = [tenant, subjectType, subjectId].join("/");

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
      throw new UnsupportedLedgerQueryError(`unmodelled ledger RPC ${name}`);
    }

    only(Object.keys(args), ["p_tenant_id", "p_claim_id", "p_status"]);

    const release = releaseArgs.safeParse({
      p_claim_id: args.p_claim_id,
      p_status: args.p_status,
    });

    if (!release.success) {
      throw new Error("invalid release arguments");
    }

    const claimId = release.data.p_claim_id;

    if (this.failedReleaseTenants.has(tenant)) {
      return { data: null, error: { message: "claim release unavailable" } };
    }

    const entry = [...this.claims].find(
      ([key, id]) => key.startsWith(`${tenant}/`) && id === claimId,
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

    let singleCalled = false;

    const query: AuxQuery = Object.assign(
      new Promise<Result>((resolve, reject) => {
        queueMicrotask(() => {
          if (!singleCalled) {
            resolveMany().then(resolve).catch(reject);
          }
        });
      }),
      {
        select: () => query,
        update: () => {
          updating = true;

          return query;
        },
        eq: (field: string, value: unknown) => {
          eqFilters.set(field, value);

          return query;
        },
        is: () => query,
        not: () => query,
        lte: () => query,
        order: () => query,
        limit: (value: number) => {
          count = value;

          return query;
        },
        maybeSingle: () => {
          singleCalled = true;

          return resolveOne();
        },
      },
    );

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
          throw new UnsupportedLedgerQueryError(
            `unmodelled ledger table ${table}`,
          );
        }

        this.outstanding++;

        return {
          select: (selection?: string, ...options: unknown[]) =>
            this.query("read", (rows) => rows).select(selection, ...options),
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
