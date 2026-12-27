import { z } from "zod";

import { LedgerQuery } from "./workflow-ledger-query";
import {
  boundedText,
  instant,
  only,
  present,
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

import type { Database, Json } from "@asym/database/types";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";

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

export type RetryingEmail = {
  id: string;
  tenant_id: string;
  attachment_retrieval_attempts: number;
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

type AuxQuery<Row, Single> = Promise<Result<Row[]>> & {
  select: (columns?: string) => AuxQuery<Row, Single>;
  update: (fields: Fields) => AuxQuery<Row, Single>;
  eq: (field: string, value: unknown) => AuxQuery<Row, Single>;
  is: (field: string, value: unknown) => AuxQuery<Row, Single>;
  not: (
    field: string,
    operator: string,
    value: unknown,
  ) => AuxQuery<Row, Single>;
  lte: (field: string, value: unknown) => AuxQuery<Row, Single>;
  gt: (field: string, value: unknown) => AuxQuery<Row, Single>;
  order: (field: string, options?: Fields) => AuxQuery<Row, Single>;
  limit: (count: number) => AuxQuery<Row, Single>;
  maybeSingle: () => Promise<Result<Single>>;
};

function auxQuery<Row, Single>(
  many: (count: number, filters: Map<string, unknown>) => Result<Row[]>,
  one: (filters: Map<string, unknown>) => Result<Single>,
) {
  const eqFilters = new Map<string, unknown>();
  let updating = false;
  let count = Infinity;

  const resolveMany = async (): Promise<Result<Row[]>> =>
    updating ? { data: [], error: null } : many(count, eqFilters);

  const resolveOne = async () => one(eqFilters);
  let singleCalled = false;

  const query: AuxQuery<Row, Single> = Object.assign(
    new Promise<Result<Row[]>>((resolve, reject) => {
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
      gt: (field: string, value: unknown) => {
        eqFilters.set(`${field}>`, value);

        return query;
      },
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

type Commands = Pick<
  Database["public"]["Functions"],
  | "acquire_workflow_work_claim"
  | "release_workflow_work_claim"
  | "record_workflow_dispatch_outcome"
  | "mark_tenant_email_settings_inbound_proven"
  | "mail_inbound_store"
  | "inbound_email_record_attachments"
>;

type CommandHandlers = {
  [Name in keyof Commands]: (
    args: Fields,
  ) => Name extends "mail_inbound_store"
    ? PromiseLike<PostgrestSingleResponse<Commands[Name]["Returns"]>>
    : | Result<Commands[Name]["Returns"]>
      | Promise<Result<Commands[Name]["Returns"]>>;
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

const retryEndArgs = z.strictObject({
  p_expected_tenant_id: uuidText,
  p_inbound_email_id: uuidText,
  p_status: z.literal("failed"),
  p_attempts: z.number().int(),
  p_count: z.null(),
  p_error: z.string().min(1),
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
  readonly staffClaims = new Set<string>();
  held: string | null = null;
  now = "";
  fault?: Operation;
  omitDeadLetterCount = false;
  failureOperation: Operation | null = null;
  beforeWrite: (() => void) | null = null;
  beforeDeadLetter?: (patch: Fields, exactCount: boolean) => void;
  autoOwnInbound = false;
  storeInbound?: (
    args: Commands["mail_inbound_store"]["Args"],
  ) => PromiseLike<PostgrestSingleResponse<Json>>;
  readonly inbox: InboxMessage[] = [];
  readonly retrying: RetryingEmail[] = [];
  readonly endedRetries: Fields[] = [];
  retryEndFails = false;
  retryClaimFails = false;
  retryScanFault: "emails" | "dispatches" | null = null;
  private retryLookupFails = false;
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

      if (op === "read" && this.retryLookupFails) {
        this.retryLookupFails = false;

        return { data: null, error: { message: "scripted retry failure" } };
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

        if (
          patch.status === "dead_letter" &&
          options?.count === "exact" &&
          this.omitDeadLetterCount
        ) {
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
  private recordInboxOutcome(args: Fields): Result<boolean> {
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
  receiveRetry(
    email: RetryingEmail,
    attempts: number,
    dead: boolean,
    due: string,
  ) {
    const row = this.candidate({
      tenant_id: email.tenant_id,
      idempotency_key: `inbound-email-retry/${email.id}/attachments/attempt-${email.attachment_retrieval_attempts}`,
      product_area: "email",
      workflow_name: INBOUND_EVENT,
      subject_type: "email_inbound_message",
      subject_id: email.id,
      context: { retryKind: "attachments" },
      dispatch_attempts: attempts,
      status: dead ? "dead_letter" : "failed",
      dead_letter_at: dead ? this.now : null,
      next_attempt_at: due,
    });

    this.rows.push(row);
    this.retrying.push(email);

    return row;
  }
  private recordOutcome(args: Fields): Result<Json> {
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

    const answer = (outcome: "recorded" | "unchanged"): Result<Json> => ({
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
  private claim(name: string, args: Fields): Result<Json> {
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

      if (
        this.retryClaimFails &&
        subjectType === "inbound_email_attachments_retry"
      ) {
        return { data: null, error: { message: "scripted retry failure" } };
      }

      if (
        subject === this.held ||
        this.staffClaims.has(subject) ||
        this.claims.has(subject)
      ) {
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
  private endRetry(args: Fields): Result<Json> {
    if (this.retryEndFails) {
      return { data: null, error: { message: "scripted retry failure" } };
    }

    if (!retryEndArgs.safeParse(args).success) {
      return refusedArgument("The attachment outcome is not valid.");
    }

    this.endedRetries.push(args);

    const ended = this.retrying.findIndex(
      (email) =>
        email.id === args.p_inbound_email_id &&
        email.tenant_id === args.p_expected_tenant_id &&
        email.attachment_retrieval_attempts + 1 === args.p_attempts,
    );

    if (ended !== -1) {
      this.retrying.splice(ended, 1);
    }

    return { data: { status: "failed", updated: true }, error: null };
  }
  private inboxFailure(fault: InboxFault): Result | null {
    return this.inboxFault === fault
      ? { data: null, error: { message: "scripted inbox failure" } }
      : null;
  }
  private retryScan(count: number, afterId: unknown) {
    const after = uuidText.optional().parse(afterId);

    if (this.retryScanFault === "emails") {
      return { data: null, error: { message: "scripted retry failure" } };
    }

    this.retryLookupFails =
      this.retryScanFault === "dispatches" && this.retrying.length > 0;

    return {
      data: this.retrying
        .filter((email) => after === undefined || email.id > after)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, count)
        .map((email) => ({ ...email, resend_email_id: "provider-1" })),
      error: null,
    };
  }
  private inboxTable() {
    return auxQuery(
      (count, eqFilters) => {
        if (eqFilters.get("attachment_retrieval_status") === "retrying") {
          return this.retryScan(count, eqFilters.get("id>"));
        }

        return (
          this.inboxFailure("messages") ?? {
            data: this.inbox
              .filter((message) => message.initial_dispatch_request_id === null)
              .slice(0, count)
              .map(({ id, tenant_id, resend_email_id }) => ({
                id,
                tenant_id,
                resend_email_id,
                attachment_retrieval_attempts: 0,
              })),
            error: null,
          }
        );
      },
      (eqFilters) => {
        const message = this.inbox.find(
          (item) =>
            item.id === eqFilters.get("id") &&
            item.tenant_id === eqFilters.get("tenant_id"),
        );

        if (message) {
          return {
            data: {
              initial_dispatch_request_id: message.initial_dispatch_request_id,
            },
            error: null,
          };
        }

        if (this.autoOwnInbound) {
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
      },
    );
  }
  private ledgerTable() {
    this.outstanding++;

    return {
      select: <Name extends string>(selection: Name, ...options: unknown[]) =>
        this.query("read", (rows) => rows).select(selection, ...options),
      update: this.update.bind(this),
      insert: (input: Fields) => this.insert(input),
      upsert: this.insert.bind(this),
    };
  }
  client(beforeRecord?: () => Promise<void>) {
    const ledger = () => this.ledgerTable();
    const inbox = () => this.inboxTable();

    const settings = (count: number) =>
      this.inboxFailure("settings") ?? {
        data: structuredClone(this.deferredInboxes.slice(0, count)),
        error: null,
      };

    const tables = {
      get workflow_dispatch_requests() {
        return ledger();
      },
      get email_inbound_messages() {
        return inbox();
      },
      get tenant_email_settings() {
        return auxQuery(settings, () => ({ data: null, error: null }));
      },
      get tenants() {
        return auxQuery(
          () => ({ data: [], error: null }),
          () => ({ data: { status: "active" }, error: null }),
        );
      },
    };

    const commands: CommandHandlers = {
      record_workflow_dispatch_outcome: (args) =>
        beforeRecord
          ? beforeRecord().then(() => this.recordOutcome(args))
          : this.recordOutcome(args),
      mark_tenant_email_settings_inbound_proven: (args) =>
        this.recordInboxOutcome(args),
      acquire_workflow_work_claim: (args) =>
        this.claim("acquire_workflow_work_claim", args),
      release_workflow_work_claim: (args) =>
        this.claim("release_workflow_work_claim", args),
      inbound_email_record_attachments: (args) => this.endRetry(args),
      mail_inbound_store: (args) => {
        if (!this.storeInbound || args.p_message === undefined) {
          throw new UnsupportedLedgerQueryError(
            "unmodelled ledger RPC mail_inbound_store",
          );
        }

        only(Object.keys(args), ["p_message"]);

        return this.storeInbound({ p_message: args.p_message });
      },
    };

    return {
      from: <Name extends keyof typeof tables>(table: Name) => {
        if (!Object.hasOwn(tables, table)) {
          throw new UnsupportedLedgerQueryError(
            `unmodelled ledger table ${table}`,
          );
        }

        return tables[table];
      },
      rpc: <Name extends keyof Commands>(name: Name, args: Fields) => {
        if (!Object.hasOwn(commands, name)) {
          throw new UnsupportedLedgerQueryError(
            `unmodelled ledger RPC ${name}`,
          );
        }

        return commands[name](args);
      },
    };
  }
}
