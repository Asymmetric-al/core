import { z } from "zod";

import { runRecurringOperation } from "./recurring-operations/run";
import type {
  RecurringProviderAdapter,
  RecurringInvoiceReader,
} from "./recurring-contract";

import {
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  invoiceApplyArgs,
  isDeferredEventType,
} from "../stripe/payment-event-types";
import {
  MIN_CALLER_BUDGET_MS,
  runProviderOperation,
} from "./provider-operations/run";
import type {
  PaymentProviderAdapter,
  ProviderOperationRpc,
} from "./provider-operations/run";

export const MONEY_SCHEDULE_PARTS = [
  "worker",
  "sweep",
  "events",
  "posting",
  "reconciliation",
] as const;

export type MoneySchedulePart = (typeof MONEY_SCHEDULE_PARTS)[number];

export type MoneyScheduleRpc = (
  fn: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal },
) => Promise<{
  data: unknown;
  error: { code?: string; message: string } | null;
}>;

export type AccountReader = {
  retrieve(accountId: string): Promise<unknown>;
};

export type ProviderPayment = {
  id: string;
  object: "payment_intent";
  status: string;
  amount: number | null;
  amount_received: number | null;
  currency: string;
  livemode: boolean;
  created: number | null;
  paid_at?: number | null;
};

export type ProviderRefund = {
  id: string;
  object: "refund";
  status: string;
  amount: number | null;
  currency: string;
  payment_intent: string | null;
  created: number;
};

export type ProviderDispute = {
  id: string;
  object: "dispute";
  status: string;
  amount: number | null;
  currency: string;
  payment_intent: string | null;
  livemode: boolean;
  created: number;
};

type ListPage = { startingAfter?: string; createdGte: number };

export type PaymentReader = {
  retrieve?(
    accountId: string,
    paymentIntentId: string,
  ): Promise<ProviderPayment>;
  list(
    accountId: string,
    page: ListPage,
  ): Promise<{ payments: ProviderPayment[]; hasMore: boolean }>;
  listRefunds?: (
    accountId: string,
    page: ListPage,
  ) => Promise<{ items: ProviderRefund[]; hasMore: boolean }>;
  listDisputes?: (
    accountId: string,
    page: ListPage,
  ) => Promise<{ items: ProviderDispute[]; hasMore: boolean }>;
};

export type MoneyScheduleDeps = {
  rpc: MoneyScheduleRpc;
  recurringAdapter?: () => RecurringProviderAdapter & RecurringInvoiceReader;
  paymentAdapter: () => PaymentProviderAdapter;
  accountReader: () => AccountReader;
  paymentReader?: () => PaymentReader;
  runOperation?: typeof runProviderOperation;
  limit?: number;
  budgetMs?: number;
  readerDeadlineMs?: number;
  databaseDeadlineMs?: number;
  clock?: () => number;
};

export type PartResult = {
  part: MoneySchedulePart;
  status: "idle" | "done" | "failed";
  handled: number;
  failures: number;
  deferred: number;
  unfinished: number;
  error?: string;
};

type Due = {
  kind: string;
  id: string;
  detail: string | null;
  invoice?: { account: string; invoiceId: string } | null;
};

class CallUnfinished extends Error {
  constructor(fn: string) {
    super(`deadline_passed ${fn}`);
    this.name = "CallUnfinished";
  }
}

const CLOSED_ACCOUNT_EVENT = "v2.core.account.closed";
const DEFAULT_LIMIT = 25;
const DEFAULT_BUDGET_MS = 45_000;
export const ACCOUNT_READ_DEADLINE_MS = 10_000;
export const DATABASE_CALL_DEADLINE_MS = 5000;
const EVENT_CALLS = 3;
export const PAYMENT_COMPARISON_WINDOW_SECONDS = 30 * 24 * 60 * 60;

export const PROVIDER_REVERSAL_WINDOW_SECONDS = 120 * 24 * 60 * 60;

const REVERSAL_KINDS = ["refund", "dispute"] as const;

type ReversalKind = (typeof REVERSAL_KINDS)[number];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

type Bounded<T> = { timedOut: true } | { timedOut: false; value: T };

async function withinDeadline<T>(
  call: (signal: AbortSignal) => Promise<T>,
  deadlineMs: number,
): Promise<Bounded<T>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const expiry = new Promise<Bounded<T>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ timedOut: true });
    }, deadlineMs);
  });

  try {
    return await Promise.race([
      call(controller.signal).then((value): Bounded<T> => ({
        timedOut: false,
        value,
      })),
      expiry,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function boundedScheduleRpc(
  rpc: MoneyScheduleRpc,
  remainingMs: () => number,
  onTimeout?: () => void,
): MoneyScheduleRpc {
  return async (fn, args) => {
    const timeoutMs = remainingMs();

    if (timeoutMs > 0) {
      const call = await withinDeadline(
        (signal) => rpc(fn, args, { signal }),
        timeoutMs,
      );

      if (!call.timedOut) {
        return call.value;
      }
    }

    onTimeout?.();
    throw new CallUnfinished(fn);
  };
}

const foundNothing = (data: unknown) =>
  isRecord(data) && data.outcome === "unknown_anchor";

const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]+$/;

const paymentsCursor = z.string().regex(PAYMENT_INTENT_ID).nullable();

const endedReadIdentity = {
  ticket: z.guid(),
  account: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  expires_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
};

const endedReadPlan = z.union([
  z.object({
    outcome: z.literal("read"),
    kind: z.literal("intent"),
    ...endedReadIdentity,
    payment_intent: z.string().regex(PAYMENT_INTENT_ID),
  }),
  z.object({
    outcome: z.literal("read"),
    kind: z.literal("page"),
    ...endedReadIdentity,
    created_gte: z.number().int().nonnegative(),
    cursor: paymentsCursor,
  }),
  z.object({
    outcome: z.enum(["expired", "access_lost", "unavailable", "busy"]),
  }),
]);

const reconcileAnswer = z.union([
  z.object({ outcome: z.literal("unknown_anchor") }),
  z.object({
    outcome: z.enum([
      "no_binding",
      "read_failed",
      "in_line",
      "already_flagged",
      "drift_flagged",
    ]),
    binding_id: z.guid().optional(),
    compare_payments: z.boolean().optional(),
    payments_cursor: paymentsCursor,
    payments_window_from: z.number().int().nonnegative().nullable().optional(),
  }),
]);

type ReconcileAnswer = z.infer<typeof reconcileAnswer>;

type ReconciledAccount = Extract<ReconcileAnswer, { payments_cursor: unknown }>;

const comparisonAnswer = z.union([
  z.object({ outcome: z.literal("no_binding") }),
  z.object({ outcome: z.literal("unknown_anchor") }),
  z.object({
    outcome: z.literal("compared"),
    complete: z.boolean(),
    payments_cursor: paymentsCursor,
  }),
]);

const reversalCursor = z
  .string()
  .regex(/^(re|dp|du)_[A-Za-z0-9]+$/)
  .nullable();

const unboundReversal = [
  z.object({ outcome: z.literal("no_binding") }),
  z.object({ outcome: z.literal("unknown_anchor") }),
] as const;

const reversalPosition = z.union([
  ...unboundReversal,
  z.object({
    outcome: z.literal("position"),
    kind: z.enum(REVERSAL_KINDS),
    cursor: reversalCursor,
    created_gte: z.number().int().nonnegative().nullable(),
    due: z.boolean().optional(),
  }),
]);

const reversalAnswer = z.union([
  ...unboundReversal,
  z.object({
    outcome: z.literal("compared"),
    kind: z.enum(REVERSAL_KINDS),
    complete: z.boolean(),
    cursor: reversalCursor,
  }),
]);

function refusedComparison(error: { code?: string; message: string }) {
  return new Error(
    `comparison_refused ${error.code ?? "no_code"} ${error.message}`,
  );
}

function readReconcileAnswer(data: unknown): ReconcileAnswer {
  const parsed = reconcileAnswer.safeParse(data);

  if (!parsed.success) {
    throw new Error("reconcile_unrecognized_answer");
  }

  return parsed.data;
}

const flaggedAccount = (answer: ReconcileAnswer) =>
  answer.outcome !== "unknown_anchor" && answer.outcome !== "read_failed";

function invoiceRead(detail: unknown): Due["invoice"] {
  if (!isRecord(detail)) {
    return undefined;
  }

  if (
    typeof detail.event_type === "string" &&
    (detail.event_type !== "invoice.paid" || detail.has_subscription === false)
  ) {
    return null;
  }

  return typeof detail.provider_account_id === "string" &&
    typeof detail.invoice_id === "string"
    ? { account: detail.provider_account_id, invoiceId: detail.invoice_id }
    : undefined;
}

function dueRows(data: unknown): Due[] | null {
  if (!Array.isArray(data)) {
    return null;
  }

  const rows: Due[] = [];

  for (const row of data) {
    if (
      !isRecord(row) ||
      typeof row.kind !== "string" ||
      typeof row.id !== "string"
    ) {
      return null;
    }

    rows.push({
      kind: row.kind,
      id: row.id,
      detail: typeof row.detail === "string" ? row.detail : null,
      invoice:
        row.kind === "invoice_event" ? invoiceRead(row.detail) : undefined,
    });
  }

  return rows;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

class ListingFailed extends Error {
  constructor(error: unknown) {
    super(message(error));
    this.name = "ListingFailed";
  }
}

const REPEATED_CURSOR = "comparison_refused repeated_cursor";
const RUN_FAILURE_ERROR = /^comparison_(refused|unrecorded)/;
const MALFORMED_LISTING_ERROR = /^provider_listing_malformed(?:\s|$)/;

const repeatedCursor = (
  kind: "payment_intent" | ReversalKind,
  cursor: string,
) => `${REPEATED_CURSOR} ${kind} ${cursor}`;

export type ProviderReadFailure = "access_lost" | "read_failed";

export function classifyProviderReadFailure(
  error: unknown,
): ProviderReadFailure {
  if (!isRecord(error)) {
    return "read_failed";
  }

  const raw = isRecord(error.raw) ? error.raw : {};
  const status = error.statusCode ?? raw.statusCode;
  const code = error.code ?? raw.code;

  return status === 403 && code === "account_invalid"
    ? "access_lost"
    : "read_failed";
}

function isMissingResource(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }

  const raw = isRecord(error.raw) ? error.raw : {};

  return (
    (error.statusCode ?? raw.statusCode) === 404 &&
    (error.code ?? raw.code) === "resource_missing"
  );
}

const OPERATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REFUSED_CLAIMS = new Set(["organization_inactive", "binding_inactive"]);

const LINKED = new Set(["linked", "already_linked"]);

const POSTING_SETTLED = new Set([
  "posted",
  "already_posted",
  "held",
  "refused",
]);

const POSTING_LATER = new Set(["waiting", "auto_posting_off"]);

type StepResult = boolean | "deferred" | "stopped";

export const INLINE_SEND_BUDGET_MS = 25_000;

export async function sendOneOperation(
  deps: Pick<MoneyScheduleDeps, "rpc" | "paymentAdapter" | "runOperation">,
  operationId: string,
): Promise<{ paymentIntentId: string } | null> {
  const run = await (deps.runOperation ?? runProviderOperation)({
    rpc: deps.rpc as unknown as ProviderOperationRpc,
    adapter: deps.paymentAdapter(),
    operationId,
    budgetMs: INLINE_SEND_BUDGET_MS,
  });

  if (!("answer" in run) || run.answer.result !== "succeeded") {
    return null;
  }

  const { report } = run;
  const recorded = isRecord(report.data) ? report.data : null;

  return report.error === null &&
    recorded !== null &&
    LINKED.has(String(recorded.outcome)) &&
    recorded.provider_object_id === run.answer.providerObjectId
    ? { paymentIntentId: run.answer.providerObjectId }
    : null;
}

type RunEvent = (work: () => Promise<StepResult>) => Promise<StepResult>;

function emptyPart(part: MoneySchedulePart): PartResult {
  return {
    part,
    status: "idle",
    handled: 0,
    failures: 0,
    deferred: 0,
    unfinished: 0,
  };
}

export async function runMoneySchedule(
  deps: MoneyScheduleDeps,
): Promise<{ parts: PartResult[] }> {
  const clock = deps.clock ?? (() => performance.now());
  const started = clock();
  const budget = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const databaseReserve = deps.databaseDeadlineMs ?? DATABASE_CALL_DEADLINE_MS;
  const scan = boundedScheduleRpc(deps.rpc, () => databaseReserve);

  let eventQueue: Promise<unknown> = Promise.resolve();

  const runEvent: RunEvent = (work) => {
    const result = eventQueue.then(work);
    eventQueue = result.catch(() => undefined);

    return result;
  };

  const run = (rows: Due[]) => runDueRows(deps, rows, started, clock, runEvent);

  async function read(source: "money_due_work" | "recurring_due_work") {
    const reply = await scan(source, { p_limit: deps.limit ?? DEFAULT_LIMIT });
    const rows = reply.error ? null : dueRows(reply.data);

    if (!rows) {
      throw new Error(reply.error?.message ?? "malformed due work");
    }

    return rows;
  }

  async function legacy(): Promise<PartResult[]> {
    try {
      try {
        await scan("purge_intake_attempts", {});
      } catch (error) {
        if (error instanceof CallUnfinished) {
          throw error;
        }
      }

      return run(await read("money_due_work"));
    } catch (error) {
      return MONEY_SCHEDULE_PARTS.map((part) => ({
        ...emptyPart(part),
        status: "failed",
        error: message(error),
      }));
    }
  }

  async function monthly(): Promise<PartResult[]> {
    if (
      !deps.recurringAdapter ||
      clock() - started + databaseReserve >= budget
    ) {
      return [];
    }

    let rows: Due[];

    try {
      rows = await read("recurring_due_work");
    } catch {
      return [
        {
          ...emptyPart("worker"),
          status: "failed",
          failures: 1,
          error: "recurring_due_work_failed",
        },
      ];
    }

    const [operations, events] = await Promise.all([
      run(rows.filter((row) => row.kind === "recurring_op")),
      run(
        rows.filter(
          (row) =>
            row.kind === "invoice_event" || row.kind === "subscription_event",
        ),
      ),
    ]);

    return [...operations, ...events];
  }

  const [parts, recurring] = await Promise.all([legacy(), monthly()]);

  for (const extra of recurring) {
    if (extra.status === "idle") {
      continue;
    }

    const part = parts.find((entry) => entry.part === extra.part)!;
    part.handled += extra.handled;
    part.failures += extra.failures;
    part.deferred += extra.deferred;
    part.unfinished += extra.unfinished;
    part.status = part.status === "failed" ? "failed" : extra.status;
    part.error ??= extra.error;
  }

  return { parts };
}

async function runDueRows(
  deps: MoneyScheduleDeps,
  rows: Due[],
  started: number,
  clock: () => number,
  runEvent: RunEvent,
): Promise<PartResult[]> {
  const budget = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  let tickEnded = false;

  const withinBudget = (reserveMs = 0) =>
    !tickEnded && clock() - started + reserveMs < budget;

  const readerReserve = deps.readerDeadlineMs ?? ACCOUNT_READ_DEADLINE_MS;
  const databaseReserve = deps.databaseDeadlineMs ?? DATABASE_CALL_DEADLINE_MS;
  const pageReserve = readerReserve + databaseReserve;
  const operationReserve = databaseReserve + MIN_CALLER_BUDGET_MS;
  const runOperation = deps.runOperation ?? runProviderOperation;

  const bounded = boundedScheduleRpc(
    deps.rpc,
    () => databaseReserve,
    () => {
      tickEnded = true;
    },
  );

  let carried: CallUnfinished | null = null;

  const operationRpc = (async (fn: string, args: Record<string, unknown>) => {
    try {
      return await bounded(fn, args);
    } catch (error) {
      if (error instanceof CallUnfinished) {
        carried = error;
      }

      throw error;
    }
  }) as unknown as ProviderOperationRpc;

  const takeCarried = () => {
    const lost = carried;
    carried = null;

    return lost;
  };

  let recurring:
    | (RecurringProviderAdapter & RecurringInvoiceReader)
    | undefined;

  function monthly() {
    if (!deps.recurringAdapter) {
      throw new Error("recurring_adapter_missing");
    }

    recurring ??= deps.recurringAdapter();

    return recurring;
  }

  async function dispatchMonthly(opId: string) {
    const report = await runRecurringOperation({
      rpc: bounded,
      adapter: monthly(),
      opId,
      clock,
      budgetMs: budget - (clock() - started),
    });

    return isRecord(report) && LINKED.has(String(report.outcome))
      ? true
      : ("deferred" as const);
  }

  let reader: AccountReader | null = null;
  const accountReader = () => (reader ??= deps.accountReader());
  let payments: PaymentReader | null = null;

  const paymentReader = deps.paymentReader
    ? () => (payments ??= deps.paymentReader!())
    : null;

  async function flagLostAccess(
    accountRow: string,
    account: string,
  ): Promise<StepResult> {
    if (!withinBudget(databaseReserve)) {
      return "deferred";
    }

    const flagged = await bounded("reconcile_payment_account", {
      p_account_id: accountRow,
      p_snapshot: { id: account, livemode: false, access_lost: true },
    });

    if (flagged.error) {
      return false;
    }

    return flaggedAccount(readReconcileAnswer(flagged.data))
      ? "stopped"
      : false;
  }

  async function compareAccountPayments(
    accountRow: string,
    account: string,
    reconciled: ReconciledAccount,
  ): Promise<StepResult | "complete"> {
    if (!paymentReader) {
      return true;
    }

    let cursor = reconciled.payments_cursor;
    const storedBound = reconciled.payments_window_from ?? null;

    const createdGte =
      cursor !== null && storedBound !== null
        ? storedBound
        : Math.floor(Date.now() / 1000) - PAYMENT_COMPARISON_WINDOW_SECONDS;

    while (withinBudget(pageReserve)) {
      let page: Awaited<ReturnType<PaymentReader["list"]>>;
      const listedAt = Date.now() / 1000;

      try {
        page = await paymentReader().list(account, {
          ...(cursor ? { startingAfter: cursor } : {}),
          createdGte,
        });
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          const text = message(error);

          if (MALFORMED_LISTING_ERROR.test(text)) {
            throw new Error(`comparison_refused ${text}`);
          }

          throw error;
        }

        return await flagLostAccess(accountRow, account);
      }

      const last = page.payments.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      if (
        cursor !== null &&
        page.payments.some((payment) => payment.id === cursor)
      ) {
        throw new Error(repeatedCursor("payment_intent", cursor));
      }

      if (!withinBudget(databaseReserve)) {
        return "deferred";
      }

      const compared = await bounded("compare_provider_payments", {
        p_account_id: accountRow,
        p_page: {
          payments: page.payments,
          complete,
          next_cursor: complete ? null : last,
          listed_at: listedAt,
          ...(reconciled.binding_id
            ? { binding_id: reconciled.binding_id }
            : {}),
          created_gte: createdGte,
          starting_after: cursor,
        },
      });

      if (compared.error) {
        throw refusedComparison(compared.error);
      }

      const parsed = comparisonAnswer.safeParse(compared.data);

      if (!parsed.success) {
        throw new Error("comparison_refused unrecognized_answer");
      }

      const answer = parsed.data;

      switch (answer.outcome) {
        case "no_binding": {
          return "stopped";
        }

        case "unknown_anchor": {
          throw new Error("comparison_unfinished unknown_anchor");
        }

        case "compared": {
          if (
            answer.complete !== complete ||
            answer.payments_cursor !== (complete ? null : last)
          ) {
            throw new Error("comparison_refused unrecognized_answer");
          }

          if (answer.complete) {
            return "complete";
          }

          cursor = answer.payments_cursor;
        }
      }
    }

    return "deferred";
  }

  type ReversalPass = {
    cursor: string | null;
    createdGte: number | null;
    due: boolean;
  };

  function reversalList(kind: ReversalKind) {
    const reader = paymentReader?.();

    return kind === "refund" ? reader?.listRefunds : reader?.listDisputes;
  }

  async function probeReversalPass(
    accountRow: string,
    reconciled: ReconciledAccount,
    kind: ReversalKind,
  ): Promise<ReversalPass | "no_binding"> {
    const probed = await bounded("compare_provider_reversals", {
      p_account_id: accountRow,
      p_page: {
        kind,
        position: true,
        ...(reconciled.binding_id ? { binding_id: reconciled.binding_id } : {}),
      },
    });

    if (probed.error) {
      throw refusedComparison(probed.error);
    }

    const position = reversalPosition.safeParse(probed.data);

    if (!position.success) {
      throw new Error("comparison_refused unrecognized_answer");
    }

    if (position.data.outcome === "no_binding") {
      return "no_binding";
    }

    if (position.data.outcome === "unknown_anchor") {
      throw new Error("comparison_unfinished unknown_anchor");
    }

    if (position.data.kind !== kind) {
      throw new Error("comparison_refused unrecognized_answer");
    }

    return {
      cursor: position.data.cursor,
      createdGte: position.data.created_gte,
      due: position.data.due === true,
    };
  }

  async function compareAccountReversals(
    accountRow: string,
    account: string,
    reconciled: ReconciledAccount,
    kind: ReversalKind,
    probed?: ReversalPass,
  ): Promise<StepResult> {
    const list = reversalList(kind);

    if (!list) {
      return true;
    }

    let pass = probed;

    if (!pass) {
      if (!withinBudget(databaseReserve + pageReserve)) {
        return "deferred";
      }

      const position = await probeReversalPass(accountRow, reconciled, kind);

      if (position === "no_binding") {
        return "stopped";
      }

      pass = position;
    }

    const binding = reconciled.binding_id
      ? { binding_id: reconciled.binding_id }
      : {};

    let cursor = pass.cursor;

    const createdGte =
      cursor !== null && pass.createdGte !== null
        ? pass.createdGte
        : Math.floor(Date.now() / 1000) - PROVIDER_REVERSAL_WINDOW_SECONDS;

    while (withinBudget(pageReserve)) {
      let page: { items: { id: string }[]; hasMore: boolean };
      const listedAt = Date.now() / 1000;

      try {
        page = await list(account, {
          ...(cursor ? { startingAfter: cursor } : {}),
          createdGte,
        });
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          throw new ListingFailed(error);
        }

        return await flagLostAccess(accountRow, account);
      }

      const last = page.items.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      if (cursor !== null && page.items.some((item) => item.id === cursor)) {
        throw new ListingFailed(repeatedCursor(kind, cursor));
      }

      if (!withinBudget(databaseReserve)) {
        return "deferred";
      }

      const compared = await bounded("compare_provider_reversals", {
        p_account_id: accountRow,
        p_page: {
          kind,
          items: page.items,
          complete,
          next_cursor: complete ? null : last,
          listed_at: listedAt,
          ...binding,
          created_gte: createdGte,
          starting_after: cursor,
        },
      });

      if (compared.error) {
        throw refusedComparison(compared.error);
      }

      const parsed = reversalAnswer.safeParse(compared.data);

      if (!parsed.success) {
        throw new Error("comparison_refused unrecognized_answer");
      }

      const answer = parsed.data;

      if (answer.outcome === "no_binding") {
        return "stopped";
      }

      if (answer.outcome === "unknown_anchor") {
        throw new Error("comparison_unfinished unknown_anchor");
      }

      if (
        answer.kind !== kind ||
        answer.complete !== complete ||
        answer.cursor !== (complete ? null : last)
      ) {
        throw new Error("comparison_refused unrecognized_answer");
      }

      if (answer.complete) {
        return true;
      }

      cursor = answer.cursor;
    }

    return "deferred";
  }

  async function compareAccount(
    accountRow: string,
    account: string,
    reconciled: ReconciledAccount,
  ): Promise<StepResult> {
    const passes = new Map<ReversalKind, ReversalPass>();
    const done = new Set<ReversalKind>();
    let listingFailed: ListingFailed | null = null;

    const reversals = async (kind: ReversalKind, pass?: ReversalPass) => {
      try {
        return await compareAccountReversals(
          accountRow,
          account,
          reconciled,
          kind,
          pass,
        );
      } catch (error) {
        if (!(error instanceof ListingFailed)) {
          throw error;
        }

        if (
          listingFailed === null ||
          (!RUN_FAILURE_ERROR.test(listingFailed.message) &&
            RUN_FAILURE_ERROR.test(error.message))
        ) {
          listingFailed = error;
        }

        return true;
      }
    };

    const settle = (step: StepResult): StepResult => {
      if (step === "stopped" || listingFailed === null) {
        return step;
      }

      throw listingFailed;
    };

    const keptRefusal = (): ListingFailed | null =>
      listingFailed !== null && RUN_FAILURE_ERROR.test(listingFailed.message)
        ? listingFailed
        : null;

    try {
      if (reconciled.payments_cursor === null) {
        for (const kind of REVERSAL_KINDS) {
          if (!reversalList(kind)) {
            continue;
          }

          if (!withinBudget(databaseReserve + pageReserve)) {
            if (listingFailed !== null) {
              break;
            }

            return settle("deferred");
          }

          const pass = await probeReversalPass(accountRow, reconciled, kind);

          if (pass === "no_binding") {
            return "stopped";
          }

          passes.set(kind, pass);

          if (pass.cursor === null && !pass.due) {
            continue;
          }

          const step = await reversals(kind, pass);

          if (step !== true) {
            return settle(step);
          }

          done.add(kind);
        }
      }

      const payments = await compareAccountPayments(
        accountRow,
        account,
        reconciled,
      );

      if (payments !== "complete") {
        return settle(payments);
      }

      for (const kind of REVERSAL_KINDS) {
        if (done.has(kind)) {
          continue;
        }

        const step = await reversals(kind, passes.get(kind));

        if (step !== true) {
          return settle(step);
        }
      }

      return settle(true);
    } catch (error) {
      const refusal = keptRefusal();

      if (refusal !== null) {
        throw refusal;
      }

      throw error;
    }
  }

  async function compareEndedBinding(bindingId: string): Promise<StepResult> {
    const command = (reply: Record<string, unknown> | null) =>
      bounded("ended_payment_comparison", {
        p_binding_id: bindingId,
        p_reply: reply,
      });

    const prepared = await command(null);

    if (prepared.error) {
      throw new Error(
        `comparison_refused ${prepared.error.code ?? "no_code"} ${prepared.error.message}`,
      );
    }

    const parsedPlan = endedReadPlan.safeParse(prepared.data);

    if (!parsedPlan.success) {
      throw new Error("comparison_refused unrecognized_answer");
    }

    const plan = parsedPlan.data;

    if (plan.outcome !== "read") {
      return true;
    }

    const expiresAt = Date.parse(plan.expires_at);

    if (Date.now() >= expiresAt) {
      return "deferred";
    }

    if (!paymentReader || !withinBudget(pageReserve)) {
      return "deferred";
    }

    const reader = paymentReader();
    const nowMs = Date.now();

    if (nowMs >= expiresAt) {
      return "deferred";
    }

    const listedAt = nowMs / 1000;
    const authorized = { account: plan.account, ticket: plan.ticket };
    let reply: Record<string, unknown>;

    try {
      const page = await withinDeadline(async () => {
        if (plan.kind === "page") {
          return await reader.list(plan.account, {
            createdGte: plan.created_gte,
            ...(plan.cursor ? { startingAfter: plan.cursor } : {}),
          });
        }

        if (!reader.retrieve) {
          throw new Error("targeted_payment_reader_unavailable");
        }

        const payment = await reader.retrieve(
          plan.account,
          plan.payment_intent,
        );

        return { payments: [payment], hasMore: false };
      }, readerReserve);

      if (page.timedOut) {
        tickEnded = true;
        throw new CallUnfinished("ended_payment_read");
      }

      reply = {
        ...authorized,
        payments: page.value.payments,
        has_more: page.value.hasMore,
        listed_at: listedAt,
      };
    } catch (error) {
      if (classifyProviderReadFailure(error) === "access_lost") {
        reply = { ...authorized, access_lost: true };
      } else if (plan.kind === "intent" && isMissingResource(error)) {
        reply = {
          ...authorized,
          missing: true,
          payments: [],
          has_more: false,
          listed_at: listedAt,
        };
      } else {
        const text = message(error);

        if (MALFORMED_LISTING_ERROR.test(text)) {
          throw new Error(`comparison_unrecorded ${text}`);
        }

        throw error;
      }
    }

    if (!withinBudget(databaseReserve)) {
      return "deferred";
    }

    const recorded = await command(reply);

    if (recorded.error) {
      throw new Error(
        `comparison_unrecorded ${recorded.error.code ?? "no_code"} ${recorded.error.message}`,
      );
    }

    if (
      !isRecord(recorded.data) ||
      !["recorded", "stale", "expired", "access_lost", "unavailable"].includes(
        String(recorded.data.outcome),
      )
    ) {
      throw new Error("comparison_refused unrecognized_answer");
    }

    return true;
  }

  async function part(
    name: MoneySchedulePart,
    kinds: string[],
    each: (row: Due) => Promise<StepResult>,
    prepare?: () => void,
    reserveFor: (row: Due) => number = () => 0,
  ): Promise<PartResult> {
    const mine = rows.filter((row) => kinds.includes(row.kind));

    const result = emptyPart(name);

    if (mine.length === 0) {
      return result;
    }

    try {
      prepare?.();
    } catch (error) {
      return {
        ...result,
        status: "failed",
        failures: mine.length,
        error: message(error),
      };
    }

    result.status = "done";

    for (const row of mine) {
      if (!withinBudget(reserveFor(row))) {
        result.deferred += 1;
        continue;
      }

      try {
        const step = await each(row);

        if (step === "deferred") {
          result.deferred += 1;
        } else if (step) {
          result.handled += 1;
        } else {
          result.failures += 1;
        }
      } catch (error) {
        if (error instanceof CallUnfinished) {
          result.unfinished += 1;
        } else {
          result.failures += 1;
        }

        if (!/^comparison_(refused|unrecorded)/.test(result.error ?? "")) {
          result.error = message(error);
        }
      }
    }

    return result;
  }

  const eventReserve = (row: Due) =>
    EVENT_CALLS * databaseReserve +
    (row.kind === "account_event" ||
    (row.kind === "invoice_event" && row.invoice !== null)
      ? readerReserve
      : 0);

  async function settleEvent(
    row: Due,
    apply: (attempt: number) => Promise<{
      data?: unknown;
      error: { code?: string; message: string } | null;
    }>,
  ): Promise<StepResult> {
    let committed: unknown;

    const step = await runEvent(async () => {
      if (!withinBudget(eventReserve(row))) {
        return "deferred";
      }

      const claim = await bounded("claim_provider_event", {
        p_event_id: row.id,
        p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
      });

      if (claim.error || !isRecord(claim.data)) {
        return false;
      }

      if (claim.data.claimed !== true) {
        if (claim.data.outcome === "unknown_anchor") {
          return false;
        }

        return claim.data.terminal === true ? true : "deferred";
      }

      const attempt = Number(claim.data.attempt);
      const applied = await apply(attempt);

      if (!applied.error) {
        committed = applied.data;

        return !foundNothing(committed);
      }

      if (applied.error.code !== "55000") {
        await bounded("record_provider_event_failure", {
          p_event_id: row.id,
          p_attempt: attempt,
          p_error_code: applied.error.code ?? "apply_failed",
          p_error_message: applied.error.message,
          p_retryable: true,
          p_retry_delay_seconds: PAYMENT_EVENT_RETRY_DELAY_SECONDS,
        });
      }

      return false;
    });

    if (step !== true || !isRecord(committed)) {
      return step;
    }

    if (row.kind === "payment_event") {
      await sendQueuedCancel(committed);
    }

    const disable = committed.disable_op_id;

    if (
      row.kind === "invoice_event" &&
      typeof disable === "string" &&
      OPERATION_ID.test(disable) &&
      withinBudget(operationReserve)
    ) {
      await dispatchMonthly(disable);
    }

    return step;
  }

  let adapter: PaymentProviderAdapter | null = null;
  const parts: PartResult[] = [];

  async function sendQueuedCancel(applied: unknown) {
    const operationId = isRecord(applied) ? applied.cancel_operation_id : null;

    if (typeof operationId !== "string" || !OPERATION_ID.test(operationId)) {
      return;
    }

    if (!withinBudget(operationReserve)) {
      return;
    }

    try {
      adapter ??= deps.paymentAdapter();
      await runOperation({
        rpc: operationRpc,
        adapter,
        operationId,
        budgetMs: budget - (clock() - started),
      });
    } catch {
      takeCarried();

      return;
    }

    const lost = takeCarried();

    if (lost) {
      throw lost;
    }
  }

  parts.push(
    await part(
      "worker",
      ["operation", "refund_operation", "recurring_op"],
      async (row) => {
        if (row.kind === "recurring_op") {
          return await dispatchMonthly(row.id);
        }

        const run = await runOperation({
          rpc: operationRpc,
          adapter: adapter!,
          operationId: row.id,
          budgetMs: budget - (clock() - started),
        });

        const lost = takeCarried();

        if (lost) {
          throw lost;
        }

        if (run.claim.error) {
          return false;
        }

        const claimed = run.claim.data;

        if (isRecord(claimed) && REFUSED_CLAIMS.has(String(claimed.outcome))) {
          return "deferred";
        }

        if (foundNothing(claimed)) {
          return false;
        }

        return (
          !("report" in run) ||
          (!run.report.error && !foundNothing(run.report.data))
        );
      },
      () => {
        if (
          rows.some(
            (row) =>
              row.kind === "operation" || row.kind === "refund_operation",
          )
        ) {
          adapter = deps.paymentAdapter();
        }
      },
      () => operationReserve,
    ),
    await part(
      "sweep",
      ["unpaid"],
      async (row) => {
        const res = await bounded("abandon_unpaid_intake", {
          p_donation_id: row.id,
        });

        return !res.error && !foundNothing(res.data);
      },
      undefined,
      () => databaseReserve,
    ),
    await part(
      "events",
      [
        "payment_event",
        "account_event",
        "refund_event",
        "dispute_event",
        "invoice_event",
        "subscription_event",
      ],
      async (row) => {
        if (row.kind === "subscription_event" || row.kind === "invoice_event") {
          return await settleEvent(row, async (attempt) => {
            const args = { p_event: row.id, p_attempt: attempt };

            if (row.kind === "subscription_event") {
              return await bounded("apply_subscription_state", args);
            }

            let payments: unknown = null;

            try {
              if (row.invoice === undefined) {
                throw new Error("missing_invoice");
              }

              if (row.invoice) {
                payments = await monthly().retrieveInvoiceWithPayments({
                  ...row.invoice,
                  timeoutMs: readerReserve,
                });
              }
            } catch {
              return {
                error: {
                  code: "invoice_fetch_failed",
                  message: "invoice_fetch_failed",
                },
              };
            }

            return await bounded(
              "apply_invoice",
              invoiceApplyArgs(row.id, attempt, payments),
            );
          });
        }

        if (row.kind === "refund_event" || row.kind === "dispute_event") {
          const kind = row.kind === "refund_event" ? "refund" : "dispute";

          const claim = await bounded(`claim_deferred_${kind}`, {
            p_event_id: row.id,
          });

          if (
            claim.error ||
            !isRecord(claim.data) ||
            foundNothing(claim.data)
          ) {
            return false;
          }

          if (claim.data.claimed !== true) {
            return claim.data.terminal === true ? true : "deferred";
          }

          const reduced = await bounded(`reduce_deferred_${kind}`, {
            p_event_id: row.id,
            p_attempt: claim.data.attempt,
          });

          if (reduced.error || !isRecord(reduced.data)) {
            return false;
          }

          return reduced.data.outcome === "applied" ||
            (kind === "refund" &&
              reduced.data.outcome === "awaiting_staff_posting")
            ? true
            : "deferred";
        }

        if (row.kind === "payment_event") {
          return await settleEvent(row, (attempt) =>
            bounded(
              isDeferredEventType(row.detail ?? "")
                ? "defer_payment_event"
                : "apply_payment_outcome",
              { p_event_id: row.id, p_attempt: attempt },
            ),
          );
        }

        const [type = "", account = ""] = (row.detail ?? "").split("|");
        let eventReader: AccountReader | null = null;

        try {
          eventReader = accountReader();
        } catch (error) {
          if (type !== CLOSED_ACCOUNT_EVENT) {
            throw error;
          }
        }

        return await settleEvent(row, async (attempt) => {
          let snapshot: unknown = null;

          try {
            snapshot = eventReader ? await eventReader.retrieve(account) : null;
          } catch (error) {
            if (type !== CLOSED_ACCOUNT_EVENT) {
              return {
                error: {
                  code: "account_fetch_failed",
                  message: message(error),
                },
              };
            }
          }

          return await bounded("apply_account_event", {
            p_event_id: row.id,
            p_attempt: attempt,
            p_snapshot: snapshot,
          });
        });
      },
      undefined,
      eventReserve,
    ),
    await part(
      "posting",
      ["auto_post"],
      async (row) => {
        const posted = await bounded("auto_post_staged_gift", {
          p_staged_gift_id: row.id,
        });

        if (posted.error || !isRecord(posted.data)) {
          return false;
        }

        const outcome = String(posted.data.outcome);

        if (POSTING_SETTLED.has(outcome)) {
          return true;
        }

        return POSTING_LATER.has(outcome) ? "deferred" : false;
      },
      undefined,
      () => databaseReserve,
    ),
    await part(
      "reconciliation",
      ["account", "ended_account"],
      async (row) => {
        if (row.kind === "ended_account") {
          return await compareEndedBinding(row.id);
        }

        let snapshot: unknown;
        let readFailed = false;
        let accessLost = false;

        try {
          snapshot = await accountReader().retrieve(row.detail ?? "");
        } catch (error) {
          if (classifyProviderReadFailure(error) === "access_lost") {
            accessLost = true;
            snapshot = { id: row.detail, livemode: false, access_lost: true };
          } else {
            readFailed = true;
            snapshot = { id: row.detail, livemode: false, read_failed: true };
          }
        }

        const comparing = !readFailed && !accessLost && paymentReader !== null;

        if (!withinBudget(databaseReserve + (comparing ? pageReserve : 0))) {
          return "deferred";
        }

        const res = await bounded("reconcile_payment_account", {
          p_account_id: row.id,
          p_snapshot: snapshot,
        });

        if (res.error) {
          return false;
        }

        const reconciled = readReconcileAnswer(res.data);

        if (
          readFailed ||
          reconciled.outcome === "unknown_anchor" ||
          reconciled.outcome === "read_failed"
        ) {
          return false;
        }

        if (
          accessLost ||
          reconciled.outcome === "no_binding" ||
          reconciled.compare_payments === false ||
          (isRecord(snapshot) && snapshot.closed === true)
        ) {
          return true;
        }

        return await compareAccount(row.id, row.detail ?? "", reconciled);
      },
      undefined,
      (row) =>
        row.kind === "ended_account"
          ? databaseReserve + pageReserve
          : readerReserve + databaseReserve + (paymentReader ? pageReserve : 0),
    ),
  );

  return parts;
}
