import type { Database, Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import type { FieldAccountWorkerCommand } from "../field-accounts/gift-recovery";
import { isObjectValue, isText } from "../shared/json-coerce";
import {
  ACCOUNT_READ_DEADLINE_MS,
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_RETRY_DELAY_SECONDS,
  invoiceApplyArgs,
  isDeferredEventType,
  subscriptionApplyArgs,
} from "../stripe/payment-event-types";
import {
  MIN_CALLER_BUDGET_MS,
  runProviderOperation,
} from "./provider-operations/run";
import type {
  RecurringInvoice,
  RecurringInvoiceReader,
  RecurringProviderAdapter,
} from "./recurring-contract";
import { KEY_REFUSED } from "./recurring-operations/contract";
import { runRecurringOperation } from "./recurring-operations/run";
import type {
  PaymentProviderAdapter,
  ProviderOperationRpc,
  ProviderOperationRun,
  ProviderOperationRpcName,
  RpcResponse,
} from "./provider-operations/run";

export const MONEY_SCHEDULE_PARTS = [
  "worker",
  "sweep",
  "events",
  "posting",
  "reconciliation",
] as const;

export type MoneySchedulePart = (typeof MONEY_SCHEDULE_PARTS)[number];

type ScheduleRpcName =
  | FieldAccountWorkerCommand
  | ProviderOperationRpcName
  | "purge_intake_attempts"
  | "money_due_work"
  | "auto_post_due_work"
  | "recurring_due_work"
  | "claim_recurring_op"
  | "record_recurring_op_result"
  | "apply_invoice"
  | "apply_subscription_state"
  | "reconcile_payment_account"
  | "compare_provider_payments"
  | "compare_provider_reversals"
  | "ended_payment_comparison"
  | "claim_provider_event"
  | "record_provider_event_failure"
  | "abandon_unpaid_intake"
  | `claim_deferred_${ReversalKind}`
  | `reduce_deferred_${ReversalKind}`
  | "defer_payment_event"
  | "apply_payment_outcome"
  | "apply_account_event"
  | "auto_post_staged_gift";

type ScheduleRpcArgs<Name extends ScheduleRpcName> =
  Name extends `reduce_deferred_${ReversalKind}`
    ? { p_event_id: string; p_attempt: Json | undefined }
    : Database["public"]["Functions"][Name]["Args"];

export type MoneyScheduleRpc = <Name extends ScheduleRpcName>(
  fn: Name,
  args: ScheduleRpcArgs<Name>,
  options?: { signal?: AbortSignal },
) => Promise<RpcResponse>;

export type AccountReader = {
  retrieve: (accountId: string) => Promise<JsonObject>;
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
  invoice_reference?: string | null;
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
  retrieve?: (
    accountId: string,
    paymentIntentId: string,
  ) => Promise<ProviderPayment>;
  list: (
    accountId: string,
    page: ListPage,
  ) => Promise<{ payments: ProviderPayment[]; hasMore: boolean }>;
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
  postingBudgetMs?: number;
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
  due?: number | null;
  oldestDueSeconds?: number | null;
};

type Due = {
  kind: string;
  id: string;
  tenantId?: string | undefined;
  detail: string | null;
  invoice?: { account: string; invoiceId: string } | null;
};

class CallUnfinishedError extends Error {
  constructor(fn: string) {
    super(`deadline_passed ${fn}`);
    this.name = "CallUnfinishedError";
  }
}

const CLOSED_ACCOUNT_EVENT = "v2.core.account.closed";
const DEFAULT_LIMIT = 25;
const DEFAULT_BUDGET_MS = 45_000;
export const AUTO_POSTING_BUDGET_MS = 180_000;
const POSTING_PAGE = 500;
export const POSTING_FAILURE_STOP = 25;
export const POSTING_LOST_STOP = 3;
export const DATABASE_CALL_DEADLINE_MS = 5000;
const EVENT_CALLS = 3;
export const PAYMENT_COMPARISON_WINDOW_SECONDS = 30 * 24 * 60 * 60;

export const PROVIDER_REVERSAL_WINDOW_SECONDS = 120 * 24 * 60 * 60;

const REVERSAL_KINDS = ["refund", "dispute"] as const;

type ReversalKind = (typeof REVERSAL_KINDS)[number];

type Bounded<T> = { timedOut: true } | { timedOut: false; value: T };

export async function withinDeadline<T>(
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
    throw new CallUnfinishedError(fn);
  };
}

const closedAccount = z.object({ closed: z.literal(true) });

const nothingFound = z.object({ outcome: z.literal("unknown_anchor") });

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

const flaggedAccount = (answer: ReconcileAnswer) =>
  answer.outcome !== "unknown_anchor" && answer.outcome !== "read_failed";

const invoiceDetail = z.object({
  event_type: z.string().optional().catch(undefined),
  has_subscription: z.boolean().optional().catch(undefined),
  zero_due: z.boolean().optional().catch(undefined),
  provider_account_id: z.string().optional().catch(undefined),
  invoice_id: z.string().optional().catch(undefined),
});

function invoiceRead(
  detail: z.infer<typeof invoiceDetail> | undefined,
): Due["invoice"] {
  if (!detail) {
    return undefined;
  }

  const { event_type, has_subscription, provider_account_id, invoice_id } =
    detail;

  if (
    event_type !== undefined &&
    (event_type !== "invoice.paid" ||
      has_subscription === false ||
      detail.zero_due === true)
  ) {
    return null;
  }

  return provider_account_id !== undefined && invoice_id !== undefined
    ? { account: provider_account_id, invoiceId: invoice_id }
    : undefined;
}

const dueWork = z.array(
  z
    .object({
      kind: z.string(),
      id: z.string(),
      tenant_id: z.string().optional(),
      detail: z.unknown().optional(),
    })
    .transform(({ kind, id, tenant_id, detail }): Due => ({
      kind,
      id,
      tenantId: tenant_id,
      detail: isText(detail) ? detail : null,
      invoice:
        kind === "invoice_event"
          ? invoiceRead(invoiceDetail.safeParse(detail).data)
          : undefined,
    })),
);

const postingQueue = z.array(
  z
    .object({
      id: z.string(),
      tenant_id: z.string(),
      due: z.number(),
      oldest_due_seconds: z.number(),
    })
    .transform(({ id, tenant_id, due, oldest_due_seconds }) => ({
      kind: "auto_post",
      id,
      tenantId: tenant_id,
      detail: null,
      due,
      oldestDueSeconds: oldest_due_seconds,
    })),
);

const failureMessage = z
  .instanceof(Error)
  .transform((thrown) => thrown.message)
  .or(z.coerce.string());

const REPEATED_CURSOR = "comparison_refused repeated_cursor";
const PROVIDER_CREDENTIALS_REFUSED = "provider_credentials_refused";
const NO_USABLE_KEY = `${PROVIDER_CREDENTIALS_REFUSED} no_usable_key`;
const OPERATION_REFUSED = `${PROVIDER_CREDENTIALS_REFUSED} operation 401`;
const RECURRING_REFUSED = `${PROVIDER_CREDENTIALS_REFUSED} recurring_operation 401`;
const COMPARISON_FAILURE = /^comparison_(?:refused|unrecorded)/;
const CREDENTIALS_FAILURE = /^provider_credentials_refused [a-z_]+(?: \d+)?$/;

function runFailureRank(error = ""): 0 | 1 | 2 {
  if (COMPARISON_FAILURE.test(error)) {
    return 2;
  }

  return CREDENTIALS_FAILURE.test(error) ? 1 : 0;
}

const REASON_CODE =
  /^(?:provider_listing_malformed|reconcile_unrecognized_answer|recurring_due_work_failed|comparison_unfinished unknown_anchor|deadline_passed [a-z_]+|(?:money|auto_post)_due_work_failed \w{1,10}|(?:account_read|payment_list|refund_list|dispute_list|ended_payment_read)_failed (?:\d{3}|no_answer))(?= |$)/;

const reasonCode = (error = "") => REASON_CODE.exec(error)?.[0] ?? "unknown";

const MALFORMED_LISTING_ERROR = /^provider_listing_malformed(?:\s|$)/;

const OWN_LISTING_ERROR =
  /^(?:provider_listing_malformed|comparison_(?:refused|unrecorded))(?:\s|$)/;

const repeatedCursor = (
  kind: "payment_intent" | ReversalKind,
  cursor: string,
) => `${REPEATED_CURSOR} ${kind} ${cursor}`;

export type ProviderReadFailure = "access_lost" | "read_failed";

const providerFields = z.object({
  code: z.unknown().optional(),
  statusCode: z.unknown().optional(),
});

const providerFailure = providerFields
  .extend({
    raw: providerFields.optional().catch(undefined),
  })
  .transform(({ code, statusCode, raw }) => ({
    code: code ?? raw?.code,
    status: statusCode ?? raw?.statusCode,
  }));

const accessFailure = providerFailure
  .transform(({ code, status }): ProviderReadFailure =>
    status === 403 && code === "account_invalid"
      ? "access_lost"
      : "read_failed",
  )
  .catch("read_failed");

export const classifyProviderReadFailure =
  accessFailure.parse.bind(accessFailure);

const answeredStatus = providerFailure
  .transform(({ status }) =>
    z.number().int().min(100).max(599).nullable().catch(null).parse(status),
  )
  .catch(null);

type ProviderRead =
  | "account_read"
  | "payment_list"
  | `${ReversalKind}_list`
  | "ended_payment_read"
  | "invoice_read"
  | "refund_read";

function providerReadError(read: ProviderRead, cause: unknown): Error {
  const status = answeredStatus.parse(cause);

  const keyRefused =
    status === 401 ||
    (status === 403 && classifyProviderReadFailure(cause) !== "access_lost");

  return new Error(
    keyRefused
      ? `${PROVIDER_CREDENTIALS_REFUSED} ${read} ${status}`
      : `${read}_failed ${status ?? "no_answer"}`,
    { cause },
  );
}

const missingResource = providerFailure.pipe(
  z.object({ status: z.literal(404), code: z.literal("resource_missing") }),
);

const OPERATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const queuedCancel = z.object({
  cancel_operation_id: z.string().regex(OPERATION_ID),
});

const queuedDisable = z.object({
  disable_op_id: z.string().regex(OPERATION_ID),
});

const REFUSED_CLAIMS = new Set(["organization_inactive", "binding_inactive"]);

const LINKED = new Set(["linked", "already_linked"]);

const POSTING_SETTLED = new Set([
  "posted",
  "already_posted",
  "held",
  "refused",
]);

const POSTING_LATER = new Set(["waiting", "auto_posting_off"]);
const POSTING_DEQUEUED = new Set(["posted", "already_posted", "held"]);
const failedPost = z.object({ failed_sqlstate: z.string() });

type ReportedPart = Partial<
  Record<"part" | "status" | "error", string> &
    Record<"handled" | "failures" | "deferred" | "unfinished", number>
>;

const EVERY_ACCOUNT = 2;

export function runFailure(parts: readonly ReportedPart[]): string | null {
  const named = (pattern: RegExp) =>
    parts.find(({ error }) => pattern.test(error ?? ""))?.error;

  const refused = named(COMPARISON_FAILURE) ?? named(CREDENTIALS_FAILURE);

  if (refused) {
    return refused;
  }

  const broken = parts.find(({ status }) => status === "failed");

  if (broken) {
    return `part_failed ${broken.part ?? "unknown"} ${reasonCode(broken.error)}`;
  }

  const accounts = parts.find(({ part }) => part === "reconciliation");

  if (accounts?.handled !== 0 || (accounts.failures ?? 0) < EVERY_ACCOUNT) {
    return null;
  }

  return `every_account_failed ${accounts.failures} ${reasonCode(accounts.error)}`;
}

type StepResult = boolean | "deferred" | "stopped";

type EndedReadReply = { account: string; ticket: string } & (
  | {
      payments: ProviderPayment[];
      has_more: boolean;
      listed_at: number;
      missing?: true;
    }
  | { access_lost: true }
);

function comparisonBinding(account: ReconciledAccount) {
  if (account.binding_id === undefined) {
    return {};
  }

  return { binding_id: account.binding_id };
}

function listPage(createdGte: number, cursor: string | null): ListPage {
  const page: ListPage = { createdGte };

  if (cursor) {
    page.startingAfter = cursor;
  }

  return page;
}

export const INLINE_SEND_BUDGET_MS = 25_000;

export async function sendOneOperation(
  deps: Pick<MoneyScheduleDeps, "rpc" | "paymentAdapter" | "runOperation">,
  operationId: string,
): Promise<{ paymentIntentId: string } | null> {
  const run = await (deps.runOperation ?? runProviderOperation)({
    rpc: deps.rpc,
    adapter: deps.paymentAdapter(),
    operationId,
    budgetMs: INLINE_SEND_BUDGET_MS,
  });

  if (!("answer" in run) || run.answer.result !== "succeeded") {
    return null;
  }

  const { report } = run;
  const recorded = isObjectValue(report.data) ? report.data : null;

  return report.error === null &&
    recorded !== null &&
    "outcome" in recorded &&
    "provider_object_id" in recorded &&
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

function recordPartError(
  result: PartResult,
  unfinished: boolean,
  message: () => string,
) {
  if (unfinished) {
    result.unfinished += 1;
  } else {
    result.failures += 1;
  }

  const kept = runFailureRank(result.error);

  if (kept === 2) {
    return;
  }

  const error = message();

  if (kept === 0 || runFailureRank(error) > kept) {
    result.error = error;
  }
}

function mergePart(part: PartResult, extra: PartResult) {
  part.handled += extra.handled;
  part.failures += extra.failures;
  part.deferred += extra.deferred;
  part.unfinished += extra.unfinished;
  part.status = part.status === "failed" ? "failed" : extra.status;

  if (
    part.error === undefined ||
    runFailureRank(extra.error) > runFailureRank(part.error)
  ) {
    part.error = extra.error;
  }
}

const dueWorkFailure = (
  source: "money_due_work" | "recurring_due_work" | "auto_post_due_work",
  error: RpcResponse["error"],
) =>
  new Error(
    `${source}_failed ${error ? error.code || "no_code" : "malformed"}`,
  );

async function runDueRows(
  deps: MoneyScheduleDeps,
  rows: Due[],
  started: number,
  clock: () => number,
  runEvent: RunEvent,
): Promise<PartResult[]> {
  const budget = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  let tickEnded = false;
  let postingMs = 0;

  const withinBudget = (reserveMs = 0) =>
    !tickEnded && clock() - started - postingMs + reserveMs < budget;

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

  let carried: CallUnfinishedError | null = null;

  const operationRpc: ProviderOperationRpc = async (fn, args) => {
    try {
      return await bounded(fn, args);
    } catch (error) {
      if (error instanceof CallUnfinishedError) {
        carried = error;
      }

      throw error;
    }
  };

  const takeCarried = () => {
    const lost = carried;
    carried = null;

    return lost;
  };

  let keyRefusal: string | null = null;

  const noteRefusal = (error: Error) => {
    if (CREDENTIALS_FAILURE.test(error.message)) {
      keyRefusal ??= error.message;
    }

    return error;
  };

  const readError = (read: ProviderRead, cause: unknown) =>
    noteRefusal(providerReadError(read, cause));

  function keepRefusal(result: PartResult) {
    if (keyRefusal !== null && runFailureRank(result.error) === 0) {
      result.error = keyRefusal;
    }

    keyRefusal = null;
  }

  function withKey<Opened>(open: () => Opened): Opened {
    try {
      return open();
    } catch (error) {
      throw noteRefusal(new Error(NO_USABLE_KEY, { cause: error }));
    }
  }

  let recurring:
    | (RecurringProviderAdapter & RecurringInvoiceReader)
    | undefined;

  function monthly() {
    if (!deps.recurringAdapter) {
      throw new Error("recurring_adapter_missing");
    }

    recurring ??= withKey(deps.recurringAdapter);

    return recurring;
  }

  async function dispatchMonthly(opId: string) {
    const report = await runRecurringOperation({
      rpc: bounded,
      adapter: monthly(),
      opId,
      clock,
      budgetMs: budget - (clock() - started),
      onAnswer: (answer) => {
        if ("errorCode" in answer && answer.errorCode === KEY_REFUSED) {
          noteRefusal(new Error(RECURRING_REFUSED));
        }
      },
    });

    if (keyRefusal !== null) {
      throw new Error(keyRefusal);
    }

    return LINKED.has(report.outcome) ? true : ("deferred" as const);
  }

  let openedAccountReader: AccountReader | null = null;

  const accountReader = () =>
    (openedAccountReader ??= withKey(deps.accountReader));

  let openedPaymentReader: PaymentReader | null = null;
  const openPaymentReader = deps.paymentReader;

  const paymentReader = openPaymentReader
    ? () => (openedPaymentReader ??= withKey(openPaymentReader))
    : null;

  const giftRefusal = (run: ProviderOperationRun): Error | null => {
    if (
      "answer" in run &&
      run.answer.result !== "succeeded" &&
      run.answer.errorCode === KEY_REFUSED
    ) {
      return noteRefusal(new Error(OPERATION_REFUSED));
    }

    const failed =
      "readFailure" in run && run.readFailure
        ? readError("refund_read", run.readFailure.cause)
        : null;

    return runFailureRank(failed?.message) > 0 ? failed : null;
  };

  const answeredInTime = async <T>(read: () => Promise<T>): Promise<T> => {
    const answer = await withinDeadline(read, readerReserve);

    if (answer.timedOut) {
      throw new Error("provider_listing_late");
    }

    return answer.value;
  };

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

    const answer = reconcileAnswer.safeParse(flagged.data);

    if (!answer.success) {
      throw new Error("reconcile_unrecognized_answer");
    }

    return flaggedAccount(answer.data) ? "stopped" : false;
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
      const wanted = listPage(createdGte, cursor);
      const listedAt = Date.now() / 1000;

      try {
        page = await answeredInTime(() =>
          paymentReader().list(account, wanted),
        );
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          const text = failureMessage.parse(error);

          if (MALFORMED_LISTING_ERROR.test(text)) {
            throw new Error(`comparison_refused ${text}`, { cause: error });
          }

          throw readError("payment_list", error);
        }

        return await flagLostAccess(accountRow, account);
      }

      const last = page.payments.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      if (
        cursor !== null &&
        page.payments.map((payment) => payment.id).includes(cursor)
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
          ...comparisonBinding(reconciled),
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

      if (answer.outcome === "no_binding") {
        return "stopped";
      }

      if (answer.outcome === "unknown_anchor") {
        throw new Error("comparison_unfinished unknown_anchor");
      }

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
        ...comparisonBinding(reconciled),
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
  ): Promise<StepResult | Error> {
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

    let cursor = pass.cursor;

    const createdGte =
      cursor !== null && pass.createdGte !== null
        ? pass.createdGte
        : Math.floor(Date.now() / 1000) - PROVIDER_REVERSAL_WINDOW_SECONDS;

    while (withinBudget(pageReserve)) {
      let page: { items: { id: string }[]; hasMore: boolean };
      const wanted = listPage(createdGte, cursor);
      const listedAt = Date.now() / 1000;

      try {
        page = await answeredInTime(async () => await list(account, wanted));
      } catch (error) {
        if (classifyProviderReadFailure(error) !== "access_lost") {
          const text = failureMessage.parse(error);

          return OWN_LISTING_ERROR.test(text)
            ? new Error(text, { cause: error })
            : readError(`${kind}_list`, error);
        }

        return await flagLostAccess(accountRow, account);
      }

      const last = page.items.at(-1)?.id ?? null;
      const complete = !page.hasMore || last === null;

      if (
        cursor !== null &&
        page.items.map((item) => item.id).includes(cursor)
      ) {
        return new Error(repeatedCursor(kind, cursor));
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
          ...comparisonBinding(reconciled),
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
    let listingFailed: Error | null = null;

    const reversals = async (kind: ReversalKind, pass?: ReversalPass) => {
      const step = await compareAccountReversals(
        accountRow,
        account,
        reconciled,
        kind,
        pass,
      );

      if (!(step instanceof Error)) {
        return step;
      }

      if (
        listingFailed === null ||
        runFailureRank(step.message) > runFailureRank(listingFailed.message)
      ) {
        listingFailed = step;
      }

      return true;
    };

    const settle = (step: StepResult): StepResult => {
      if (step === "stopped" || listingFailed === null) {
        return step;
      }

      throw listingFailed;
    };

    const keptRefusal = (later: string): Error | null => {
      const rank = runFailureRank(listingFailed?.message);

      return rank > 0 && rank >= runFailureRank(later) ? listingFailed : null;
    };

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
      const refusal = keptRefusal(failureMessage.parse(error));

      if (refusal !== null) {
        throw refusal;
      }

      throw error;
    }
  }

  async function compareEndedBinding(bindingId: string): Promise<StepResult> {
    const command = (reply: EndedReadReply | null) =>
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
    let reply: EndedReadReply;

    try {
      const page = await withinDeadline(async () => {
        if (plan.kind === "page") {
          return await reader.list(
            plan.account,
            listPage(plan.created_gte, plan.cursor),
          );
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
        throw new CallUnfinishedError("ended_payment_read");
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
      } else if (
        plan.kind === "intent" &&
        missingResource.safeParse(error).success
      ) {
        reply = {
          ...authorized,
          missing: true,
          payments: [],
          has_more: false,
          listed_at: listedAt,
        };
      } else {
        const text = failureMessage.parse(error);

        if (MALFORMED_LISTING_ERROR.test(text)) {
          throw new Error(`comparison_unrecorded ${text}`, { cause: error });
        }

        throw error instanceof CallUnfinishedError
          ? error
          : readError("ended_payment_read", error);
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
      !isObjectValue(recorded.data) ||
      !("outcome" in recorded.data) ||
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
    start: () => (row: Due) => Promise<StepResult>,
    reserveFor: (row: Due) => number = () => 0,
  ): Promise<PartResult> {
    const mine = rows.filter((row) => kinds.includes(row.kind));

    const result = emptyPart(name);

    if (mine.length === 0) {
      return result;
    }

    let each: (row: Due) => Promise<StepResult>;

    try {
      each = start();
    } catch (error) {
      result.status = "failed";
      result.failures = mine.length;
      result.error = failureMessage.parse(error);
      keepRefusal(result);

      return result;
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
        } else if (step === false) {
          result.failures += 1;
        } else {
          result.handled += 1;
        }
      } catch (error) {
        recordPartError(result, error instanceof CallUnfinishedError, () =>
          failureMessage.parse(error),
        );
      }

      keepRefusal(result);
    }

    return result;
  }

  async function postDueGifts(): Promise<PartResult> {
    const result = emptyPart("posting");
    const pageSize = deps.limit ?? POSTING_PAGE;
    let page = rows.filter((row) => row.kind === "auto_post");
    let more = page.length >= (deps.limit ?? DEFAULT_LIMIT);

    if (page.length === 0) {
      return { ...result, due: 0, oldestDueSeconds: null };
    }

    result.status = "done";
    result.due = null;
    result.oldestDueSeconds = null;

    const postingStarted = clock();
    const seen = new Set<string>();
    let left = 0;
    const lostTenants = new Set<string | undefined>();
    let failuresInARow = 0;

    const call = boundedScheduleRpc(deps.rpc, () => databaseReserve);

    const canPost = () =>
      failuresInARow < POSTING_FAILURE_STOP &&
      lostTenants.size < POSTING_LOST_STOP &&
      (deps.postingBudgetMs === undefined
        ? withinBudget(databaseReserve)
        : !tickEnded &&
          clock() - postingStarted + databaseReserve < deps.postingBudgetMs);

    const readQueue = async (count: number) => {
      const reply = await call("auto_post_due_work", {
        p_limit: count,
        p_tried: [...seen],
      });

      const queue = postingQueue.safeParse(reply.data);

      if (reply.error || !queue.success) {
        throw dueWorkFailure("auto_post_due_work", reply.error);
      }

      return queue.data;
    };

    const post = async (row: Due) => {
      const posted = await call("auto_post_staged_gift", {
        p_staged_gift_id: row.id,
      });

      const outcome =
        !posted.error && isObjectValue(posted.data) && "outcome" in posted.data
          ? String(posted.data.outcome)
          : "failed";

      if (!POSTING_DEQUEUED.has(outcome)) {
        left += 1;
      }

      let failed = failedPost.safeParse(posted.data).success;

      if (POSTING_SETTLED.has(outcome)) {
        result.handled += 1;
      } else if (POSTING_LATER.has(outcome)) {
        result.deferred += 1;
      } else {
        result.failures += 1;
        failed = true;
      }

      failuresInARow = failed ? failuresInARow + 1 : 0;
    };

    try {
      for (;;) {
        let tried = 0;

        for (const row of page) {
          if (seen.has(row.id)) {
            continue;
          }

          seen.add(row.id);

          if (!canPost() || lostTenants.has(row.tenantId)) {
            left += 1;
            result.deferred += 1;
            continue;
          }

          tried += 1;

          try {
            await post(row);
          } catch (error) {
            const lost = error instanceof CallUnfinishedError;

            left += 1;
            failuresInARow += 1;

            if (lost) {
              lostTenants.add(row.tenantId);
            }

            recordPartError(result, lost, () => failureMessage.parse(error));
          }
        }

        if (!more || tried === 0 || !canPost()) {
          break;
        }

        try {
          page = await readQueue(pageSize);
        } catch (error) {
          result.status = "failed";
          result.error = failureMessage.parse(error);
          break;
        }

        more = page.length >= pageSize;
      }

      if (!more && left === 0) {
        result.due = 0;
      } else if (!tickEnded && result.status !== "failed") {
        const [oldest] = await readQueue(1);
        result.due = oldest?.due ?? 0;
        result.oldestDueSeconds = oldest?.oldestDueSeconds ?? null;
      }
    } catch (error) {
      result.error ??= failureMessage.parse(error);
    }

    tickEnded ||= lostTenants.size > 0;

    if (deps.postingBudgetMs !== undefined) {
      postingMs = clock() - postingStarted;
    }

    return result;
  }

  const eventReserve = (row: Due) =>
    EVENT_CALLS * databaseReserve +
    (row.kind === "account_event" ||
    (row.kind === "invoice_event" && row.invoice !== null)
      ? readerReserve
      : 0);

  let adapter: PaymentProviderAdapter | null = null;
  const parts: PartResult[] = [];
  const disconnectedAccounts = new Set<string>();

  async function sendQueuedCancel(operationId: string) {
    if (!withinBudget(operationReserve)) {
      return;
    }

    try {
      adapter ??= withKey(deps.paymentAdapter);

      giftRefusal(
        await runOperation({
          rpc: operationRpc,
          adapter,
          operationId,
          budgetMs: budget - (clock() - started),
        }),
      );
    } catch {
      takeCarried();

      return;
    }

    const lost = takeCarried();

    if (lost) {
      throw lost;
    }
  }

  async function settleEvent(
    row: Due,
    apply: (
      attempt: number,
      readAccount: string | null,
    ) => Promise<{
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

      if (claim.error || !isObjectValue(claim.data)) {
        return false;
      }

      if (!("claimed" in claim.data) || claim.data.claimed !== true) {
        if (
          "outcome" in claim.data &&
          claim.data.outcome === "unknown_anchor"
        ) {
          return false;
        }

        return "terminal" in claim.data && claim.data.terminal === true
          ? true
          : "deferred";
      }

      const attempt = Number(
        "attempt" in claim.data ? claim.data.attempt : undefined,
      );

      const readAccount =
        "provider_read_account" in claim.data &&
        isText(claim.data.provider_read_account)
          ? claim.data.provider_read_account
          : null;

      const applied = await apply(attempt, readAccount);

      if (!applied.error) {
        committed = applied.data;

        if (
          row.kind === "account_event" &&
          "livemode" in claim.data &&
          claim.data.livemode === false &&
          "provider_account_id" in claim.data &&
          isText(claim.data.provider_account_id) &&
          isObjectValue(committed) &&
          "status" in committed &&
          committed.status === "disconnected"
        ) {
          disconnectedAccounts.add(claim.data.provider_account_id);
        }

        return !nothingFound.safeParse(committed).success;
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

    if (step !== true) {
      return step;
    }

    if (row.kind === "payment_event") {
      const queued = queuedCancel.safeParse(committed);

      if (queued.success) {
        await sendQueuedCancel(queued.data.cancel_operation_id);
      }
    }

    if (row.kind === "invoice_event") {
      const queued = queuedDisable.safeParse(committed);

      if (queued.success && withinBudget(operationReserve)) {
        try {
          await dispatchMonthly(queued.data.disable_op_id);
        } catch (error) {
          worker.status = worker.status === "idle" ? "done" : worker.status;
          recordPartError(worker, error instanceof CallUnfinishedError, () =>
            failureMessage.parse(error),
          );
          keepRefusal(worker);
        }
      }
    }

    return step;
  }

  const worker = await part(
    "worker",
    ["operation", "refund_operation", "recurring_op"],
    () => {
      let workerAdapter: PaymentProviderAdapter | null = null;

      if (
        rows.some(
          (row) => row.kind === "operation" || row.kind === "refund_operation",
        )
      ) {
        workerAdapter = withKey(deps.paymentAdapter);
      }

      adapter = workerAdapter;

      return async (row) => {
        if (row.kind === "recurring_op") {
          return await dispatchMonthly(row.id);
        }

        if (workerAdapter === null) {
          return false;
        }

        const run = await runOperation({
          rpc: operationRpc,
          adapter: workerAdapter,
          operationId: row.id,
          budgetMs: budget - (clock() - started),
        });

        const refused = giftRefusal(run);
        const lost = takeCarried();

        if (lost) {
          throw lost;
        }

        if (run.claim.error) {
          return false;
        }

        const claimed = run.claim.data;

        if (
          isObjectValue(claimed) &&
          "outcome" in claimed &&
          REFUSED_CLAIMS.has(String(claimed.outcome))
        ) {
          return "deferred";
        }

        if (nothingFound.safeParse(claimed).success) {
          return false;
        }

        if (refused) {
          throw refused;
        }

        return (
          !("report" in run) ||
          (!run.report.error &&
            !nothingFound.safeParse(run.report.data).success)
        );
      };
    },
    () => operationReserve,
  );

  parts.push(
    worker,
    await part(
      "sweep",
      ["unpaid"],
      () => async (row) => {
        const res = await bounded("abandon_unpaid_intake", {
          p_donation_id: row.id,
        });

        return !res.error && !nothingFound.safeParse(res.data).success;
      },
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
      () => async (row) => {
        if (row.kind === "subscription_event" || row.kind === "invoice_event") {
          if (row.invoice) {
            monthly();
          }

          return await settleEvent(row, async (attempt, readAccount) => {
            if (row.kind === "subscription_event") {
              return await bounded(
                "apply_subscription_state",
                subscriptionApplyArgs(row.id, attempt),
              );
            }

            let payments: RecurringInvoice | null = null;

            try {
              if (row.invoice === undefined) {
                throw new Error("missing_invoice");
              }

              if (row.invoice) {
                if (readAccount !== row.invoice.account) {
                  return {
                    error: {
                      code: "invoice_read_unavailable",
                      message:
                        "Invoice payments require access to the original account.",
                    },
                  };
                }

                payments = await monthly().retrieveInvoiceWithPayments({
                  ...row.invoice,
                  timeoutMs: readerReserve,
                });
              }
            } catch (error) {
              readError("invoice_read", error);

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
            !isObjectValue(claim.data) ||
            nothingFound.safeParse(claim.data).success
          ) {
            return false;
          }

          if (!("claimed" in claim.data) || claim.data.claimed !== true) {
            return "terminal" in claim.data && claim.data.terminal === true
              ? true
              : "deferred";
          }

          const reduced = await bounded(`reduce_deferred_${kind}`, {
            p_event_id: row.id,
            p_attempt: z
              .json()
              .optional()
              .parse("attempt" in claim.data ? claim.data.attempt : undefined),
          });

          if (reduced.error || !isObjectValue(reduced.data)) {
            return false;
          }

          if (!("outcome" in reduced.data)) {
            return "deferred";
          }

          return reduced.data.outcome === "applied" ||
            (kind === "refund" &&
              (reduced.data.outcome === "awaiting_staff_posting" ||
                reduced.data.outcome === "total_explained"))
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

        const eventReader =
          type === CLOSED_ACCOUNT_EVENT ? null : accountReader();

        return await settleEvent(row, async (attempt, readAccount) => {
          let snapshot: JsonObject | null = null;

          try {
            snapshot =
              eventReader && readAccount === account
                ? await eventReader.retrieve(account)
                : null;
          } catch (error) {
            return {
              error: {
                code: "account_fetch_failed",
                message: readError("account_read", error).message,
              },
            };
          }

          return await bounded("apply_account_event", {
            p_event_id: row.id,
            p_attempt: attempt,
            p_snapshot: snapshot,
          });
        });
      },
      eventReserve,
    ),
    await postDueGifts(),
    await part(
      "reconciliation",
      ["account", "ended_account"],
      () => async (row) => {
        if (row.kind === "ended_account") {
          return await compareEndedBinding(row.id);
        }

        if (row.detail && disconnectedAccounts.has(row.detail)) {
          return "deferred";
        }

        let snapshot: JsonObject;
        let readFailure: Error | null = null;
        let accessLost = false;

        try {
          snapshot = await accountReader().retrieve(row.detail ?? "");
        } catch (error) {
          if (classifyProviderReadFailure(error) === "access_lost") {
            accessLost = true;
            snapshot = { id: row.detail, livemode: false, access_lost: true };
          } else {
            readFailure =
              openedAccountReader === null
                ? new Error(NO_USABLE_KEY, { cause: error })
                : readError("account_read", error);

            snapshot = { id: row.detail, livemode: false, read_failed: true };
          }
        }

        const comparing =
          readFailure === null && !accessLost && paymentReader !== null;

        if (!withinBudget(databaseReserve + (comparing ? pageReserve : 0))) {
          return "deferred";
        }

        const res = await bounded("reconcile_payment_account", {
          p_account_id: row.id,
          p_snapshot: snapshot,
        });

        if (readFailure !== null) {
          throw readFailure;
        }

        if (res.error) {
          return false;
        }

        const parsed = reconcileAnswer.safeParse(res.data);

        if (!parsed.success) {
          throw new Error("reconcile_unrecognized_answer");
        }

        const reconciled = parsed.data;

        if (
          reconciled.outcome === "unknown_anchor" ||
          reconciled.outcome === "read_failed"
        ) {
          return false;
        }

        if (
          accessLost ||
          reconciled.outcome === "no_binding" ||
          reconciled.compare_payments === false ||
          closedAccount.safeParse(snapshot).success
        ) {
          return true;
        }

        return await compareAccount(row.id, row.detail ?? "", reconciled);
      },
      (row) =>
        row.kind === "ended_account"
          ? databaseReserve + pageReserve
          : readerReserve + databaseReserve + (paymentReader ? pageReserve : 0),
    ),
  );

  return parts;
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
    const listed = dueWork.safeParse(reply.data);

    if (reply.error || !listed.success) {
      throw dueWorkFailure(source, reply.error);
    }

    return listed.data;
  }

  async function legacy(): Promise<PartResult[]> {
    let rows: Due[];

    try {
      try {
        await scan("purge_intake_attempts", {});
      } catch (error) {
        if (error instanceof CallUnfinishedError) {
          throw error;
        }
      }

      rows = await read("money_due_work");
    } catch (error) {
      return MONEY_SCHEDULE_PARTS.map((part) => ({
        ...emptyPart(part),
        status: "failed",
        error: failureMessage.parse(error),
      }));
    }

    return await run(rows);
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

    const part = parts.find((entry) => entry.part === extra.part);

    if (!part) {
      throw new Error("missing_schedule_part");
    }

    mergePart(part, extra);
  }

  return { parts };
}
